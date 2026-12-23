"""Real local AI on generated geometric images only; zero network/user images.

Run separately with --serial and without to compare scheduler resource plan
on the same source bytes. Dependencies/models come from authorised installed
Mac app, no production key, R2 or DB. Does not publish or store output JPEGs.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch
import cv2
import numpy as np
from PIL import Image,ImageDraw
from dataclasses import replace
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/"ai-lab"))
from retouch_service import worker
from retouch_service.pipeline import RetouchEngineAdapter
from retouch_service.resource_budget import plan_lease
from realtime_pipeline.quality_cull import create_face_landmarker

p=argparse.ArgumentParser()
p.add_argument("--yunet",type=Path,required=True)
p.add_argument("--landmarker",type=Path,required=True)
p.add_argument("--serial",action="store_true")
p.add_argument("--cache-check",action="store_true")
p.add_argument("--count",type=int,default=4,choices=(2,4,6))
args=p.parse_args()
W,H=4000,2667
files={}
items=[]
for i in range(args.count):
    # Deterministic gradients and blocks, no persons or actual photographs.
    a=np.empty((H,W,3),np.uint8)
    a[:,:,0]=np.linspace(30+i*10,215,W,dtype=np.uint8)[None,:]
    a[:,:,1]=np.linspace(40,190-i*6,H,dtype=np.uint8)[:,None]
    a[:,:,2]=110+i*12
    im=Image.fromarray(a)
    del a
    draw=ImageDraw.Draw(im)
    for k in range(12):
        x=100+((k*313+i*127) % 3100);y=150+((k*191+i*73)%2000)
        draw.rectangle((x,y,x+180,y+160),fill=((i*30+k*13)%255,(k*28)%255,(i*43+k*9)%255))
    out=io.BytesIO();im.save(out,format="JPEG",quality=92);im.close()
    raw=out.getvalue();pid=str(i);files[pid]=raw
    items.append({"photoId":pid,"action":"cull","timestamp":i*10.0,
      "downloadUrl":pid,"sourceSha256":hashlib.sha256(raw).hexdigest(),
      "sourceWidth":W,"sourceHeight":H,"edge":"4000","fileName":"synthetic"})
job={"leaseId":"benchmark","projectId":"synthetic","cull":True,"retouch":True,
     "items":items,"moreFrames":False}
adapter=RetouchEngineAdapter(yunet_path=args.yunet)
models=[]
def new_model():
    lm=create_face_landmarker(args.landmarker,num_faces=16)
    models.append(lm)
    return lm
singleton=[]
def get_model():
    if not singleton:singleton.append(create_face_landmarker(args.landmarker,num_faces=16))
    return singleton[0]
if args.cache_check:
    from retouch_service.cull_analysis_cache import CullAnalysisCache,build_cache_identity
    identity=build_cache_identity(args.yunet,args.landmarker)
    assert identity.still_current()
    cache=CullAnalysisCache(identity)
    # Adjacent captures exercise the EXACT real float32 fingerprint cache.
    for i,it in enumerate(items):it["timestamp"]=i*.1
    job["retouch"]=False
    calls=[]
    def download(**kw):
        calls.append(kw["download_url"]);return files[kw["download_url"]]
    try:
        with patch.object(worker,"_download_photo_bytes",side_effect=download):
            t=time.monotonic()
            first=worker.process_claimed_job(job,"https://fixture.invalid","fixture",adapter,get_model,analysis_cache=cache)
            first_s=time.monotonic()-t
            count=len(calls)
            t=time.monotonic()
            def forbidden():raise AssertionError("Cache hit must not open model")
            second=worker.process_claimed_job(job,"https://fixture.invalid","fixture",adapter,forbidden,analysis_cache=cache)
            second_s=time.monotonic()-t
        assert first["failedPhotoIds"]==second["failedPhotoIds"]==[]
        assert worker.completion_metadata(first,"fixture")==worker.completion_metadata(second,"fixture")
        assert count==args.count and len(calls)==count
        print("CACHE_BENCHMARK "+json.dumps({"first_s":round(first_s,4),"repeat_s":round(second_s,4),
            "first_gets":count,"repeat_gets":len(calls)-count,"charged_bytes":cache.charged_bytes,
            "server_compact_decisions_identical":True}))
    finally:
        for m in singleton:m.close()
    sys.exit(0)

plan=plan_lease(6,items,True,True,True)
if args.serial:plan=replace(plan,total_slots=1,cull_slots=1,edit_slots=1)
cv2.setNumThreads(max(1,(16 if sys.platform=="darwin" else 4)//plan.total_slots))
published={}
def publish(_server,_key,_worker,_lease,it,jpeg,**kw):
    published[it["photoId"]]=hashlib.sha256(jpeg).hexdigest()
t=time.monotonic()
try:
    with patch.object(worker,"_download_photo_bytes",side_effect=lambda **kw:files[kw["download_url"]]),patch.object(worker,"_publish_jpegs",side_effect=publish):
        result=worker.process_claimed_job(job,"https://fixture.invalid","fixture",adapter,get_model,
          retouch_concurrency=6,landmarker_factory=new_model,resource_plan=plan)
finally:
    for m in singleton:m.close()
elapsed=time.monotonic()-t
assert len(result["retouchedPhotos"])==args.count,result["failedPhotoIds"]
assert not result["failedPhotoIds"]
print("BENCHMARK "+json.dumps({"elapsed":round(elapsed,3),"mode":"serial" if args.serial else "adaptive",
 "slots":plan.total_slots,"cull_slots":plan.cull_slots,"edit_slots":plan.edit_slots,
 "pressure":plan.snapshot.pressure,"available_percent":plan.snapshot.available_percent,
 "budget_gib":round(plan.stage_budget/1024**3,2),"results":sorted(published.items())}))
