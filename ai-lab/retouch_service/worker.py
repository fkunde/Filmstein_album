"""Snapflare Mac Local Pull Worker — Outbound HTTPS AI Retouch & Burst Culling Client.

Runs directly on the photographer's Mac (M4 Max) in Terminal.
Makes ONLY outbound HTTPS requests to the Snapflare server:
  - Zero public IP, zero port forwarding, zero Tailscale/Cloudflare Tunnel needed.
  - Downloads originals directly via short-lived R2 presigned URLs.
  - Runs V5.1.2 retouch + burst blink culling locally on Mac CPU.
  - Uploads three immutable JPEGs to R2. Only result metadata goes to Snapflare.

Usage:
  PYTHONPATH=ai-lab ai-lab/private/bench/bin/python -m retouch_service.worker \\
    --server https://snapflare.filmstein.com --key sfwk_...

Or run without flags for interactive Terminal prompt (with optional save to ~/.snapflare-worker.env).
"""
from __future__ import annotations

import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import contextmanager
from datetime import datetime
from threading import BoundedSemaphore, Condition, Lock, local
import hashlib
import io
import math
from binascii import b2a_base64
import getpass
import json
import os
import platform
import socket
import shutil
import signal
import subprocess
import re
import sys
import time
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from retouch_v3.version import ENGINE_VERSION
from .pipeline import RetouchEngineAdapter, RetouchRequestOptions, decode_bytes_to_srgb
from .r2_url_policy import require_signed_r2_url
from .resource_budget import StagePlan, StageLimiter, plan_lease, MAX_SOURCE_PIXELS
from .cull_analysis_cache import CullAnalysisCache, build_cache_identity, policy_token

DEFAULT_ENV_FILE = Path.home() / ".snapflare-worker.env"

MAX_RETOUCH_BATCH = 12
MAX_RETOUCH_CONCURRENCY = 6
LEGACY_RETOUCH_BATCH = 3

class LeaseDeadlineError(RuntimeError):
    """Stop running new I/O when the server lease can no longer be completed."""


def lease_deadline(job: dict[str, Any]) -> float | None:
    raw = job.get("leaseExpiresAt")
    if raw is None:
        return None  # legacy backend; no advertised lease deadline
    if not isinstance(raw, str):
        raise ValueError("Invalid lease deadline")
    expires = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if expires.tzinfo is None:
        raise ValueError("Lease deadline must include timezone")
    return time.monotonic() + (expires.timestamp() - time.time())


def lease_timeout(deadline: float | None, cap: float, reserve: float = 25.0) -> float:
    if deadline is None:
        return cap
    remaining = deadline - time.monotonic() - reserve
    if remaining <= 1:
        raise LeaseDeadlineError("Lease budget exhausted")
    return min(cap, remaining)


def negotiated_retouch_batch(body: dict[str, Any], requested: int) -> int:
    caps = body.get("capabilities")
    max_size = caps.get("retouchBatchSizeMax") if isinstance(caps, dict) else None
    if type(max_size) is not int or not 1 <= max_size <= MAX_RETOUCH_BATCH:
        return LEGACY_RETOUCH_BATCH
    return max(1, min(requested, max_size))


def read_throughput_settings(path: Path | None, defaults: tuple[int, int]) -> tuple[int, int]:
    """Only numeric settings; every claim reads a new atomic snapshot."""
    if path is None:
        return defaults
    try:
        with path.open("rb") as f:
            raw = f.read(4097)
        if len(raw) > 4096:
            return defaults
        body = json.loads(raw)
        if not isinstance(body, dict) or set(body) != {"retouchBatchSize", "retouchConcurrency"}:
            return defaults
        batch, jobs = body["retouchBatchSize"], body["retouchConcurrency"]
        if type(batch) is int and type(jobs) is int and 1 <= batch <= MAX_RETOUCH_BATCH and 1 <= jobs <= MAX_RETOUCH_CONCURRENCY:
            return batch, jobs
    except (OSError, ValueError):
        pass
    return defaults


def mac_free_bytes() -> int | None:
    """Legacy fallback; avoid double counting speculative/free pages."""
    if sys.platform != "darwin":
        return None
    try:
        output = subprocess.run(["/usr/bin/vm_stat"], capture_output=True, text=True, timeout=1.0, check=True).stdout
        size = int(re.search(r"page size of (\d+) bytes", output).group(1))
        pages = int(re.search(r"^Pages free:\s*(\d+)\.", output,re.M).group(1))
        return size * pages
    except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
        return None


def effective_retouch_concurrency(requested: int) -> int:
    # Reserve ~8 GiB installed RAM per slot; free-page guard is intentionally
    # conservative for full-size originals and competing creative apps.
    requested = max(1, min(int(requested), MAX_RETOUCH_CONCURRENCY))
    try:
        physical = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
        if physical > 0:
            requested = min(requested, max(1, physical // (8 * 1024**3)))
    except (ValueError, OSError):
        # If capacity cannot be measured, retain at most 2 requested slots.
        requested = min(requested, 2)
    free = mac_free_bytes()
    if free is None:
        requested = min(requested, 4)
    else:
        gib = free / 1024**3
        max_free_slots = 1 if gib < 2 else 2 if gib < 4 else 4 if gib < 10 else 6
        requested = min(requested, max_free_slots)
    return int(requested)


class OrderedSync:
    """Ordered album scene-sync gate; failed early items cannot deadlock it."""
    def __init__(self) -> None:
        self.condition = Condition()
        self.next = 0
        self.finished: set[int] = set()

    def finish(self, index: int) -> None:
        with self.condition:
            if index >= self.next:
                self.finished.add(index)
            while self.next in self.finished:
                self.finished.remove(self.next)
                self.next += 1
            self.condition.notify_all()

    @contextmanager
    def turn(self, index: int):
        with self.condition:
            self.condition.wait_for(lambda: index == self.next)
            try:
                yield
            finally:
                self.finish(index)



def _ts() -> str:
    return time.strftime("%H:%M:%S")


def _load_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k:
            values[k] = v
    return values


def _save_env_file(path: Path, server_url: str, worker_key: str) -> None:
    content = (
        "# Snapflare Mac Pull Worker credentials (kept outside git repo)\n"
        f'SNAPFLARE_SERVER_URL="{server_url}"\n'
        f'SNAPFLARE_WORKER_KEY="{worker_key}"\n'
    )
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as tmp:
        tmp.write(content)
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def _normalize_server_url(raw: str) -> str:
    url = raw.strip().rstrip("/")
    if not url:
        return ""
    if not url.startswith("http://") and not url.startswith("https://"):
        url = "https://" + url
    parsed = urllib.parse.urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or parsed.path):
        raise ValueError("Use the HTTPS origin of the Snapflare server")
    return url


def _http_json(
    url: str,
    worker_key: str,
    body: dict[str, Any],
    timeout: float = 120.0,
) -> tuple[int, dict[str, Any]]:
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("Worker control API requires HTTPS")
    data = json.dumps(body, allow_nan=False).encode("utf-8")
    if len(data) > 65536:
        raise ValueError("Oversized metadata")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Snapflare-Worker-Key": worker_key,
            "X-Snapflare-Protocol": "r2-v2",
            "User-Agent": f"Snapflare-Mac-Worker/{ENGINE_VERSION}",
        },
    )
    try:
        with _image_opener().open(req, timeout=timeout) as resp:
            raw = resp.read(256 * 1024).decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read(8192).decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            parsed = {"error": raw[:300]}
        return exc.code, parsed


