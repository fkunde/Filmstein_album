"""Conservative Mac lease planning from physical memory, pressure and source pixels.

The OS memory-pressure percentage is a gate, not a byte estimate. Free pages
alone are also not an allocation budget: under normal pressure, a discounted
reclaimable file-cache estimate can be used, subject to physical RAM and
per-stage allocation limits. Never increase a live lease's concurrency.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import math
import os
import re
import subprocess
import sys
import time
from threading import Condition
from typing import Callable, Sequence

GIB = 1024**3
MAX_SOURCE_PIXELS = 48_000_000
# Worst-case conservative scratch allocation for the current full-size float
# image pipeline and JPEG staging. Face/cull decode is bounded to 1600px, but
# its original compressed input and independent native model also cost RAM.
CULL_COST = int(.85 * GIB)
MAX_USER_SLOTS = 6


@dataclass(frozen=True)
class MemorySnapshot:
    physical: int | None
    free: int | None
    inactive: int | None = None
    file_backed: int | None = None
    compressed: int | None = None
    swapout: int | None = None
    pressure: int | None = None   # Darwin memorystatus: 1 normal, 2 warn, 4 critical
    available_percent: float | None = None
    sampled_at: float = 0


@dataclass(frozen=True)
class StagePlan:
    user_limit: int
    total_slots: int
    cull_slots: int
    edit_slots: int
    stage_budget: int
    edit_cost: int
    max_pixels: int
    reason: str
    snapshot: MemorySnapshot


def _query(args):
    try:
        return subprocess.run(args,capture_output=True,text=True,timeout=1.5,check=True).stdout
    except (OSError,ValueError,subprocess.SubprocessError):
        return ""


def memory_snapshot(include_available=True) -> MemorySnapshot:
    try:
        physical = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
        if physical<=0: physical=None
    except (OSError,ValueError):
        physical=None
    now=time.monotonic()
    if sys.platform!="darwin":
        return MemorySnapshot(physical,None,sampled_at=now)
    pressure_text=_query(["/usr/sbin/sysctl","-n","kern.memorystatus_vm_pressure_level"]).strip()
    pressure=int(pressure_text) if pressure_text in ("1","2","4") else None
    vm=_query(["/usr/bin/vm_stat"])
    m=re.search(r"page size of (\d+) bytes",vm)
    size=int(m.group(1)) if m else None
    def count(name):
        match=re.search(rf"^{re.escape(name)}:\s*(\d+)\.",vm,re.M)
        return int(match.group(1))*size if match and size is not None else None
    # Darwin's free_count includes speculative, and speculative may be shown
    # separately. Do not sum potentially overlapping counters.
    free=count("Pages free")
    speculative=count("Pages speculative")
    if free is None: free=speculative
    available_percent=None
    if include_available:
        out=_query(["/usr/bin/memory_pressure","-Q"])
        v=re.search(r"System-wide memory free percentage:\s*(\d+(?:\.\d+)?)%",out,re.I)
        if v and 0<=float(v.group(1))<=100: available_percent=float(v.group(1))
    return MemorySnapshot(
        physical,free,count("Pages inactive"),count("File-backed pages"),
        count("Pages occupied by compressor"),count("Swapouts"),pressure,
        available_percent,now,
    )


def source_pixels(items: Sequence[dict]) -> int:
    """Only verified server original-dimension hints. Unknown uses max bound.

    The server enforces the full JPEG dimensions and actual decode remains
    bound/validated. Unknown metadata cannot silently increase concurrency.
    """
    if not items:
        return MAX_SOURCE_PIXELS
    largest=0
    for it in items:
        w,h=it.get("sourceWidth"),it.get("sourceHeight")
        if type(w) is not int or type(h) is not int or w<=0 or h<=0 or w*h>MAX_SOURCE_PIXELS:
            return MAX_SOURCE_PIXELS
        largest=max(largest,w*h)
    return largest or MAX_SOURCE_PIXELS


def edit_memory_cost(pixels: int) -> int:
    # Float image pipeline uses multiple full-size buffers. 144 bytes/pixel
    # plus a 1.25 GiB fixed allowance deliberately over-estimates small photos.
    return int(1.25*GIB)+max(1,min(MAX_SOURCE_PIXELS,pixels))*144


def _ratio(value: int | None,total: int | None) -> float:
    return value/total if value is not None and total and total>0 else 0


def _memory_envelope(requested:int,snapshot:MemorySnapshot):
    cap=max(1,min(MAX_USER_SLOTS,requested,os.cpu_count() or 1))
    physical=snapshot.physical
    if physical is None:
        return min(cap,2),8*GIB,"physical-unknown"
    # Never allocate more than half of installed RAM to concurrent stages;
    # persistent native heaps, the OS and other editing applications remain
    # outside this envelope. For tiny machines the one-job floor is preserved.
    physical_budget=max(GIB,int(physical*.50))
    if snapshot.pressure in (2,4):
        return 1,physical_budget,"pressure-warning" if snapshot.pressure==2 else "pressure-critical"
    compressor=_ratio(snapshot.compressed,physical)
    if snapshot.pressure==1 and snapshot.free is not None:
        pct=snapshot.available_percent
        normal_headroom=pct is not None and pct>=50 and compressor<.25
        # Overlap between inactive and file-backed is not guaranteed. Discount
        # their smaller measured count instead of crediting every inactive
        # page or interpreting memory_pressure's percentage as free bytes.
        cache=min(snapshot.inactive or 0,snapshot.file_backed or 0)
        # High OS-available/low-compression state can use a larger but
        # still discounted file-cache estimate; keep a 2 GiB floor + 20%
        # haircut and the independent half-physical cap.
        factor=.80 if normal_headroom and pct>=65 and compressor<.20 else .65 if normal_headroom else .25
        reclaimable=int(cache*factor)
        reserve=max(2*GIB,int(physical*.04))
        budget=max(0,min(physical_budget,snapshot.free+reclaimable-reserve))
        if compressor>=.32 or (pct is not None and pct<20):
            return 1,budget,"compression-or-low-availability"
        if compressor>=.25 or (pct is not None and pct<35) or snapshot.free<.5*GIB:
            return min(cap,2),budget,"limited-headroom"
        if not normal_headroom: cap=min(cap,3)
        return cap,budget,"normal-pressure-reclaimable" if normal_headroom else "normal-conservative"
    # Non-Mac or unavailable pressure: retain old physical/free safeguards.
    cap=min(cap,max(1,physical//(8*GIB)))
    if snapshot.free is not None:
        g=snapshot.free/GIB
        cap=min(cap,1 if g<2 else 2 if g<4 else 4 if g<10 else 6)
        physical_budget=min(physical_budget,max(0,snapshot.free-GIB))
    else:
        cap=min(cap,4)
    return cap,physical_budget,"pressure-unavailable"


def plan_lease(requested:int,items:Sequence[dict],do_cull:bool,do_retouch:bool,
               allow_parallel_cull:bool,snapshot:MemorySnapshot|None=None) -> StagePlan:
    snapshot=snapshot or memory_snapshot()
    user=max(1,min(MAX_USER_SLOTS,int(requested)))
    pixels=source_pixels(items)
    cost=edit_memory_cost(pixels)
    slots,budget,reason=_memory_envelope(user,snapshot)
    if do_cull and do_retouch:
        # Both lanes may be present even at the one-slot safety floor, but the
        # shared admission gate prevents their concurrent execution.
        if slots<2 or budget<cost+CULL_COST:
            return StagePlan(user,1,1,1,budget,cost,pixels,reason+"-single",snapshot)
        culls=2 if allow_parallel_cull and slots>=3 and budget>=cost+2*CULL_COST else 1
        edits=max(1,min(slots-culls,(budget-culls*CULL_COST)//cost))
        return StagePlan(user,culls+edits,culls,edits,budget,cost,pixels,reason,snapshot)
    if do_retouch:
        edits=max(1,min(slots,budget//cost))
        return StagePlan(user,edits,0,edits,budget,cost,pixels,reason,snapshot)
    # Standalone culling currently consumes only the existing safe serial
    # lane. A later parallel cull implementation can reuse this plan.
    return StagePlan(user,1,1,0,budget,cost,pixels,reason,snapshot)


class StageLimiter:
    """Monotonic within-lease pressure backoff with ordered edit admission.

    Buffers already in use may finish. New stages wait until their shared
    budget fits. This keeps SceneSync safe: edit indices are admitted in
    order, so a later frame cannot hold all permits while awaiting an earlier
    not-yet-admitted frame. The next lease reevaluates from a fresh snapshot.
    """
    def __init__(self,plan:StagePlan,probe:Callable[[],MemorySnapshot]|None=None,
                 interval:float=3,clock:Callable[[],float]=time.monotonic,
                 on_throttle:Callable[[int,str],None]|None=None):
        self.plan=plan
        self.limit=plan.total_slots
        self.active=0
        self.next_edit=0
        self.cond=Condition()
        self.probe=probe or (lambda:memory_snapshot(include_available=False))
        self.interval=max(.05,interval)
        self.clock=clock
        self.next_probe=clock()+self.interval
        self.previous=plan.snapshot
        self.on_throttle=on_throttle
        self.active_cost=0

    def _refresh(self):
        now=self.clock()
        if now<self.next_probe or self.limit<=1:return
        self.next_probe=now+self.interval
        try: s=self.probe()
        except (OSError,ValueError):return
        cap=self.limit
        reason=""
        physical=s.physical or self.plan.snapshot.physical
        compressed=_ratio(s.compressed,physical)
        if s.pressure in (2,4) or compressed>=.32:
            cap=1;reason="memory pressure/compressor"
        elif compressed>=.25 or s.pressure is None or (
                s.free is not None and s.free<.5*GIB and
                (s.pressure!=1 or min(s.inactive or 0,s.file_backed or 0)<2*GIB)):
            cap=min(cap,2);reason="reduced memory headroom"
        old=self.previous
        if s.swapout is not None and old.swapout is not None and s.sampled_at>old.sampled_at:
            # Rapid swap-out is a pressure signal even before the kernel
            # pressure level advances. Do not react to historical swap usage.
            rate=max(0,s.swapout-old.swapout)/(s.sampled_at-old.sampled_at)
            if rate>64*1024**2:
                cap=min(cap,2);reason="rapid swap-out"
        if s.compressed is not None and old.compressed is not None and s.sampled_at>old.sampled_at:
            growth=max(0,s.compressed-old.compressed)/(s.sampled_at-old.sampled_at)
            if growth>128*1024**2:
                cap=min(cap,2);reason="growing compressed memory"
        self.previous=s
        if cap<self.limit:
            self.limit=cap
            if self.on_throttle:self.on_throttle(cap,reason)
            self.cond.notify_all()

    @contextmanager
    def enter(self,kind:str,index:int|None=None):
        cost=self.plan.edit_cost if kind=="edit" else CULL_COST
        with self.cond:
            while True:
                self._refresh()
                ordered=kind!="edit" or index==self.next_edit
                # One stage may operate at the safety floor even if the
                # conservative estimated envelope is smaller; never admit a
                # second stage over budget.
                fits=self.active==0 or self.active_cost+cost<=self.plan.stage_budget
                if ordered and fits and self.active<self.limit:
                    if kind=="edit":self.next_edit+=1
                    self.active+=1;self.active_cost+=cost
                    self.cond.notify_all()
                    break
                self.cond.wait(.25)
        try:
            yield
        finally:
            with self.cond:
                self.active-=1;self.active_cost-=cost
                self.cond.notify_all()
