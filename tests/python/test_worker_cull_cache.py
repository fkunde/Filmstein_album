"""Model/content-bound compact cache: exact culler inputs, no pixel or face data."""
import contextlib
import hashlib
import io
import types
import unittest
from unittest.mock import patch
import numpy as np
from test_worker_bounded import worker
from test_worker_real_culler import quality,report
from retouch_service.cull_analysis_cache import CullAnalysisCache,CacheIdentity,policy_token


def sha(n):return hashlib.sha256(str(n).encode()).hexdigest()
POLICY=policy_token({'config':{'mode':'fixture'}})


class CullAnalysisCacheTest(unittest.TestCase):
    def test_exact_fingerprint_and_current_photo_time_not_cached(self):
        cache=CullAnalysisCache(CacheIdentity('v1'))
        a=report(1);a.fingerprint=np.arange(760,dtype=np.float32)*.001
        a.faces=[{'box':[1,2,3,4],'blink':[.1,.2]}];a.blink_face_box=[1,2,3,4]
        self.assertTrue(cache.put(sha(1),POLICY,True,a))
        with patch.dict('sys.modules',{'realtime_pipeline.quality_cull':quality}):
            b=cache.get(sha(1),POLICY,True,'other',99.2)
            self.assertEqual((b.photo_id,b.timestamp),('other',99.2))
            self.assertEqual(b.fingerprint.tobytes(),a.fingerprint.tobytes())
            self.assertEqual(b.face_sharpness,a.face_sharpness)
            self.assertEqual(b.faces,[]);self.assertIsNone(b.blink_face_box)
            self.assertIsNone(cache.get(sha(1),POLICY,False,'other',99.2).fingerprint)
        facts=next(iter(cache.entries.values())).facts
        self.assertFalse(any(k in facts.__dict__ for k in ('photo_id','timestamp','faces','blink_face_box','source_path')))
        self.assertLessEqual(cache.charged_bytes,4096)
        self.assertIsNone(cache.get(sha(2),POLICY,True,'new',0))
        self.assertIsNone(cache.get(sha(1),policy_token({'config':{'mode':'changed'}}),True,'new',0))
        self.assertIsNone(CullAnalysisCache(CacheIdentity('v2')).get(sha(1),POLICY,True,'new',0))

    def test_no_fingerprint_cannot_satisfy_possible_burst_and_no_unknown_sha(self):
        cache=CullAnalysisCache(CacheIdentity('v1'))
        a=report(1);a.fingerprint=None
        self.assertTrue(cache.put(sha(1),POLICY,False,a))
        self.assertFalse(cache.put(sha(1),POLICY,True,a))
        self.assertFalse(cache.put(None,POLICY,False,a))
        self.assertIsNone(cache.get(sha(1),POLICY,True,'new',0))
        with patch.dict('sys.modules',{'realtime_pipeline.quality_cull':quality}):
            self.assertIsNotNone(cache.get(sha(1),POLICY,False,'new',0))
        a.eye_open_score=float('nan')
        self.assertFalse(cache.put(sha(2),POLICY,False,a))

    def test_expiry_lru_byte_budget(self):
        now=[0.0]
        cache=CullAnalysisCache(CacheIdentity('v1'),max_entries=2,max_bytes=2048,ttl=2,clock=lambda:now[0])
        a=report(1)
        self.assertTrue(cache.put(sha(1),POLICY,True,a))
        self.assertTrue(cache.put(sha(2),POLICY,True,a))
        self.assertLessEqual(cache.charged_bytes,2048);self.assertEqual(len(cache.entries),1)
        with patch.dict('sys.modules',{'realtime_pipeline.quality_cull':quality}):
            self.assertIsNone(cache.get(sha(1),POLICY,True,'x',0))
            self.assertIsNotNone(cache.get(sha(2),POLICY,True,'x',0))
            now[0]=3;self.assertIsNone(cache.get(sha(2),POLICY,True,'x',0))
        self.assertEqual(cache.charged_bytes,0)

    def test_exact_compact_server_decisions_and_zero_repeat_get(self):
        cache=CullAnalysisCache(CacheIdentity('v1'))
        calls=[];analyses=[]
        items=[{'photoId':str(i),'action':'cull','downloadUrl':str(i),'timestamp':i*.1,
                'sourceSha256':sha(i)} for i in range(7)]
        job={'leaseId':'fixture','config':{'mode':'fixture'},'items':items,'cull':True,'retouch':False}
        def download(**kw):
            calls.append(kw['download_url']);return kw['download_url'].encode()
        def infer(image,landmarker,photo_id,timestamp,yunet_path,**kw):
            analyses.append(photo_id);a=report(int(photo_id));a.timestamp=timestamp
            a.faces=[{'box':[1,2,3,4]}]
            return a
        with patch.dict('sys.modules',{'realtime_pipeline.quality_cull':quality}), \
             patch.object(quality,'analyze_frame_quality',side_effect=infer), \
             patch.object(worker,'decode_bytes_to_srgb',side_effect=lambda raw,max_edge:(None,None)), \
             patch.object(worker,'_download_photo_bytes',side_effect=download),contextlib.redirect_stdout(io.StringIO()):
            first=worker.process_claimed_job(job,'https://fixture.invalid','fixture',
                       types.SimpleNamespace(yunet_path=None),lambda:object(),analysis_cache=cache)
            second=worker.process_claimed_job(job,'https://fixture.invalid','fixture',
                       types.SimpleNamespace(yunet_path=None),lambda:self.fail('cache hit needs no model'),analysis_cache=cache)
        self.assertEqual(calls,[str(i) for i in range(7)])
        self.assertEqual(analyses,calls)
        self.assertEqual(worker.completion_metadata(first,'worker'),worker.completion_metadata(second,'worker'))
        self.assertEqual(first['failedPhotoIds'],[])

    def test_bad_source_checksum_not_cached(self):
        cache=CullAnalysisCache(CacheIdentity('v1'))
        item={'photoId':'1','action':'cull','downloadUrl':'x','timestamp':1,'sourceSha256':sha(1)}
        job={'leaseId':'fixture','items':[item],'cull':True,'retouch':False}
        with patch.dict('sys.modules',{'realtime_pipeline.quality_cull':quality}), \
             patch.object(worker,'_download_photo_bytes',return_value=b'wrong'), \
             contextlib.redirect_stdout(io.StringIO()):
            result=worker.process_claimed_job(job,'https://fixture.invalid','fixture',
                       types.SimpleNamespace(yunet_path=None),lambda:self.fail('bad input'),analysis_cache=cache)
        self.assertEqual(result['failedPhotoIds'],['1']);self.assertEqual(len(cache.entries),0)


if __name__=='__main__':unittest.main()
