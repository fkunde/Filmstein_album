"""Small local-only reusable, content/model-addressed cull measurements.

No pixels, face boxes, identities, names, timestamps, URLs, credentials or
base64. Stores exact numeric facts and the optional float32 burst vector.
Cache hits rebind photo ID/time to the CURRENT claim. A hit is only possible
after a prior download verified the authoritative immutable source SHA.
"""
from __future__ import annotations
from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
import re
from threading import Lock
import time
from typing import Any,Callable

CACHE_SCHEMA = "cull-compact-v1;decode-maxedge1600-srgb;quality-and-burst-grid"
CACHE_MAX_BYTES = 1024*1024  # charged payload + conservative per-entry overhead
CACHE_MAX_ENTRIES = 256
CACHE_TTL_SECONDS = 30*60
MAX_FP_FLOATS = 2048


def source_sha(value: Any) -> str|None:
    return value if isinstance(value,str) and re.fullmatch(r"[a-f0-9]{64}",value) else None


def policy_token(job: dict) -> str|None:
    # Entire server settings object is included deliberately: changing any
    # module or threshold should conservatively miss, even if a future policy
    # uses more configuration keys. Exclude lease, photo IDs and timestamps.
    try:
        raw=json.dumps({k:job.get(k) for k in ("config","cullConfig","cullOptions","cullPolicy","screening","screeningOptions","cullModules")},
                       sort_keys=True,separators=(",",":"),allow_nan=False).encode()
        if len(raw)>16*1024:return None
        return hashlib.sha256(raw).hexdigest()
    except (TypeError,ValueError):return None


def _signature(path: Path):
    s=path.stat()
    return s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns


def _hash_file(h,path: Path):
    before=_signature(path)
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(65536),b""):h.update(chunk)
    if _signature(path)!=before:raise OSError("Model/source changed while measuring cache identity")


@dataclass(frozen=True)
class CacheIdentity:
    token:str
    model_paths:tuple[Path,...]=()
    model_signatures:tuple[tuple,...]=()
    def still_current(self):
        try:return tuple(_signature(p) for p in self.model_paths)==self.model_signatures
        except OSError:return False


def build_cache_identity(yunet:Path,landmarker:Path) -> CacheIdentity:
    """Hash exact model assets and all relevant source/decoder implementations.

    Build once for immutable installed runtime. If a model file is modified
    during the worker process, disable cache until restart rather than mix
    new-file hashes with an old in-memory detector.
    """
    import cv2,mediapipe,numpy,PIL
    from retouch_v3.version import ENGINE_VERSION
    root=Path(__file__).resolve().parents[1]
    models=(Path(yunet).resolve(strict=True),Path(landmarker).resolve(strict=True))
    model_signatures=tuple(_signature(p) for p in models)
    h=hashlib.sha256()
    h.update(json.dumps([CACHE_SCHEMA,ENGINE_VERSION,cv2.__version__,mediapipe.__version__,
      numpy.__version__,PIL.__version__],separators=(",",":")).encode())
    sources=(root/"retouch_service/pipeline.py",root/"retouch_service/worker.py",root/"retouch_service/cull_analysis_cache.py",root/"realtime_pipeline/quality_cull.py",
             *sorted((root/"retouch_v3").glob("*.py")))
    for path in (*models,*sources):
        h.update(path.name.encode());h.update(b"\0");_hash_file(h,path);h.update(b"\0")
    result=CacheIdentity(h.hexdigest(),models,model_signatures)
    if not result.still_current():raise OSError("Model changed while building cache identity")
    return result


@dataclass(frozen=True)
class _Facts:
    # Numeric precision is retained as Python float, not rounded JSON.
    width:int;height:int
    blink_state:str;primary_face_count:int;total_face_count:int
    face_sharpness:float;global_sharpness:float;eye_open_score:float
    expression_score:float;exposure_score:float;raw_quality_score:float
    fingerprint:bytes|None


@dataclass(frozen=True)
class _Entry:
    facts:_Facts
    expires:float
    charge:int