class _NoImageRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Any:
        raise RuntimeError('Image redirects are not allowed')


def _image_opener() -> Any:
    return urllib.request.build_opener(_NoImageRedirect())


def _upload_staged_jpeg(upload_url: str, jpeg_bytes: bytes, timeout: float = 90.0) -> None:
    req = urllib.request.Request(
        require_signed_r2_url(upload_url),
        data=jpeg_bytes,
        method="PUT",
        headers={
            "Content-Type": "image/jpeg",
            "Content-Length": str(len(jpeg_bytes)),
            "If-None-Match": "*",
            "x-amz-checksum-sha256": b2a_base64(hashlib.sha256(jpeg_bytes).digest(), newline=False).decode("ascii"),
            "x-amz-meta-sha256": hashlib.sha256(jpeg_bytes).hexdigest(),
            "User-Agent": f"Snapflare-Mac-Worker/{ENGINE_VERSION}",
        },
    )
    with _image_opener().open(req, timeout=timeout) as resp:
        if resp.status < 200 or resp.status >= 300:
            raise RuntimeError(f"R2 upload returned HTTP {resp.status}")


def _download_photo_bytes(
    server_url: str,
    download_url: str,
    requires_worker_auth: bool,
    worker_key: str,
    timeout: float = 90.0,
) -> bytes:
    if requires_worker_auth:
        raise ValueError('Legacy web image proxy disabled; migrate original to R2')
    url = require_signed_r2_url(download_url)
    headers = {"User-Agent": f"Snapflare-Mac-Worker/{ENGINE_VERSION}"}
    req = urllib.request.Request(url, headers=headers, method="GET")
    limit = 128 * 1024 * 1024
    with _image_opener().open(req, timeout=timeout) as resp:
        length = resp.headers.get('Content-Length')
        if length and int(length) > limit:
            raise ValueError('Original exceeds worker size limit')
        raw = resp.read(limit + 1)
        if len(raw) > limit:
            raise ValueError('Original exceeds worker size limit')
        return raw



def _send_metadata(url: str, key: str, body: dict[str, Any], deadline: float | None = None, reserve: float = 5.0) -> tuple[int, dict[str, Any]]:
    for attempt in range(3):
        try:
            code, response = _http_json(url, key, body, timeout=lease_timeout(deadline, 40, reserve))
            if code < 500 or attempt == 2:
                return code, response
        except (OSError, TimeoutError):
            if attempt == 2:
                raise
        time.sleep(1 << attempt)
    raise RuntimeError("Request failed")


