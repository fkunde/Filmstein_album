"""Exercise the real burst-grouping logic with synthetic reports and stubbed CV."""
import importlib.util
import pathlib
import resource
import sys
import types
import unittest
from unittest.mock import patch
import numpy as np
import test_worker_bounded as fixtures
ROOT=pathlib.Path(__file__).resolve().parents[2]
for module in ('cv2','mediapipe'):
 sys.modules.setdefault(module,types.ModuleType(module))
scene=types.ModuleType('retouch_v3.scene_sync');scene.compute_scene_fingerprint=lambda *a:np.array([1.0],dtype=np.float32)
sys.modules['retouch_v3.scene_sync']=scene
spec=importlib.util.spec_from_file_location('quality_cull_real',ROOT/'ai-lab/realtime_pipeline/quality_cull.py')
quality=importlib.util.module_from_spec(spec);sys.modules[spec.name]=quality;spec.loader.exec_module(quality)

def report(i):
 return quality.FrameQualityReport(photo_id=str(i),source_path=None,timestamp=i*0.1,width=100,height=100,blink_state='clear',primary_face_count=1,total_face_count=1,face_sharpness=float(10+i%7),global_sharpness=10,eye_open_score=90,expression_score=70,exposure_score=80,raw_quality_score=80,fingerprint=np.array([1.0],dtype=np.float32))

class RealGroupingTest(unittest.TestCase):
 def test_500_streamed_reports_match_single_uninterrupted_culler(self):
  baseline=quality.BurstCullerSession(max_gap_sec=2.5,max_burst_span_sec=5.5,max_burst_size=7,burst_sim_threshold=.85,drop_single_blink=True)
  bursts=[]
  for i in range(500):bursts.extend(baseline.ingest(report(i)))
  bursts.extend(baseline.flush());expected=[d for b in bursts for d in b['decisions']]
  original=quality.analyze_frame_quality;quality.analyze_frame_quality=lambda image,landmarker,photo_id,timestamp,yunet_path,**kw:report(int(photo_id))
  items=[{'photoId':str(i),'action':'cull','downloadUrl':'synthetic','timestamp':i*.1} for i in range(500)]
  fixtures.Tracked.live=fixtures.Tracked.peak=0
  try:
   with patch.dict(sys.modules,{'realtime_pipeline.quality_cull':quality}),patch.object(fixtures.worker,'_download_photo_bytes',side_effect=lambda **kw:fixtures.Tracked()):
    result=fixtures.worker.process_claimed_job({'leaseId':'synthetic','items':items,'cull':True,'retouch':False},'https://invalid','dummy',types.SimpleNamespace(yunet_path=None),lambda:None)
  finally: quality.analyze_frame_quality=original
  self.assertEqual(result['cullDecisions'],expected);self.assertLessEqual(fixtures.Tracked.peak,1)
  print('synthetic_500_worker_maxrss_native_units=',resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
 def test_500_across_real_claim_size_with_offset_bursts(self):
  import contextlib,io
  def frame(i):
   r=report(i)
   if i>=3:r.timestamp+=4
   return r
  c=quality.BurstCullerSession(max_gap_sec=2.5,max_burst_span_sec=5.5,max_burst_size=7,burst_sim_threshold=.85,drop_single_blink=True)
  full=[]
  for i in range(500):full.extend(c.ingest(frame(i)))
  full.extend(c.flush())
  expected=[(d['photo_id'],d['status'],d['burst_score']) for b in full for d in b['decisions']]
  pending=[{'photoId':str(i),'action':'cull','downloadUrl':'synthetic','timestamp':frame(i).timestamp} for i in range(500)]
  actual=[];deferred=0
  with patch.dict(sys.modules,{'realtime_pipeline.quality_cull':quality}),patch.object(quality,'analyze_frame_quality',side_effect=lambda image,landmarker,photo_id,timestamp,yunet_path,**kw:frame(int(photo_id))),patch.object(fixtures.worker,'_download_photo_bytes',side_effect=lambda **kw:fixtures.Tracked()),contextlib.redirect_stdout(io.StringIO()):
   while pending:
    page=pending[:14]
    result=fixtures.worker.process_claimed_job({'leaseId':'synthetic','items':page,'moreFrames':len(pending)>14,'cull':True,'retouch':False},'https://invalid','dummy',types.SimpleNamespace(yunet_path=None),lambda:None)
    decisions=result['cullDecisions']
    actual.extend((d['photo_id'],d['status'],d['burst_score']) for d in decisions)
    self.assertTrue(decisions)
    self.assertLessEqual(len(result['deferredPhotoIds']),6)
    deferred+=len(result['deferredPhotoIds'])
    pending=[i for i in page if i['photoId'] in result['deferredPhotoIds']]+pending[14:]
  self.assertGreater(deferred,0)
  self.assertEqual(expected,actual)
 def test_unknown_capture_quality_only_and_time_prefilter(self):
  known=[report(i) for i in range(3)]
  known[0].timestamp=1;known[1].timestamp=10;known[2].timestamp=20
  for r in known:r.fingerprint=None
  unknown=report(4);unknown.timestamp=None;unknown.fingerprint=None
  unknown.blink_state='closed'
  c=quality.BurstCullerSession();groups=[]
  for r in known+[unknown]:groups.extend(c.ingest(r))
  groups.extend(c.flush())
  self.assertEqual([x['status'] for b in groups for x in b['decisions']],
   ['SELECTED_BEST','SELECTED_BEST','SELECTED_BEST','CULLED_BLINK'])
  self.assertEqual(fixtures.worker.cull_fingerprint_flags(
   [{'timestamp':1},{'timestamp':1.2},{'timestamp':10},{'timestamp':20}],False),[True,True,False,False])
  self.assertEqual(fixtures.worker.cull_fingerprint_flags(
   [{'timestamp':1},{'timestamp':10}],True),[False,True])
  self.assertEqual(fixtures.worker.cull_fingerprint_flags(
   [{'timestamp':None},{'timestamp':None}],False),[False,False])
if __name__=='__main__':unittest.main()