class CullAnalysisCache:
    def __init__(self,identity:CacheIdentity,max_entries=CACHE_MAX_ENTRIES,
                 max_bytes=CACHE_MAX_BYTES,ttl=CACHE_TTL_SECONDS,clock:Callable[[],float]=time.monotonic):
        self.identity=identity
        self.max_entries=max(1,min(max_entries,CACHE_MAX_ENTRIES))
        self.max_bytes=max(1,min(max_bytes,CACHE_MAX_BYTES))
        self.ttl=max(1,min(ttl,CACHE_TTL_SECONDS));self.clock=clock
        self.entries=OrderedDict();self.charged_bytes=0;self.lock=Lock()

    def clear(self):
        with self.lock:
            self.entries.clear();self.charged_bytes=0

    def _remove(self,key):
        row=self.entries.pop(key,None)
        if row is not None:self.charged_bytes-=row.charge

    def _key(self,sha,policy,fp):
        if not source_sha(sha) or not source_sha(policy):return None
        return (sha,self.identity.token,policy,bool(fp))

    def put(self,sha,policy,need_fp,report):
        key=self._key(sha,policy,need_fp)
        if key is None:return False
        import numpy as np
        try:
            w,h=int(report.width),int(report.height)
            nums=[float(getattr(report,k)) for k in ("face_sharpness","global_sharpness","eye_open_score",
              "expression_score","exposure_score","raw_quality_score")]
            primary,total=int(report.primary_face_count),int(report.total_face_count)
            if not (1<=w<=1600 and 1<=h<=1600 and 0<=primary<=total<=256 and
                    all(math.isfinite(x) for x in nums) and report.blink_state in ("clear","review","closed","no_face")):
                return False
            fp=None
            if need_fp:
                vec=report.fingerprint
                if (not isinstance(vec,np.ndarray) or vec.dtype!=np.float32 or vec.ndim!=1 or
                    not 1<=vec.size<=MAX_FP_FLOATS or not np.isfinite(vec).all()):return False
                # Preserve the exact float32 grid, no quantization or pHash.
                fp=np.ascontiguousarray(vec,dtype="<f4").tobytes()
            facts=_Facts(w,h,report.blink_state,primary,total,*nums,fp)
        except (AttributeError,TypeError,ValueError,OverflowError):
            return False
        charge=1024+(len(fp) if fp is not None else 0)
        if charge>self.max_bytes:return False
        with self.lock:
            self._remove(key)
            while self.entries and (len(self.entries)>=self.max_entries or self.charged_bytes+charge>self.max_bytes):
                self._remove(next(iter(self.entries)))
            self.entries[key]=_Entry(facts,self.clock()+self.ttl,charge)
            self.charged_bytes+=charge
        return True

    def get(self,sha,policy,need_fp,photo_id,timestamp):
        key=self._key(sha,policy,need_fp)
        if key is None:return None
        # A richer cached report can satisfy an isolated-frame request, but a
        # no-fingerprint measurement cannot satisfy a later possible burst.
        keys=[key] if need_fp else [key,(sha,self.identity.token,policy,True)]
        with self.lock:
            row=None
            for k in keys:
                candidate=self.entries.get(k)
                if candidate is None:continue
                if candidate.expires<=self.clock():self._remove(k);continue
                self.entries.move_to_end(k);row=candidate;break
        if row is None:return None
        import numpy as np
        from realtime_pipeline.quality_cull import FrameQualityReport
        f=row.facts
        fp=(np.frombuffer(f.fingerprint,dtype="<f4").copy() if need_fp and f.fingerprint is not None else None)
        if need_fp and fp is None:return None
        return FrameQualityReport(
          photo_id=photo_id,source_path=None,timestamp=timestamp,width=f.width,height=f.height,
          blink_state=f.blink_state,primary_face_count=f.primary_face_count,total_face_count=f.total_face_count,
          face_sharpness=f.face_sharpness,global_sharpness=f.global_sharpness,eye_open_score=f.eye_open_score,
          expression_score=f.expression_score,exposure_score=f.exposure_score,raw_quality_score=f.raw_quality_score,
          fingerprint=fp,
        )
