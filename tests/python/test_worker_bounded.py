"""Synthetic isolated worker tests: no model, production data or network."""
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import patch

ROOT=pathlib.Path(__file__).resolve().parents[2]
PKG=ROOT/'ai-lab'/'retouch_service'
package=types.ModuleType('retouch_service');package.__path__=[str(PKG)]
sys.modules['retouch_service']=package
version=types.ModuleType('retouch_v3.version');version.ENGINE_VERSION='test'
sys.modules['retouch_v3']=types.ModuleType('retouch_v3');sys.modules['retouch_v3.version']=version
pipeline=types.ModuleType('retouch_service.pipeline')
pipeline.RetouchEngineAdapter=object
pipeline.RetouchRequestOptions=lambda **kwargs: kwargs
pipeline.decode_bytes_to_srgb=lambda raw,max_edge:(object(),None)
sys.modules['retouch_service.pipeline']=pipeline
spec=importlib.util.spec_from_file_location('retouch_service.worker',PKG/'worker.py')
worker=importlib.util.module_from_spec(spec);sys.modules[spec.name]=worker;spec.loader.exec_module(worker)
quality=types.ModuleType('realtime_pipeline.quality_cull')
class FakeCuller:
 def __init__(self,**kwargs): self.active=[];self.next=0
 def ingest(self,rep):
  self.active.append(rep)
  return self.flush() if len(self.active)==7 else []
 def flush(self):
  if not self.active:return []
  n=self.next;self.next+=1
  decisions=[{'photo_id':x,'burst_id':n,'status':'SELECTED_BEST' if i==0 else 'CULLED_DUPLICATE'} for i,x in enumerate(self.active)]
  self.active=[];return [{'decisions':decisions}]
quality.BurstCullerSession=FakeCuller
quality.analyze_frame_quality=lambda image,landmarker,photo_id,timestamp,yunet_path,**kw:photo_id
sys.modules['realtime_pipeline']=types.ModuleType('realtime_pipeline');sys.modules['realtime_pipeline.quality_cull']=quality

class Tracked:
 live=0;peak=0
 def __init__(self): Tracked.live+=1;Tracked.peak=max(Tracked.peak,Tracked.live)
 def __del__(self): Tracked.live-=1

class WorkerBoundedTest(unittest.TestCase):
 def test_500_frames_one_original_and_continuous_groups(self):
  Tracked.live=Tracked.peak=0
  items=[{'photoId':str(i),'action':'cull','downloadUrl':'signed','timestamp':i/10} for i in range(500)]
  def download(**kwargs):return Tracked()
  with patch.object(worker,'_download_photo_bytes',side_effect=download):
   result=worker.process_claimed_job({'leaseId':'synthetic','items':items,'cull':True,'retouch':False},'https://invalid','dummy',types.SimpleNamespace(yunet_path=None),lambda:None)
  decisions=result['cullDecisions'];self.assertEqual(len(decisions),500)
  self.assertEqual([d['photo_id'] for d in decisions if d['status']=='SELECTED_BEST'],[str(i) for i in range(0,500,7)])
  self.assertLessEqual(Tracked.peak,1);self.assertEqual(result['failedPhotoIds'],[])
 def test_sigterm_finishes_already_claimed_batch_without_new_claim(self):
  import contextlib,io,signal
  previous=signal.getsignal(signal.SIGTERM)
  calls=[]
  def claim(*args,**kwargs):
   calls.append('claim')
   return 200,{'success':True,'job':{'leaseId':'synthetic'}}
  def process(*args,**kwargs):
   calls.append('process')
   signal.raise_signal(signal.SIGTERM)
   return {'result':True}
  def complete(*args,**kwargs):
   calls.append('complete')
   return 200,{'success':True}
  with patch.object(worker,'_resolve_credentials',return_value=('https://fixture.invalid','fixture-key')),patch.object(worker,'RetouchEngineAdapter',return_value=object()),patch.object(worker,'_http_json',side_effect=claim),patch.object(worker,'process_claimed_job',side_effect=process),patch.object(worker,'completion_metadata',return_value={}),patch.object(worker,'_send_metadata',side_effect=complete),patch.object(sys,'argv',['worker']),contextlib.redirect_stdout(io.StringIO()):
   worker.main()
  self.assertEqual(calls,['claim','process','complete'])
  self.assertEqual(signal.getsignal(signal.SIGTERM),previous)
 def test_failed_image_is_reported_without_retry(self):
  calls=[]
  def download(**kwargs):
   calls.append(kwargs['download_url'])
   if kwargs['download_url']=='fail':raise ValueError('injected')
   return Tracked()
  items=[{'photoId':str(i),'action':'cull','downloadUrl':'fail' if i==3 else 'ok','timestamp':i} for i in range(10)]
  with patch.object(worker,'_download_photo_bytes',side_effect=download):
   result=worker.process_claimed_job({'leaseId':'synthetic','items':items,'cull':True},'https://invalid','dummy',types.SimpleNamespace(yunet_path=None),lambda:None)
  self.assertEqual(result['failedPhotoIds'],['3']);self.assertEqual(len(calls),10);self.assertEqual(len(result['cullDecisions']),9)
 def test_web_proxy_rejected_before_network_and_redirects_refused(self):
  with patch.object(worker,'_image_opener',side_effect=AssertionError('network attempted')):
   with self.assertRaises(ValueError):worker._download_photo_bytes('https://web.example','/api/retouch-worker/file',True,'dummy')
   with self.assertRaises(ValueError):worker._upload_staged_jpeg('https://web.example/upload',b'jpeg')
  with self.assertRaises(RuntimeError):worker._NoImageRedirect().redirect_request(None,None,302,'',{},'https://web.example/')
 def test_r2_url_policy_rejects_proxy_and_unsigned(self):
  f=worker.require_signed_r2_url
  url='https://account.r2.cloudflarestorage.com/b/k?X-Amz-Algorithm=A&X-Amz-Credential=B&X-Amz-Signature=C'
  self.assertEqual(f(url),url)
  for bad in ['/api/retouch-worker/file','https://server.example/file','http://account.r2.cloudflarestorage.com/b/k','https://account.r2.cloudflarestorage.com/b/k','https://account.r2.cloudflarestorage.com.evil.example/b/k?X-Amz-Algorithm=A&X-Amz-Credential=B&X-Amz-Signature=C']:
   with self.assertRaises(ValueError):f(bad)
if __name__=='__main__':unittest.main()
