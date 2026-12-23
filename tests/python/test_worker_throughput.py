"""Pure local synthetic throughput tests; no HTTP, credentials or actual photos."""
from __future__ import annotations
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
import contextlib
import io
import json
import signal
import sys
import tempfile
import threading
import time
import types
import unittest

from test_worker_bounded import worker

class ThroughputTests(unittest.TestCase):
    def test_capability_negotiation_and_settings(self):
        self.assertEqual(worker.negotiated_retouch_batch({},12),3)
        self.assertEqual(worker.negotiated_retouch_batch({'capabilities':{'retouchBatchSizeMax':12}},9),9)
        self.assertEqual(worker.negotiated_retouch_batch({'capabilities':{'retouchBatchSizeMax':5}},9),5)
        for bogus in [True,0,13,'12']:
            self.assertEqual(worker.negotiated_retouch_batch({'capabilities':{'retouchBatchSizeMax':bogus}},9),3)
        with tempfile.TemporaryDirectory() as d:
            config=Path(d)/'settings.json'
            defaults=(3,1)
            self.assertEqual(worker.read_throughput_settings(config,defaults),defaults)
            config.write_text('{"retouchBatchSize":8,"retouchConcurrency":4}')
            self.assertEqual(worker.read_throughput_settings(config,defaults),(8,4))
            config.write_text('{"retouchBatchSize":8,"retouchConcurrency":true}')
            self.assertEqual(worker.read_throughput_settings(config,defaults),defaults)
            config.write_text('{"retouchBatchSize":99,"retouchConcurrency":5}')
            self.assertEqual(worker.read_throughput_settings(config,defaults),defaults)

    def test_parallel_retouch_order_and_exact_results_on_failures(self):
        active=peak=0; syncs=[]; lock=threading.Lock(); published=[]
        items=[{'photoId':str(i),'action':'retouch','downloadUrl':str(i),'timestamp':i,'edge':'1600'} for i in range(12)]
        def download(**kwargs):
            i=int(kwargs['download_url'])
            if i==0: raise ValueError('early failure before scene-sync')
            return bytes([i])
        class Adapter:
            def process_bytes(self,raw,opts,sync_turn=None):
                nonlocal active,peak
                i=raw[0]
                with lock: active+=1;peak=max(peak,active)
                try:
                    if i%3==1:time.sleep(.03)  # deliberately scramble analysis order
                    if sync_turn is None: syncs.append(i)
                    else:
                        with sync_turn:syncs.append(i)
                    time.sleep(.025)
                    return types.SimpleNamespace(params={},timing_ms={'total':5},jpeg_bytes=b'fixture',qc={'passed':True},screen_moire_meta={})
                finally:
                    with lock:active-=1
        def publish(_server,_key,_worker,_lease,item,_jpeg,**kwargs):
            pid=item['photoId']
            if pid=='6':raise RuntimeError('publish failure')
            with lock:published.append(pid)
        job={'leaseId':'fixture','retouch':True,'items':items}
        with patch.object(worker,'effective_retouch_concurrency',return_value=3),patch.object(worker,'_download_photo_bytes',side_effect=download),patch.object(worker,'_publish_jpegs',side_effect=publish),contextlib.redirect_stdout(io.StringIO()):
            result=worker.process_claimed_job(job,'https://fixture.invalid','fixture',Adapter(),lambda:None,retouch_concurrency=3)
        self.assertEqual(syncs,list(range(1,12)))
        self.assertGreaterEqual(peak,2);self.assertLessEqual(peak,3)
        self.assertEqual(result['failedPhotoIds'],['0','6'])
        self.assertEqual([x['photoId'] for x in result['retouchedPhotos']],[str(i) for i in range(1,12) if i!=6])
        self.assertEqual(set(published),set(x['photoId'] for x in result['retouchedPhotos']))
        self.assertEqual(result['cullDecisions'],[]);self.assertEqual(result['deferredPhotoIds'],[])

    def test_mixed_job_never_uses_parallel_retouch(self):
        order=[]
        items=[{'photoId':str(i),'action':'retouch','downloadUrl':str(i),'edge':'1600'} for i in range(3)]
        class Adapter:
            def process_bytes(self,raw,opts,sync_turn=None):
                assert sync_turn is None
                order.append(raw)
                return types.SimpleNamespace(params={},timing_ms={'total':5},jpeg_bytes=b'fixture',qc={'passed':True},screen_moire_meta={})
        job={'leaseId':'fixture','retouch':True,'cull':True,'items':items}
        with patch.object(worker,'effective_retouch_concurrency',return_value=4),patch.object(worker,'_download_photo_bytes',side_effect=lambda **k:k['download_url']),patch.object(worker,'_publish_jpegs'),contextlib.redirect_stdout(io.StringIO()):
            result=worker.process_claimed_job(job,'https://fixture.invalid','fixture',Adapter(),lambda:None,retouch_concurrency=4)
        self.assertEqual(order,['0','1','2'])
        self.assertEqual(len(result['retouchedPhotos']),3)

    def test_rejection_downgrade_is_sticky(self):
        claims=[]
        def claim(_url,_key,body,**opts):
            claims.append(dict(body))
            if len(claims)==1:return 200,{'success':True,'capabilities':{'retouchBatchSizeMax':12},'job':None}
            if len(claims)==2:return 400,{}
            return 200,{'success':True,'capabilities':{'retouchBatchSizeMax':12},'job':{'leaseId':'last'}}
        def process(*a,**kw):
            signal.raise_signal(signal.SIGTERM)
            return {}
        with patch.object(worker,'_resolve_credentials',return_value=('https://fixture.invalid','fixture-key')),patch.object(worker,'RetouchEngineAdapter',return_value=object()),patch.object(worker,'_http_json',side_effect=claim),patch.object(worker,'process_claimed_job',side_effect=process),patch.object(worker,'completion_metadata',return_value={}),patch.object(worker,'_send_metadata',return_value=(200,{'success':True})),patch.object(worker.time,'sleep'),patch.object(sys,'argv',['worker','--retouch-batch-size','12']),contextlib.redirect_stdout(io.StringIO()):
            worker.main()
        self.assertEqual(len(claims),3)
        self.assertNotIn('retouchBatchSize',claims[0])
        self.assertEqual(claims[1]['retouchBatchSize'],12)
        self.assertNotIn('retouchBatchSize',claims[2])

    def test_expired_lease_does_not_download_or_publish(self):
        items=[{'photoId':str(i),'action':'retouch','downloadUrl':str(i),'edge':'1600'} for i in range(3)]
        job={'leaseId':'fixture','retouch':True,'items':items,
             'leaseExpiresAt':(datetime.now(timezone.utc)-timedelta(seconds=5)).isoformat()}
        with patch.object(worker,'_download_photo_bytes',side_effect=AssertionError('expired download')) as down, patch.object(worker,'_publish_jpegs',side_effect=AssertionError('expired publish')) as pub,contextlib.redirect_stdout(io.StringIO()):
            result=worker.process_claimed_job(job,'https://fixture.invalid','fixture',object(),lambda:None)
        down.assert_not_called();pub.assert_not_called()
        self.assertEqual(result['failedPhotoIds'],['0','1','2'])
        self.assertEqual(result['retouchedPhotos'],[])

    def test_live_settings_next_claim_and_legacy_handshake(self):
        import tempfile
        stub=types.SimpleNamespace(getNumThreads=lambda:8,setNumThreads=lambda n:None)
        previous=signal.getsignal(signal.SIGTERM)
        seen=[];actual=[]
        with tempfile.TemporaryDirectory() as d:
            config=Path(d)/'throughput.json'
            config.write_text('{"retouchBatchSize":6,"retouchConcurrency":1}')
            def claim(url,key,body,**opts):
                seen.append(dict(body))
                return 200,{'success':True,'capabilities':{'retouchBatchSizeMax':12},
                            'job':{'leaseId':str(len(seen))}}
            def process(*a,**kw):
                actual.append(kw['retouch_concurrency'])
                if len(actual)==1:
                    # An operator change during the active job applies to the next.
                    config.write_text('{"retouchBatchSize":10,"retouchConcurrency":4}')
                else:
                    signal.raise_signal(signal.SIGTERM)
                return {}
            with patch.dict(sys.modules,{'cv2':stub}),patch.object(worker,'effective_retouch_concurrency',side_effect=lambda n:n),patch.object(worker,'_resolve_credentials',return_value=('https://fixture.invalid','fixture-key')),patch.object(worker,'RetouchEngineAdapter',return_value=object()),patch.object(worker,'_http_json',side_effect=claim),patch.object(worker,'process_claimed_job',side_effect=process),patch.object(worker,'completion_metadata',return_value={}),patch.object(worker,'_send_metadata',return_value=(200,{'success':True})) as complete,patch.object(worker.time,'sleep'),patch.object(sys,'argv',['worker','--throughput-settings',str(config)]),contextlib.redirect_stdout(io.StringIO()):
                worker.main()
            self.assertEqual(len(seen),2)
            self.assertNotIn('retouchBatchSize',seen[0])
            self.assertEqual(seen[1]['retouchBatchSize'],10)
            self.assertEqual(actual,[1,4]);self.assertEqual(complete.call_count,2)
            self.assertEqual(signal.getsignal(signal.SIGTERM),previous)

if __name__=='__main__':unittest.main()