def _publish_jpegs(server: str, key: str, worker: str, lease: str, item: dict[str, Any], jpeg: bytes, deadline: float | None = None) -> None:
    from PIL import Image
    from .display_jpeg import build_display_and_thumb
    lease_timeout(deadline, 40)
    files, bodies = {}, {}
    with Image.open(io.BytesIO(jpeg)) as image:
        if image.format != 'JPEG' or image.width * image.height > 48_000_000 or image.mode != 'RGB':
            raise ValueError("Invalid rendered JPEG")
        files["original"] = {"width": image.width, "height": image.height}
        bodies["original"] = jpeg
        for branch, (data, width, height) in build_display_and_thumb(jpeg, image, item["edge"]).items():
            bodies[branch] = data
            files[branch] = {"width": width, "height": height}
    for branch, data in bodies.items():
        files[branch].update(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
    body = {"leaseId": lease, "photoId": item["photoId"], "workerName": worker,
            "engineVersion": ENGINE_VERSION, "files": files}
    budget = {"deadline": deadline, "reserve": 25.0} if deadline is not None else {}
    code, response = _send_metadata(server + "/api/retouch-worker/prepare", key, body, **budget)
    if code != 200 or not response.get("success") or set(response["uploads"]) != set(files):
        raise RuntimeError("Upload capability denied")
    for branch, data in bodies.items():
        for attempt in range(3):
            try:
                _upload_staged_jpeg(response["uploads"][branch], data, **({"timeout": lease_timeout(deadline, 60)} if deadline is not None else {}))
                break
            except urllib.error.HTTPError as error:
                # A lost successful PUT may replay as precondition failed.
                # The server must independently verify every HEAD before commit.
                if error.code == 412:
                    break
                if error.code < 500 or attempt == 2:
                    raise
            except OSError:
                if attempt == 2:
                    raise
            time.sleep(1 << attempt)


def completion_metadata(result: dict[str, Any], worker: str) -> dict[str, Any]:
    compact = []
    for decision in result["cullDecisions"]:
        row = {k: decision[k] for k in ("photo_id", "status", "reason", "burst_score", "burst_id")}
        quality = decision.get("quality") or {}
        row.update({k: quality.get(k) for k in ("blink_state", "eye_open_score", "face_sharpness")})
        compact.append(row)
    return {**result, "workerName": worker, "engineVersion": ENGINE_VERSION, "cullDecisions": compact}


class PartialResultReporter:
    """Serialize compact result commits; send after 2 seconds or 4 outcomes.

    Never downgrade to all-at-once after a possibly successful partial write.
    A lost acknowledgement must be safely retried using the identical body.
    """
    def __init__(self, job, server, key, worker):
        self.job, self.server, self.key, self.worker = job, server, key, worker
        self.deadline = lease_deadline(job)
        self.pending = []
        self.first_at = None
        self.failed = False
        self.committed = 0

    def add(self, pid, result):
        if self.failed:
            return
        self.pending.append((pid, result))
        if self.first_at is None:
            self.first_at = time.monotonic()
        self.flush_if_due()

    def timeout(self):
        if self.first_at is None or self.failed:
            return None
        return max(0.0, 2.0 - (time.monotonic() - self.first_at))

    def flush_if_due(self, force=False):
        if self.failed or not self.pending:
            return
        if not force and len(self.pending) < 4 and self.timeout() > 0:
            return
        chunk = self.pending[:]
        payload = completion_metadata({
            "leaseId": self.job["leaseId"], "retouchedPhotos": [r for _,r in chunk if r is not None],
            "failedPhotoIds": sorted(pid for pid,r in chunk if r is None),
            "cullDecisions": [], "deferredPhotoIds": [], "partial": True,
        }, self.worker)
        try:
            code, response = _send_metadata(f"{self.server}/api/retouch-worker/complete", self.key,
                                            payload, deadline=self.deadline)
            if code != 200 or not response.get("success"):
                raise RuntimeError(f"HTTP {code}")
        except Exception as exc:
            self.failed = True
            print(f"[{_ts()}] ⚠️ 增量结果提交失败 ({type(exc).__name__})，不再继续领取；剩余由租约恢复。", flush=True)
            return
        self.pending.clear()
        self.first_at = None
        self.committed += len(chunk)
        print(f"[{_ts()}] ✅ 增量入库 {len(chunk)} 张（本批累计 {self.committed} 张）", flush=True)


def supports_partial_retouch(response):
    caps = response.get("capabilities")
    return isinstance(caps, dict) and caps.get("partialRetouchComplete") is True


def pure_retouch_job(job):
    # Actions alone are not sufficient: an already-screened combined run can
    # contain only retouch actions even though the durable stream is cull-bound.
    return bool(job.get("partialRetouchComplete") is True and job.get("retouch") and
                not job.get("cull") and job.get("items") and
                all(item.get("action") == "retouch" for item in job["items"]))


def prefetch_headroom(response, requested, remaining):
    limit = negotiated_retouch_batch(response, requested)
    headroom = max(0, limit - remaining)
    return headroom if headroom >= max(2, limit // 2) else 0


# Combined cull/retouch leases retain a bounded, private spool of *immutable*
# original JPEGs. TemporaryFile descriptors disappear even after a hard process
# exit on macOS/POSIX. No file is written to application/cache or served to users.
def cull_fingerprint_flags(items, more_frames):
    """Time is a cheap exact prefilter; never skip enabled quality checks.

    An isolated timestamp cannot pass the current <=2.5s adjacency test. For
    unknown timestamps, grouping is forbidden. Preserve boundary candidates
    and conservative fingerprints if the incoming capture order is not sorted.
    """
    timestamps = [it.get("timestamp") for it in items]
    known = lambda t: type(t) in (int,float) and math.isfinite(t)
    numeric = [t for t in timestamps if known(t)]
    sorted_capture = numeric == sorted(numeric) and len(numeric)==len(timestamps)
    flags = []
    for i, t in enumerate(timestamps):
        if not known(t):
            flags.append(False)
            continue
        if not sorted_capture:
            flags.append(True)
            continue
        adjacent = [timestamps[j] for j in (i-1,i+1) if 0<=j<len(timestamps)]
        flags.append(any(known(n) and abs(t-n)<=2.5 for n in adjacent) or
                     (i==len(timestamps)-1 and bool(more_frames)))
    return flags


COMBINED_SPOOL_MAX_BYTES = 512 * 1024**2
COMBINED_SPOOL_FREE_RESERVE = 1024**3
COMBINED_MAX_RETOUCH_SLOTS = 4


class CombinedSourceSpool:
    """Hold only a bounded set of originals until their bursts are finalized."""
    def __init__(self) -> None:
        self.lock = Lock()
        self.files = {}
        self.used = 0

    def __enter__(self):
        return self

    def __exit__(self, _ty, _value, _tb):
        with self.lock:
            for file, _ in self.files.values():
                file.close()
            self.files.clear()
            self.used = 0

    def put(self, pid: str, raw: bytes) -> bool:
        # Keep cull/camera metadata validation on the R2 download path. This
        # stores only the successfully validated byte sequence, never a URL.
        n = len(raw)
        with self.lock:
            if pid in self.files or n > COMBINED_SPOOL_MAX_BYTES - self.used:
                return False
            file = None
            try:
                if shutil.disk_usage(tempfile.gettempdir()).free < n + COMBINED_SPOOL_FREE_RESERVE:
                    return False
                file = tempfile.TemporaryFile(mode="w+b")
                file.write(raw)
                file.flush()
                self.files[pid] = (file, n)
                self.used += n
                return True
            except OSError:
                if file is not None:
                    file.close()
                return False  # recover by the original, bounded R2 read

    def take(self, pid: str) -> bytes | None:
        with self.lock:
            entry = self.files.pop(pid, None)
        if entry is None:
            return None
        file, n = entry
        try:
            file.seek(0)
            raw = file.read(n + 1)
            return raw if len(raw) == n else None
        except OSError:
            return None
        finally:
            file.close()
            with self.lock:
                self.used -= n

    def discard(self, pid: str) -> None:
        with self.lock:
            entry = self.files.pop(pid, None)
            if entry is not None:
                file, n = entry
                file.close()
                self.used -= n


def process_combined_lease(items, cull_items, direct_retouch_items, job, download,
                           retouch_one, adapter, get_landmarker, parallelism, deadline,
                           landmarker_factory=None, resource_plan: StagePlan|None=None,
                           analysis_cache:CullAnalysisCache|None=None,analysis_policy:str|None=None):
    """Bounded independent frame analysis, deterministic capture-order grouping.

    Only a finalized burst's selected winner enters the retouch pool. The
    unfinished tail is still deferred to the next lease; the server's whole-
    lease atomic publication contract remains unchanged.
    """
    from realtime_pipeline.quality_cull import BurstCullerSession, analyze_frame_quality
    culler = BurstCullerSession(
        max_gap_sec=2.5, max_burst_span_sec=5.5, max_burst_size=7,
        burst_sim_threshold=0.85, drop_single_blink=True,
    )
    item_map = {str(it["photoId"]): it for it in cull_items}
    flags=cull_fingerprint_flags(cull_items,job.get("moreFrames"))
    # Independent IMAGE-mode landmarker instances, never shared across
    # inference threads. Reserve one retouch slot when adding a second cull
    # lane so combined tasks do not grow the expensive full-resolution pool.
    cull_slots = (resource_plan.cull_slots if resource_plan else
        (2 if landmarker_factory is not None and parallelism >= 3 else 1))
    edit_slots = resource_plan.edit_slots if resource_plan else max(1, parallelism - cull_slots)
    stage_budget = BoundedSemaphore(parallelism)
    limiter = StageLimiter(resource_plan,on_throttle=lambda n,reason:print(
        f"  资源压力降级: 本租约并发 {n} · {reason}",flush=True)) if resource_plan else None

    def admit(kind,index=None):
        return limiter.enter(kind,index) if limiter is not None else stage_budget
    gate = OrderedSync() if edit_slots > 1 else None
    deferred_ids, failed_ids, decisions, retouched = [], [], [], []
    futures, results = {}, {}
    selected_n = culled_n = burst_n = next_winner = 0
    session_local = local()
    models = []
    metrics_lock = Lock()
    metrics = {"cull_get_s": 0.0, "cull_analysis_s": 0.0, "cull_frames": 0,
               "spool_hits": 0, "winner_get_s": 0.0, "winner_engine_s": 0.0,
               "winner_publish_s": 0.0, "cull_wait_s": 0.0, "edit_wait_s": 0.0,
               "analysis_cache_hits": 0, "analysis_cache_misses": 0}
    started = time.monotonic()

    def record(name, amount):
        with metrics_lock:
            metrics[name] += amount

    # Legacy/test call sites can supply a single shared instance only: use one
    # serial frame lane in that case. No concurrent accesses to that instance.
    def model():
        if cull_slots == 1:
            return get_landmarker()
        instance = getattr(session_local, "landmarker", None)
        if instance is None:
            instance = landmarker_factory()
            session_local.landmarker = instance
            with metrics_lock:
                models.append(instance)
        return instance

    print(f"  连拍流水线: 独立筛选 {cull_slots} · 有序分组 · 已确认照片精修并发 {edit_slots}", flush=True)

    def can_start():
        try:
            lease_timeout(deadline, 90)
            return True
        except LeaseDeadlineError:
            return False

    try:
        with CombinedSourceSpool() as spool, \
             ThreadPoolExecutor(max_workers=cull_slots, thread_name_prefix="snapflare-cull-analyze") as reads, \
             ThreadPoolExecutor(max_workers=edit_slots, thread_name_prefix="snapflare-combined-edit") as edits:
            analyses = {}

            def analyze_one(index,it):
                pid = str(it["photoId"])
                ts_val = float(it["timestamp"]) if it.get("timestamp") is not None else None
                if analysis_cache is not None:
                    cached=analysis_cache.get(it.get("sourceSha256"),analysis_policy,flags[index],pid,ts_val)
                    if cached is not None:
                        record("analysis_cache_hits",1)
                        # No image transfer or model call; a selected winner
                        # still fetches its original on demand for retouch.
                        return cached
                    record("analysis_cache_misses",1)
                # At the one-slot safety floor, a full-res edit and frame
                # inference cannot overlap. Above it, the two bounded pools
                # consume disjoint shares of the same effective slot budget.
                t = time.monotonic()
                with admit("cull"):
                    record("cull_wait_s", time.monotonic() - t)
                    t = time.monotonic()
                    raw = download(it)
                    record("cull_get_s", time.monotonic() - t)
                    t = time.monotonic()
                    spool.put(pid, raw)
                    rgb_u8, _ = decode_bytes_to_srgb(raw, max_edge=1600)
                    del raw
                    fp={} if flags[index] else {"compute_burst_fingerprint":False}
                    rep = analyze_frame_quality(rgb_u8, landmarker=model(), photo_id=pid,
                                                timestamp=ts_val, yunet_path=adapter.yunet_path,**fp)
                    record("cull_analysis_s",time.monotonic()-t)
                    record("cull_frames",1)
                    if analysis_cache is not None:
                        analysis_cache.put(it.get("sourceSha256"),analysis_policy,flags[index],rep)
                    return rep

            def save_results(block: bool = False):
                if not futures:
                    return
                done, _ = wait(futures, timeout=None if block else 0, return_when=FIRST_COMPLETED)
                for future in done:
                    results[futures.pop(future)] = future.result()

            def submit_winner(it):
                nonlocal next_winner
                pid = str(it["photoId"])
                if not can_start():
                    failed_ids.append(pid)
                    spool.discard(pid)
                    return
                t = time.monotonic()
                while len(futures) >= edit_slots:
                    save_results(True)
                record("edit_wait_s", time.monotonic() - t)
                if not can_start():
                    failed_ids.append(pid)
                    spool.discard(pid)
                    return
                index = next_winner
                next_winner += 1

                def source():
                    raw = spool.take(pid)
                    if raw is not None:
                        record("spool_hits", 1)
                        return raw
                    return download(it)

                def run_edit():
                    t = time.monotonic()
                    with admit("edit",index):
                        record("edit_wait_s", time.monotonic() - t)
                        return retouch_one((index, it), gate, source, len(items), record)
                futures[edits.submit(run_edit)] = index

            def finalize(burst):
                nonlocal selected_n, culled_n, burst_n
                burst_n += 1
                for dec in burst["decisions"]:
                    pid = str(dec["photo_id"])
                    decisions.append(dec)
                    if str(dec.get("status") or "") in ("SELECTED_BEST", "SELECTED_BEST_FALLBACK"):
                        selected_n += 1
                        if pid in item_map:
                            submit_winner(item_map[pid])
                    else:
                        culled_n += 1
                        spool.discard(pid)

            # GET/decode/face inference order is immaterial. Feed *only* the
            # compact FrameQualityReport to the burst state machine, strictly
            # in capture order, bounded to cull_slots outstanding results.
            cursor = 0

            def fill_analyses():
                nonlocal cursor
                while cursor < len(cull_items) and len(analyses) < cull_slots and can_start():
                    analyses[cursor] = reads.submit(analyze_one,cursor,cull_items[cursor])
                    cursor += 1

            fill_analyses()
            for i, it in enumerate(cull_items):
                pid = str(it["photoId"])
                future = analyses.pop(i, None)
                try:
                    if future is None:
                        raise LeaseDeadlineError("Lease budget exhausted")
                    waited = time.monotonic()
                    rep = future.result()
                    record("cull_wait_s", time.monotonic() - waited)
                    # Finish already-started analysis but do not initiate new
                    # work after the lease budget is exhausted.
                    if not can_start():
                        raise LeaseDeadlineError("Lease budget exhausted")
                except Exception as exc:
                    print(f"  筛选失败 {pid}: {type(exc).__name__}", flush=True)
                    failed_ids.append(pid)
                    spool.discard(pid)
                else:
                    fill_analyses()
                    for burst in culler.ingest(rep):
                        finalize(burst)
                finally:
                    fill_analyses()
                    save_results()

            tail = culler.flush()
            if job.get("moreFrames") and tail and len(tail[-1]["decisions"]) < 7 and (burst_n or failed_ids) and all(
                    item_map[str(d["photo_id"])].get("timestamp") is not None for d in tail[-1]["decisions"]):
                deferred_ids = [str(d["photo_id"]) for d in tail.pop()["decisions"]]
                for pid in deferred_ids:
                    spool.discard(pid)
            for burst in tail:
                finalize(burst)
            print(f"  连拍筛选完成: {burst_n} 组 | 保留 {selected_n} 张 | 隐藏 {culled_n} 张", flush=True)

            # Preserve the old SceneSync ordering: all selected cull frames
            # first, then already-screened retouch-only frames in claim order.
            for it in direct_retouch_items:
                submit_winner(it)
            while futures:
                save_results(True)
            for future in analyses.values():
                future.cancel()
            for index in sorted(results):
                pid, outcome = results[index]
                if outcome is None:
                    failed_ids.append(pid)
                else:
                    retouched.append(outcome)
    finally:
        # Executors have joined. Each independently owned model is now idle.
        for instance in models:
            try:
                instance.close()
            except Exception:
                pass

    # Aggregate timings only, no source URLs, identifiers or photo content.
    summary = " ".join(f"{k}={v:.2f}" for k, v in metrics.items())
    print(f"  连拍流水线统计 wall_s={time.monotonic()-started:.2f} {summary}", flush=True)
    return {
        "leaseId": str(job["leaseId"]), "cullDecisions": decisions,
        "retouchedPhotos": retouched, "failedPhotoIds": sorted(set(failed_ids)),
        "deferredPhotoIds": deferred_ids,
    }


def process_claimed_job(
    job: dict[str, Any],
    server_url: str,
    worker_key: str,
    adapter: RetouchEngineAdapter,
    get_landmarker: Any,
    worker_name: str = "Mac Worker",
    retouch_concurrency: int = 1,
    reporter: PartialResultReporter | None = None,
    prefetch=None,
    landmarker_factory=None,
    resource_plan: StagePlan|None=None,
    analysis_cache:CullAnalysisCache|None=None,
) -> dict[str, Any]:
    """Download originals, execute local culling/V5.1.2 retouch, return payload for /complete."""
    lease_id = str(job["leaseId"])
    session_id = str(job.get("sessionId") or f"project-{job.get('projectId', 'default')}")
    cfg = job.get("config") or {}
    items = list(job.get("items") or [])
    do_cull = bool(job.get("cull"))
    do_retouch = bool(job.get("retouch"))
    deadline = lease_deadline(job)
    analysis_policy=policy_token(job) if analysis_cache is not None else None

    print(
        f"[{_ts()}] 领到批次 {lease_id[:8]} | 项目 {str(job.get('projectId', ''))[:8]} | "
        f"{len(items)} 张 | 筛选={do_cull} 修图={do_retouch}",
        flush=True,
    )

    # Keep only one original/decoded image at a time; the burst culler retains
    # compact reports and its unfinished group, not image payloads.
    deferred_ids: list[str] = []
    failed_ids: list[str] = []
    cull_decisions: list[dict[str, Any]] = []
    retouch_targets: list[dict[str, Any]] = []
    cull_items = [it for it in items if it.get("action") == "cull"]
    direct_retouch_items = [it for it in items if it.get("action") == "retouch"]

    def download(item: dict[str, Any]) -> bytes:
        received = _download_photo_bytes(
            server_url=server_url,
            download_url=str(item["downloadUrl"]),
            requires_worker_auth=bool(item.get("requiresWorkerAuth")),
            worker_key=worker_key,
            **({"timeout": lease_timeout(deadline, 90)} if deadline is not None else {}),
        )
        lease_timeout(deadline, 90)

        if item.get("sourceSha256") and hashlib.sha256(received).hexdigest() != item["sourceSha256"]:
            raise ValueError("Source checksum mismatch")
        if resource_plan is not None:
            from PIL import Image
            with Image.open(io.BytesIO(received)) as header:
                pixels=header.width*header.height
                if pixels<=0 or pixels>MAX_SOURCE_PIXELS or (job.get("retouch") and pixels>resource_plan.max_pixels):
                    raise ValueError("Source dimensions exceed safe lease budget")
        return received

    def retouch_one(entry: tuple[int, dict[str, Any]], gate=None, source=None, total=None, record=None) -> tuple[str, dict[str, Any] | None]:
        index, it = entry
        pid = str(it["photoId"])
        fname = str(it.get("fileName") or pid)
        raw = res = None
        try:
            # The advertised deadline is authoritative. Leave time to send
            # all per-item completion metadata instead of starting stale work.
            lease_timeout(deadline, 90)
            opts = RetouchRequestOptions(
                max_edge=0,
                jpeg_quality=95,
                preset=str(cfg.get("preset") or "clean_tech_cool"),
                intensity=float(cfg.get("intensity", 1.0)),
                skin_smooth_strength=float(cfg.get("skin_smooth_strength", 0.54)),
                enable_crop_2a=bool(cfg.get("enable_crop_2a", True)),
                enable_screen_moire=bool(cfg.get("enable_screen_moire", True)),
                session_id=session_id,
                timestamp=float(it["timestamp"]) if it.get("timestamp") is not None else None,
            )
            stage_started = time.monotonic()
            raw = source() if source is not None else download(it)
            if record: record("winner_get_s", time.monotonic()-stage_started)
            stage_started = time.monotonic()
            # Independent original decode/analyze/render/upload; shared
            # scene color cache sync remains in exact claim order.
            if gate is None:
                res = adapter.process_bytes(raw, opts)
            else:
                res = adapter.process_bytes(raw, opts, sync_turn=gate.turn(index))
            raw = None
            if record: record("winner_engine_s", time.monotonic()-stage_started)
            lease_timeout(deadline, 90)
            route = (res.params.get("scene_route") or {}).get("route", "default")
            print(
                f"  [修图 {index + 1}/{total if total is not None else len(retouch_targets)}] {fname} -> route={route}, "
                f"{res.timing_ms['total']:.0f} ms, {len(res.jpeg_bytes) / 1024:.0f} KB, "
                f"QC={'OK' if res.qc.get('passed') else 'WARN'}",
                flush=True,
            )
            stage_started = time.monotonic()
            _publish_jpegs(server_url, worker_key, worker_name, lease_id, it, res.jpeg_bytes,
                           **({"deadline": deadline} if deadline is not None else {}))
            if record: record("winner_publish_s", time.monotonic()-stage_started)
            crop = res.params.get("crop") or {}
            return pid, {
                "photoId": pid, "qc_passed": bool(res.qc.get("passed")),
                "timing_ms": float(res.timing_ms["total"]), "route": str(route)[:128],
                "is_group_photo": bool((res.params.get("scene_route") or {}).get("is_group_photo")),
                "crop_applied": bool(crop.get("applied")), "crop_deg": float(crop.get("rotate_deg") or 0),
                "moire_applied": bool((res.screen_moire_meta or {}).get("applied")),
            }
        except Exception as exc:
            print(f"  [修图失败] {fname}: {type(exc).__name__}", flush=True)
            return pid, None
        finally:
            if gate is not None:
                gate.finish(index)
            raw = res = None

    if cull_items and do_retouch:
        # No partial commit for mixed/cull leases: pipeline only confirmed
        # winners locally and keep the existing atomic server contract.
        slots = (resource_plan.total_slots if resource_plan else
                 min(COMBINED_MAX_RETOUCH_SLOTS, effective_retouch_concurrency(retouch_concurrency)))
        return process_combined_lease(items, cull_items, direct_retouch_items, job, download,
                                      retouch_one, adapter, get_landmarker, slots, deadline,landmarker_factory,
                                      resource_plan,analysis_cache,analysis_policy)

    if cull_items:
        from realtime_pipeline.quality_cull import BurstCullerSession, analyze_frame_quality

        lm = None
        cache_hits=cache_misses=0
        culler = BurstCullerSession(
            max_gap_sec=2.5,
            max_burst_span_sec=5.5,
            max_burst_size=7,
            burst_sim_threshold=0.85,
            drop_single_blink=True,
        )
        bursts: list[dict[str, Any]] = []
        item_map = {str(it["photoId"]): it for it in cull_items}
        flags=cull_fingerprint_flags(cull_items,job.get("moreFrames"))
        for index,it in enumerate(cull_items):
            pid = str(it["photoId"])
            try:
                ts_val=float(it["timestamp"]) if it.get("timestamp") is not None else None
                rep=analysis_cache.get(it.get("sourceSha256"),analysis_policy,flags[index],pid,ts_val) if analysis_cache else None
                if rep is not None:
                    cache_hits+=1
                else:
                    if analysis_cache is not None:cache_misses+=1
                    raw=download(it)
                    rgb_u8,_=decode_bytes_to_srgb(raw,max_edge=1600)
                    del raw
                    if lm is None:lm=get_landmarker()
                    rep=analyze_frame_quality(rgb_u8,landmarker=lm,photo_id=pid,timestamp=ts_val,
                        yunet_path=adapter.yunet_path,
                        **({} if flags[index] else {"compute_burst_fingerprint":False}))
                    if analysis_cache is not None:
                        analysis_cache.put(it.get("sourceSha256"),analysis_policy,flags[index],rep)
                    del rgb_u8
                bursts.extend(culler.ingest(rep))
            except Exception as exc:
                print(f"  筛选失败 {pid}: {type(exc).__name__}", flush=True)
                failed_ids.append(pid)
            finally:
                raw = None
                rgb_u8 = None
        # The next claim replays at most six incomplete tail frames from R2.
        # No tentative winner is published, nor is the tail counted as failed.
        # A full seven-frame burst cannot accept another frame.
        tail = culler.flush()
        if job.get("moreFrames") and tail and len(tail[-1]["decisions"]) < 7 and (bursts or failed_ids) and all(
                item_map[str(d["photo_id"])].get("timestamp") is not None for d in tail[-1]["decisions"]):
            deferred_ids = [str(d["photo_id"]) for d in tail.pop()["decisions"]]
        bursts.extend(tail)
        cull_decisions = [d for b in bursts for d in b["decisions"]]

        selected_n = 0
        culled_n = 0
        for dec in cull_decisions:
            st = str(dec.get("status") or "")
            if st in ("SELECTED_BEST", "SELECTED_BEST_FALLBACK"):
                selected_n += 1
                if do_retouch and str(dec["photo_id"]) in item_map:
                    retouch_targets.append(item_map[str(dec["photo_id"])])
            else:
                culled_n += 1
        print(
            f"  连拍筛选完成: {len(bursts)} 组 | 保留 {selected_n} 张 | 隐藏 {culled_n} 张"
            + (f" | 缓存命中 {cache_hits} · 未命中 {cache_misses}" if analysis_cache is not None else ""),
            flush=True,
        )

    retouch_targets.extend(direct_retouch_items)

    retouched_photos: list[dict[str, Any]] = []
    if do_retouch and retouch_targets:
        # Never change ordering or memory bounds for cull/burst and mixed jobs.
        parallelism = 1 if do_cull or cull_items else min(
            resource_plan.edit_slots if resource_plan else effective_retouch_concurrency(retouch_concurrency),
            len(retouch_targets))
        gate = OrderedSync() if parallelism > 1 else None
        limiter=StageLimiter(resource_plan,on_throttle=lambda n,reason:print(
            f"  资源压力降级: 本租约并发 {n} · {reason}",flush=True)) if resource_plan else None

        def run_retouch(entry):
            if limiter is None:return retouch_one(entry,gate)
            with limiter.enter("edit",entry[0]):return retouch_one(entry,gate)
        print(f"  本批精修并发 {parallelism} · {len(retouch_targets)} 张", flush=True)

        def collect(results: Any) -> None:
            for pid, result in results:
                if result is None:
                    failed_ids.append(pid)
                else:
                    retouched_photos.append(result)

        if reporter is not None:
            # Advance independent local slots; report network-complete outcomes
            # without waiting for an earlier slow image. The SceneSync gate still
            # observes claim order. Do not retain decoded pixels in the reporter.
            outcomes = {}
            in_flight = {}
            next_index = 0
            prefetched = False
            with ThreadPoolExecutor(max_workers=parallelism, thread_name_prefix="snapflare-retouch") as pool:
                while in_flight or next_index < len(retouch_targets):
                    if reporter.failed:
                        # Complete current active I/O gracefully, but do not
                        # initiate any more work on a broken lease connection.
                        if not in_flight:
                            break
                    else:
                        while len(in_flight) < parallelism and next_index < len(retouch_targets):
                            future = pool.submit(run_retouch,(next_index,retouch_targets[next_index]))
                            in_flight[future] = next_index
                            next_index += 1
                    if not in_flight:
                        break
                    if prefetch and not prefetched and not reporter.failed and len(retouch_targets)-len(outcomes) <= parallelism:
                        prefetched = bool(prefetch())
                    finished, _ = wait(in_flight, timeout=reporter.timeout(), return_when=FIRST_COMPLETED)
                    for future in finished:
                        index = in_flight.pop(future)
                        outcome = future.result()
                        outcomes[index] = outcome
                        reporter.add(*outcome)
                    reporter.flush_if_due()
            reporter.flush_if_due(force=True)
            collect(outcomes[index] for index in sorted(outcomes))
        elif parallelism == 1:
            collect(map(run_retouch, enumerate(retouch_targets)))
        else:
            # Legacy backend requires complete outcomes for every lease item.
            with ThreadPoolExecutor(max_workers=parallelism, thread_name_prefix="snapflare-retouch") as pool:
                collect(pool.map(run_retouch, enumerate(retouch_targets)))

    return {
        "leaseId": lease_id,
        "cullDecisions": cull_decisions,
        "retouchedPhotos": retouched_photos,
        "failedPhotoIds": sorted(set(failed_ids)),
        "deferredPhotoIds": deferred_ids,
    }


def _resolve_credentials(args: argparse.Namespace) -> tuple[str, str]:
    saved = _load_env_file(args.env_file) if not args.no_saved else {}
    server = _normalize_server_url(
        args.server
        or os.environ.get("SNAPFLARE_SERVER_URL", "")
        or saved.get("SNAPFLARE_SERVER_URL", "")
    )
    key = (
        args.key
        or os.environ.get("SNAPFLARE_WORKER_KEY", "")
        or saved.get("SNAPFLARE_WORKER_KEY", "")
    ).strip()

    prompted = False
    if not server:
        prompted = True
        entered = input("请输入 Snapflare 访问地址 [https://snapflare.filmstein.com]: ").strip()
        server = _normalize_server_url(entered or "https://snapflare.filmstein.com")
    if not key:
        prompted = True
        key = getpass.getpass("请输入网页后台生成的连接密钥 (Worker Key，输入时不回显): ").strip()

    if not server or not key or any(c in key for c in ('\n', '\r', '"')):
        print("错误：必须提供访问地址和连接密钥。", file=sys.stderr)
        sys.exit(2)

    if prompted and not args.no_save and sys.stdin.isatty():
        ans = input(f"是否保存地址与密钥到 {args.env_file}（下次免重输，仅本机可读）[Y/n]: ").strip().lower()
        if ans in ("", "y", "yes"):
            _save_env_file(args.env_file, server, key)
            print(f"已保存到 {args.env_file}（权限 600）", flush=True)

    return server, key


def main() -> None:
    default_name = f"{socket.gethostname().split('.')[0]} ({platform.machine()})"
    default_yunet = (
        Path("ai-lab/retouch_service/models/yunet.onnx")
        if Path("ai-lab/retouch_service/models/yunet.onnx").exists()
        else Path("ai-lab/private/yunet.onnx")
    )
    parser = argparse.ArgumentParser(description="Snapflare Mac Local Pull Worker (Outbound HTTPS)")
    parser.add_argument("--server", default="", help="Snapflare server URL, e.g. https://snapflare.filmstein.com")
    parser.add_argument("--key", default="", help="Worker key generated in Snapflare web panel")
    parser.add_argument("--name", default=default_name, help="Display name shown in web UI")
    parser.add_argument("--env-file", type=Path, default=DEFAULT_ENV_FILE, help="Optional saved credentials file")
    parser.add_argument("--no-saved", action="store_true", help="Ignore saved credentials and prompt")
    parser.add_argument("--no-save", action="store_true", help="Do not prompt to save credentials")
    parser.add_argument("--once", action="store_true", help="Claim and process at most one batch, then exit")
    parser.add_argument("--retouch-batch-size", type=int, choices=range(1, MAX_RETOUCH_BATCH + 1), default=3,
                        metavar="1..12", help="Requested server retouch claim size when supported")
    parser.add_argument("--retouch-concurrency", type=int, choices=range(1, MAX_RETOUCH_CONCURRENCY + 1), default=4,
                        metavar="1..6", help="Maximum concurrent pure-retouch items on this Mac")
    parser.add_argument("--throughput-settings", type=Path, default=None,
                        help="Optional local atomic JSON containing only batch size and concurrency (read each claim)")
    parser.add_argument("--yunet", type=Path, default=Path(os.environ.get("YUNET_PATH", str(default_yunet))))
    parser.add_argument(
        "--landmarker",
        type=Path,
        default=Path(os.environ.get("SNAPFLARE_LANDMARKER_PATH", "scripts/blink/face_landmarker.task")),
    )
    parser.add_argument(
        "--vivo-logo",
        type=Path,
        default=Path(os.environ.get("VIVO_LOGO_PATH", "ai-lab/private/vivo_brand_logo.png")),
    )
    args = parser.parse_args()

    server_url, worker_key = _resolve_credentials(args)

    print("============================================================", flush=True)
    print(f" Snapflare Mac 本地修图引擎 ({ENGINE_VERSION}) — 主动拉取模式", flush=True)
    print(f" 云相册地址: {server_url}", flush=True)
    print(f" 本机标识:   {args.name}", flush=True)
    throughput_defaults = (args.retouch_batch_size, args.retouch_concurrency)
    requested_batch, requested_parallel = read_throughput_settings(args.throughput_settings, throughput_defaults)
    print(f" 每批请求: {requested_batch} 张 · 用户并发上限: {requested_parallel} · 按拍摄尺寸和内存压力分配筛选/精修",flush=True)
    print(" 模式:       仅出站 HTTPS（无需公网 IP / 无需内网穿透）", flush=True)
    print("============================================================", flush=True)

    adapter = RetouchEngineAdapter(
        yunet_path=args.yunet,
        vivo_logo_path=args.vivo_logo if args.vivo_logo.exists() else None,
    )

    lm_holder: dict[str, Any] = {"instance": None}
    analysis_cache:CullAnalysisCache|None=None
    cache_disabled=False

    def new_landmarker() -> Any:
        if not args.landmarker.exists():
            raise FileNotFoundError(f"FaceLandmarker model not found: {args.landmarker}")
        from realtime_pipeline.quality_cull import create_face_landmarker
        return create_face_landmarker(args.landmarker, num_faces=16)

    def get_landmarker() -> Any:
        if lm_holder["instance"] is None:
            lm_holder["instance"] = new_landmarker()
        return lm_holder["instance"]

    claim_url = f"{server_url}/api/retouch-worker/claim"
    complete_url = f"{server_url}/api/retouch-worker/complete"
    connected_announced = False
    consecutive_errors = 0
    stop_requested = False
    capability_response: dict[str, Any] = {}
    capability_rejected = False
    last_claim_size = LEGACY_RETOUCH_BATCH
    last_concurrency = 1
    original_cv_threads: int | None = None
    prefetch_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="snapflare-claim")
    prefetched_future = None

    def claim(size):
        body = {"workerName": args.name, "engineVersion": ENGINE_VERSION}
        if not capability_rejected and (capability_response.get("capabilities") or {}).get("captureOrderingV1") is True:
            body["captureOrderingV1"] = True
        if size != LEGACY_RETOUCH_BATCH:
            body["retouchBatchSize"] = size
        return _http_json(claim_url, worker_key, body, timeout=30.0)

    def request_graceful_stop(_signum: int, _frame: Any) -> None:
        nonlocal stop_requested
        stop_requested = True

    # AppKit launcher sends SIGTERM: complete an already claimed batch, then
    # leave without pulling another lease. Ctrl+C retains its existing semantics.
    previous_sigterm_handler = signal.signal(signal.SIGTERM, request_graceful_stop)
    try:
        while not stop_requested or prefetched_future is not None:
            requested_batch, requested_parallel = read_throughput_settings(args.throughput_settings, throughput_defaults)
            claim_size = LEGACY_RETOUCH_BATCH if capability_rejected else negotiated_retouch_batch(capability_response, requested_batch)
            if claim_size != last_claim_size:
                last_claim_size = claim_size
                print(f"  服务端精修每批请求调整为 {claim_size} 张", flush=True)
            try:
                if prefetched_future is not None:
                    future, actual_size = prefetched_future
                    prefetched_future = None
                    code, res = future.result()
                else:
                    actual_size = claim_size
                    code, res = claim(actual_size)
                # New release advertised capability may disappear after server
                # rollback. Revert to legacy only after explicit validation rejection.
                if (actual_size != LEGACY_RETOUCH_BATCH or
                    (not capability_rejected and (capability_response.get("capabilities") or {}).get("captureOrderingV1") is True)) and code in (400, 422):
                    capability_response = {}
                    capability_rejected = True
                    continue
            except Exception as exc:
                connected_announced = False
                consecutive_errors += 1
                wait_s = min(15.0, 3.0 * consecutive_errors)
                print(f"[{_ts()}] 连接云端失败（{type(exc).__name__}），{wait_s:.0f}s 后自动重连...", flush=True)
                time.sleep(wait_s)
                continue

            if code == 401:
                print(
                    f"[{_ts()}] ❌ 密钥验证失败（401）！请在云相册后台「修图与筛选 → 连接 Mac 引擎」生成/确认密钥。",
                    file=sys.stderr,
                    flush=True,
                )
                sys.exit(1)

            if code != 200 or not res.get("success"):
                connected_announced = False
                consecutive_errors += 1
                wait_s = min(15.0, 3.0 * consecutive_errors)
                print(
                    f"[{_ts()}] 云端返回异常 HTTP {code}，{wait_s:.0f}s 后重试...",
                    flush=True,
                )
                time.sleep(wait_s)
                continue

            consecutive_errors = 0
            capability_response = res
            if not connected_announced:
                connected_announced = True
                print(f"[{_ts()}] ✅ 已成功连上云相册！等待待修照片（按 Ctrl+C 安全退出）...", flush=True)

            job = res.get("job")
            if not job:
                if args.once:
                    print(f"[{_ts()}] 当前队列为空（--once 模式退出）。", flush=True)
                    break
                poll_ms = int(res.get("pollAfterMs") or 6000)
                time.sleep(max(1.0, min(15.0, poll_ms / 1000.0)))
                continue

            actual_items=list(job.get("items") or [])
            if job.get("cull") and not cache_disabled:
                try:
                    if analysis_cache is None:
                        analysis_cache=CullAnalysisCache(build_cache_identity(args.yunet,args.landmarker))
                        print("  本机筛选缓存已启用: 最多256条、1MiB计费容量、30分钟、不上传",flush=True)
                    elif not analysis_cache.identity.still_current():
                        analysis_cache.clear();analysis_cache=None;cache_disabled=True
                        print("  模型文件有变化，本次进程禁用筛选缓存；重启后重新验证",flush=True)
                except (OSError,ValueError,TypeError,AttributeError,ImportError):
                    cache_disabled=True;analysis_cache=None
                    print("  筛选缓存版本无法验证，继续正常分析",flush=True)
            resource_plan=plan_lease(requested_parallel,actual_items,bool(job.get("cull")),
                                     bool(job.get("retouch")),True)
            concurrency=resource_plan.total_slots
            if concurrency != last_concurrency:
                # Safe boundary: neither the prior cull nor edit executor lives.
                import cv2
                if original_cv_threads is None:
                    original_cv_threads=cv2.getNumThreads()
                cv2.setNumThreads(max(1,(os.cpu_count() or 1)//concurrency) if concurrency>1 else original_cv_threads)
                last_concurrency=concurrency
            mem=resource_plan.snapshot
            print(f"  本租约资源预算: 用户上限 {resource_plan.user_limit} · "
                  f"筛选 {resource_plan.cull_slots} · 精修 {resource_plan.edit_slots} · "
                  f"同时最多 {concurrency} · 源像素上限 {resource_plan.max_pixels/1e6:.1f} MP · "
                  f"估计工作预算 {resource_plan.stage_budget/1024**3:.1f} GiB · "
                  f"压力 {mem.pressure if mem.pressure is not None else 'unknown'} · {resource_plan.reason}",flush=True)
            t_batch = time.perf_counter()
            reporter = (PartialResultReporter(job, server_url, worker_key, args.name.strip())
                        if supports_partial_retouch(res) and pure_retouch_job(job) else None)
            def prefetch_next():
                nonlocal prefetched_future
                if args.once or stop_requested or reporter is None or prefetched_future is not None:
                    return
                next_requested, _ = read_throughput_settings(args.throughput_settings, throughput_defaults)
                remaining = len(job["items"]) - reporter.committed
                headroom = prefetch_headroom(res, next_requested, remaining)
                # The durable server also enforces its own outstanding cap.
                # Avoid one-photo chatter; let a nearly full batch drain.
                if headroom:
                    prefetched_future = (prefetch_pool.submit(claim, headroom), headroom)
                    print(f"  剩余 {remaining} 张，后台预取下一批最多 {headroom} 张", flush=True)
                    return True
                return False

            completion = process_claimed_job(
                job=job,
                server_url=server_url,
                worker_key=worker_key,
                adapter=adapter,
                get_landmarker=get_landmarker, worker_name=args.name.strip(),
                retouch_concurrency=requested_parallel, reporter=reporter,prefetch=prefetch_next,
                landmarker_factory=new_landmarker,resource_plan=resource_plan,analysis_cache=analysis_cache,
            )
            if reporter is not None:
                if reporter.failed:
                    break
                print(f"[{_ts()}] ✅ 批次完成 ({time.perf_counter()-t_batch:.1f}s) | 增量结果入库 {reporter.committed} 张", flush=True)
                if args.once or (stop_requested and prefetched_future is None):
                    break
                continue
            completion = completion_metadata(completion, args.name.strip())

            try:
                deadline = lease_deadline(job)
                commit_started = time.perf_counter()
                c_code, c_res = _send_metadata(complete_url, worker_key, completion,
                                                **({"deadline": deadline} if deadline is not None else {}))
                dt_s = time.perf_counter() - t_batch
                print(f"  完整租约提交 commit_s={time.perf_counter()-commit_started:.2f}", flush=True)
                if c_code == 200 and c_res.get("success"):
                    print(
                        f"[{_ts()}] ✅ 批次完成 ({dt_s:.1f}s) | 入库精修 {c_res.get('persistedRetouched', 0)} 张 | "
                        f"写入筛选 {c_res.get('persistedCulled', 0)} 张 | 失败 {c_res.get('failed', 0)} 张",
                        flush=True,
                    )
                    for err_item in (c_res.get("errors") or []):
                        print(
                            f"    ⚠️ 服务端错误 [{err_item.get('photoId')}]: {err_item.get('error')}",
                            flush=True,
                        )
                else:
                    print(
                        f"[{_ts()}] ⚠️ 回传结果异常 HTTP {c_code}",
                        flush=True,
                    )
            except Exception as exc:
                print(f"[{_ts()}] ⚠️ 回传云端失败（任务会在租约到期后自动重试）: {type(exc).__name__}", flush=True)

            if args.once or stop_requested:
                break
            time.sleep(0.3)
    except KeyboardInterrupt:
        pass
    finally:
        prefetch_pool.shutdown(wait=True, cancel_futures=True)
        signal.signal(signal.SIGTERM, previous_sigterm_handler)
        print(f"\n[{_ts()}] 已安全停止 Mac 修图引擎。", flush=True)


if __name__ == "__main__":
    main()
