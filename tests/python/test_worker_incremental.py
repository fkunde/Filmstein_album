import contextlib, io, time, threading, types, unittest
from unittest.mock import patch
from test_worker_bounded import worker

class Incremental(unittest.TestCase):
    def test_timing_and_bounded_requests(self):
        start=time.monotonic(); calls=[]; ended=[]; sync=[]; lock=threading.Lock()
        items=[{'photoId':str(i),'action':'retouch','downloadUrl':str(i),'timestamp':i,'edge':'1600'} for i in range(12)]
        job={'leaseId':'fixture','retouch':True,'items':items}
        class Adapter:
            def process_bytes(self,raw,opts,sync_turn=None):
                i=int(raw)
                with sync_turn: sync.append(i)
                if i==0:time.sleep(2.5)
                else:time.sleep(.12)
                with lock:ended.append(i)
                return types.SimpleNamespace(params={},timing_ms={'total':5},jpeg_bytes=b'fixture',qc={'passed':True},screen_moire_meta={})
        def submit(url,key,body,**opts):
            calls.append((time.monotonic()-start,body))
            return 200,{'success':True}
        reporter=worker.PartialResultReporter(job,'https://fixture.invalid','fixture','worker')
        prefetch=[]
        with patch.object(worker,'effective_retouch_concurrency',return_value=3),patch.object(worker,'_download_photo_bytes',side_effect=lambda **k:k['download_url']),patch.object(worker,'_publish_jpegs'),patch.object(worker,'_send_metadata',side_effect=submit),contextlib.redirect_stdout(io.StringIO()):
            result=worker.process_claimed_job(job,'https://fixture.invalid','fixture',Adapter(),lambda:None,retouch_concurrency=3,reporter=reporter,prefetch=lambda:prefetch.append(len(ended)) or True)
        self.assertEqual(sync,list(range(12)))
        self.assertEqual(reporter.committed,12)
        self.assertGreaterEqual(len(calls),3); self.assertLessEqual(len(calls),4)
        self.assertTrue(all(call[1]['partial'] and len(call[1]['retouchedPhotos'])<=4 for call in calls))
        self.assertLess(calls[0][0],2.5);self.assertNotIn('0',[p['photoId'] for p in calls[0][1]['retouchedPhotos']])
        self.assertEqual(sorted(p['photoId'] for _,b in calls for p in b['retouchedPhotos']),sorted(str(i) for i in range(12)))
        self.assertEqual(len(prefetch),1);self.assertLess(prefetch[0],12)
        self.assertEqual(len(result['retouchedPhotos']),12)
        print(f'fixture partial commits={len(calls)}, first commit={calls[0][0]:.2f}s, slow image=2.5s, low-water={prefetch[0]}/12 finished')
    def test_partial_failure_stops_additional_claim_progress(self):
        job={'leaseId':'fixture','retouch':True,'items':[{'action':'retouch'}]}
        reporter=worker.PartialResultReporter(job,'https://fixture.invalid','fixture','worker')
        with patch.object(worker,'_send_metadata',return_value=(409,{})) as send:
            for i in range(11):reporter.add(str(i),None)
            reporter.flush_if_due(force=True)
        self.assertTrue(reporter.failed);self.assertEqual(send.call_count,1)
    def test_capability_is_explicit_and_pure_only(self):
        self.assertFalse(worker.supports_partial_retouch({'capabilities':{'partialRetouchComplete':1}}))
        self.assertTrue(worker.supports_partial_retouch({'capabilities':{'partialRetouchComplete':True}}))
        self.assertFalse(worker.pure_retouch_job({'retouch':True,'items':[{'action':'retouch'}]}))
        self.assertFalse(worker.pure_retouch_job({'partialRetouchComplete':False,'retouch':True,'cull':False,'items':[{'action':'retouch'}]}))
        self.assertTrue(worker.pure_retouch_job({'partialRetouchComplete':True,'retouch':True,'items':[{'action':'retouch'}]}))
        self.assertFalse(worker.pure_retouch_job({'partialRetouchComplete':True,'retouch':True,'cull':True,'items':[{'action':'retouch'}]}))
    def test_prefetch_bound(self):
        cap={'capabilities':{'retouchBatchSizeMax':12}}
        self.assertEqual(worker.prefetch_headroom(cap,12,10),0)
        self.assertEqual(worker.prefetch_headroom(cap,12,4),8)
        self.assertEqual(worker.prefetch_headroom(cap,3,4),0)
        self.assertEqual(worker.prefetch_headroom(cap,6,2),4)
        self.assertEqual(worker.prefetch_headroom({},12,2),0)
    def test_exact_retry_and_expired_lease(self):
        from datetime import datetime, timedelta, timezone
        job={'leaseId':'fixture','retouch':True,'items':[{'action':'retouch'}]}
        reporter=worker.PartialResultReporter(job,'https://fixture.invalid','fixture','worker')
        payloads=[]
        def request(url,key,body,**opts):
            import json
            payloads.append(json.dumps(body,sort_keys=True))
            if len(payloads)==1:raise OSError('synthetic dropped response')
            return 200,{'success':True,'remaining':0}
        with patch.object(worker,'_http_json',side_effect=request),patch.object(worker.time,'sleep'):
            reporter.add('id',None);reporter.flush_if_due(force=True)
        self.assertEqual(len(payloads),2);self.assertEqual(payloads[0],payloads[1]);self.assertEqual(reporter.committed,1)
        job['leaseExpiresAt']=(datetime.now(timezone.utc)-timedelta(seconds=5)).isoformat()
        expired=worker.PartialResultReporter(job,'https://fixture.invalid','fixture','worker')
        with patch.object(worker,'_http_json') as send:
            expired.add('id',None);expired.flush_if_due(force=True)
            send.assert_not_called()
        self.assertTrue(expired.failed)
    def test_memory_limit(self):
        with patch.object(worker.os,'sysconf',side_effect=[48*1024**3//16384,16384]):
            with patch.object(worker,'mac_free_bytes',return_value=3*1024**3):self.assertEqual(worker.effective_retouch_concurrency(6),2)
        with patch.object(worker.os,'sysconf',side_effect=[48*1024**3//16384,16384]):
            with patch.object(worker,'mac_free_bytes',return_value=12*1024**3):self.assertEqual(worker.effective_retouch_concurrency(6),6)
if __name__=='__main__':unittest.main()
