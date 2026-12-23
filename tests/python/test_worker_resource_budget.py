"""Pressure-aware stage budget and low-cost synthetic throughput tests."""
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
import contextlib
import io
import threading
import time
import unittest
from unittest.mock import patch

from test_worker_bounded import worker
from retouch_service.resource_budget import (
    CULL_COST,GIB,MAX_SOURCE_PIXELS,MemorySnapshot,StageLimiter,
    edit_memory_cost,plan_lease,source_pixels,
)


# Measured representative Mac counters: 48 GiB, normal pressure, 75% OS
# available indication, only 1.03 GiB raw free, 16.55 inactive, 10.46 file-backed.
BASE=MemorySnapshot(48*GIB,int(1.03*GIB),int(16.55*GIB),int(10.46*GIB),
                    int(6.95*GIB),0,1,75,1)
SMALL=[{"sourceWidth":4000,"sourceHeight":2667}]
LARGE=[{"sourceWidth":6000,"sourceHeight":4000}]
XL=[{"sourceWidth":8000,"sourceHeight":6000}]


class PlanTest(unittest.TestCase):
    def test_normal_pressure_uses_discounted_cache_and_actual_pixels(self):
        small=plan_lease(6,SMALL,True,True,True,BASE)
        large=plan_lease(6,LARGE,True,True,True,BASE)
        xl=plan_lease(6,XL,True,True,True,BASE)
        self.assertEqual((small.cull_slots,small.edit_slots,small.total_slots),(2,2,4))
        self.assertLessEqual(small.cull_slots*CULL_COST+small.edit_slots*small.edit_cost,small.stage_budget)
        self.assertGreaterEqual(large.total_slots,2)
        self.assertLess(large.total_slots,small.total_slots)
        self.assertEqual(xl.total_slots,1)
        self.assertLessEqual(small.stage_budget,24*GIB)
        self.assertGreaterEqual(small.stage_budget,1*GIB)
        self.assertEqual(source_pixels(SMALL),10668000)
        self.assertEqual(source_pixels(SMALL+[{}]),MAX_SOURCE_PIXELS)
        for bad in (True,0,-1,'4000',1.5,400000):
            self.assertEqual(source_pixels([{'sourceWidth':bad,'sourceHeight':2667}]),MAX_SOURCE_PIXELS)

    def test_warning_critical_and_unknown_fallback_never_raise_cap(self):
        for pressure in (2,4):
            self.assertEqual(plan_lease(6,SMALL,True,True,True,replace(BASE,pressure=pressure)).total_slots,1)
        for compressed in (int(.26*48*GIB),int(.34*48*GIB)):
            self.assertLessEqual(plan_lease(6,SMALL,True,True,True,replace(BASE,compressed=compressed)).total_slots,2)
        self.assertEqual(plan_lease(6,SMALL,True,True,True,replace(BASE,pressure=None)).total_slots,1)
        self.assertEqual(plan_lease(6,SMALL,True,True,True,replace(BASE,physical=None)).total_slots,2)
        self.assertLessEqual(plan_lease(6,SMALL,True,True,True,replace(BASE,physical=8*GIB)).total_slots,2)
        for n in (1,2,3,4,5,6):
            self.assertLessEqual(plan_lease(n,SMALL,True,True,True,BASE).total_slots,n)
            self.assertLessEqual(plan_lease(n,SMALL,False,True,True,BASE).edit_slots,n)
        pure=plan_lease(6,SMALL,False,True,True,BASE)
        self.assertEqual(pure.cull_slots,0)
        self.assertGreaterEqual(pure.edit_slots,2)

    def test_stage_budget_and_monotonic_pressure_reduction(self):
        plan=plan_lease(6,SMALL,True,True,True,BASE)
        changes=[];active=0;peak=0;order=[];lock=threading.Lock()
        calls=0
        def probe():
            nonlocal calls
            calls+=1
            return replace(BASE,pressure=2 if calls==1 else 1,sampled_at=time.monotonic())
        limiter=StageLimiter(plan,probe=probe,interval=.05,on_throttle=lambda n,why:changes.append(n))
        def task(kind,index=None):
            nonlocal active,peak
            with limiter.enter(kind,index):
                with lock:
                    active+=1;peak=max(peak,active)
                    if kind=='edit':order.append(index)
                time.sleep(.045)
                with lock: active-=1
        with ThreadPoolExecutor(max_workers=8) as pool:
            jobs=[pool.submit(task,'cull') for _ in range(4)]
            # Later edits may be scheduled first, but strict admission must
            # never let them fill all slots before index zero enters.
            jobs.extend(pool.submit(task,'edit',i) for i in (3,1,0,2))
            for f in jobs:f.result(timeout=3)
        self.assertEqual(order,[0,1,2,3]);self.assertEqual(changes,[1])
        self.assertEqual(limiter.limit,1);self.assertLessEqual(peak,plan.total_slots)
        self.assertEqual(limiter.active,0);self.assertEqual(limiter.active_cost,0)

    def test_weighted_budget_and_edit_order_under_mixed_load(self):
        plan=plan_lease(6,SMALL,True,True,True,BASE)
        observed=[];lock=threading.Lock()
        limiter=StageLimiter(plan,probe=lambda:BASE,interval=10)
        def run(kind,i=None):
            with limiter.enter(kind,i):
                with lock:observed.append((limiter.active,limiter.active_cost))
                time.sleep(.01)
        with ThreadPoolExecutor(max_workers=8) as pool:
            fs=[pool.submit(run,'cull') for _ in range(8)]
            fs.extend(pool.submit(run,'edit',i) for i in range(4))
            for f in fs:f.result(timeout=3)
        self.assertTrue(any(n>=3 for n,_ in observed))
        self.assertTrue(all(n<=plan.total_slots and (n==1 or cost<=plan.stage_budget) for n,cost in observed))

if __name__=='__main__':unittest.main()
