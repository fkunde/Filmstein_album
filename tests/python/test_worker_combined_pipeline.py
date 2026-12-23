"""Bounded mixed leases preserve whole-burst decisions and ordered SceneSync."""
import contextlib
import io
import threading
import time
import types
import unittest
from collections import Counter
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from test_worker_bounded import worker
from test_worker_real_culler import quality, report


def item(i, action='cull'):
    return {'photoId': str(i), 'action': action, 'downloadUrl': str(i),
            'timestamp': (i // 3) * 10 + (i % 3) * .1, 'edge': '4000'}


def frame(i):
    result = report(i)
    result.timestamp = item(i)['timestamp']
    return result


def baseline(ids, more=True):
    c = quality.BurstCullerSession()
    bursts = []
    for i in ids:
        bursts.extend(c.ingest(frame(i)))
    tail = c.flush()
    deferred = []
    if more and tail and len(tail[-1]['decisions']) < 7 and bursts:
        deferred = [str(d['photo_id']) for d in tail.pop()['decisions']]
    bursts.extend(tail)
    return [d for b in bursts for d in b['decisions']], deferred


class FakeModel:
    def __init__(self):
        self.thread = None
        self.closed = False
    def close(self):
        self.closed = True


class CombinedPipelineTests(unittest.TestCase):
    def run_pipeline(self, slots, fail_down=None, fail_pub=None, budget=None):
        events, synced, models = [], [], []
        calls = Counter()
        running = {'cull': 0, 'edit': 0, 'peak': 0, 'cull_peak': 0, 'edit_peak': 0}
        lock = threading.Lock()
        def mark(kind, begin):
            with lock:
                running[kind] += 1 if begin else -1
                running[kind+'_peak'] = max(running[kind+'_peak'], running[kind])
                running['peak'] = max(running['peak'], running['cull']+running['edit'])
        def event(*v):
            with lock:
                events.append(v)
        def new_model():
            model = FakeModel()
            models.append(model)
            return model
        fallback = FakeModel()
        def download(**kwargs):
            i = int(kwargs['download_url'])
            with lock:
                calls[i] += 1
            if i == fail_down:
                raise ValueError('injected')
            return str(i).encode('ascii') + b':fixture'
        def analyze(image, landmarker, photo_id, **kwargs):
            i = int(photo_id)
            own = threading.get_ident()
            if slots >= 3:
                if landmarker.thread is None: landmarker.thread = own
                self.assertEqual(landmarker.thread, own)
            mark('cull', True)
            try:
                # Earlier frame deliberately arrives later; ordering must not
                # change grouping, and first winners should start before tail.
                time.sleep(.045 if i in (0, 9) else .002)
                event('analysis', i)
                return frame(i)
            finally: mark('cull', False)
        class Adapter:
            yunet_path = None
            def process_bytes(self, raw, opts, sync_turn=None):
                i = int(raw.split(b':')[0])
                mark('edit', True)
                try:
                    event('edit_start', i)
                    time.sleep(.012 if i % 2 == 0 else .004)
                    if sync_turn is None:
                        synced.append(i)
                    else:
                        with sync_turn: synced.append(i)
                    time.sleep(.008)
                    return types.SimpleNamespace(params={}, timing_ms={'total':5},
                        jpeg_bytes=b'fixture', qc={'passed':True}, screen_moire_meta={})
                finally: mark('edit', False)
        def publish(_server, _key, _worker, _lease, it, _jpeg, **kwargs):
            if int(it['photoId']) == fail_pub:
                raise RuntimeError('injected')
            event('publish', int(it['photoId']))
        job = {'leaseId': 'mixed', 'items': [item(i) for i in range(12)]+[item(99,'retouch')],
               'cull': True, 'retouch': True, 'moreFrames': True}
        with patch.dict('sys.modules', {'realtime_pipeline.quality_cull':quality}), \
             patch.object(quality,'analyze_frame_quality',side_effect=analyze), \
             patch.object(worker,'effective_retouch_concurrency',return_value=slots), \
             patch.object(worker,'_download_photo_bytes',side_effect=download), \
             patch.object(worker,'_publish_jpegs',side_effect=publish), \
             patch.object(worker,'decode_bytes_to_srgb',side_effect=lambda raw,max_edge:(raw,None)), \
             patch.object(worker,'COMBINED_SPOOL_MAX_BYTES',budget or worker.COMBINED_SPOOL_MAX_BYTES), \
             patch.object(worker.shutil,'disk_usage',return_value=types.SimpleNamespace(free=2**40)), \
             contextlib.redirect_stdout(io.StringIO()):
            result = worker.process_claimed_job(job,'https://fixture.invalid','fixture',Adapter(),
                lambda:fallback, retouch_concurrency=slots, landmarker_factory=new_model)
        return result, events, synced, models, calls, running

    def test_exact_burst_tail_and_scene_order(self):
        expected, deferred = baseline(range(12))
        winners = [int(x['photo_id']) for x in expected if x['status'].startswith('SELECTED_')]
        self.assertTrue(winners)
        result, events, synced, models, calls, running = self.run_pipeline(4)
        self.assertEqual(result['cullDecisions'], expected)
        self.assertEqual(result['deferredPhotoIds'], deferred)
        self.assertEqual(result['failedPhotoIds'], [])
        self.assertEqual(synced, winners + [99])
        self.assertEqual([int(x['photoId']) for x in result['retouchedPhotos']], winners+[99])
        self.assertEqual(calls, Counter({i:1 for i in list(range(12))+[99]}))
        self.assertEqual(len(models), 2)
        self.assertTrue(all(m.closed for m in models))
        self.assertEqual(running['cull_peak'], 2)
        self.assertLessEqual(running['edit_peak'], 2)
        self.assertLessEqual(running['peak'], 4)
        self.assertLess(events.index(('analysis',1)), events.index(('analysis',0)))
        self.assertLess(events.index(('edit_start',winners[0])), events.index(('analysis',11)))
        self.assertFalse(any(k=='publish' and str(i) in deferred for k,i in events))

    def test_failed_first_and_winner_publish_do_not_break_later_bursts(self):
        expected, deferred = baseline(range(1,12))
        winners = [int(x['photo_id']) for x in expected if x['status'].startswith('SELECTED_')]
        result, events, synced, models, calls, running = self.run_pipeline(3,fail_down=0,fail_pub=winners[0])
        self.assertEqual(result['cullDecisions'],expected)
        self.assertEqual(result['deferredPhotoIds'],deferred)
        self.assertEqual(result['failedPhotoIds'],sorted(['0',str(winners[0])]))
        self.assertEqual(synced,winners+[99])
        self.assertEqual([int(x['photoId']) for x in result['retouchedPhotos']],winners[1:]+[99])
        self.assertLessEqual(running['peak'],3)

    def test_pressure_floor_has_no_simultaneous_cpu_stages(self):
        result, events, synced, models, calls, running = self.run_pipeline(1)
        self.assertEqual(result['failedPhotoIds'],[])
        self.assertEqual(running['peak'],1)
        self.assertEqual(models,[])

    def test_bounded_spool_fallback_reloads_only_winners(self):
        result, events, synced, models, calls, _ = self.run_pipeline(2,budget=2)
        self.assertEqual(result['failedPhotoIds'],[])
        winners=[i for i in synced if i!=99]
        self.assertTrue(winners)
        self.assertEqual(calls,Counter({i:2 if i in winners else 1 for i in list(range(12))+[99]}))

    def test_spool_accounting_and_cleanup(self):
        with patch.object(worker,'COMBINED_SPOOL_MAX_BYTES',10), \
             patch.object(worker.shutil,'disk_usage',return_value=types.SimpleNamespace(free=2**40)):
            with worker.CombinedSourceSpool() as spool:
                self.assertTrue(spool.put('a',b'123456'))
                self.assertFalse(spool.put('b',b'123456'))
                self.assertEqual(spool.used,6)
                f,_=spool.files['a']
                self.assertEqual(spool.take('a'),b'123456')
                self.assertTrue(f.closed)
                self.assertEqual(spool.used,0)
                self.assertTrue(spool.put('b',b'123456'))
                f,_=spool.files['b']
                self.assertTrue(spool.put('c',b'123'))
                spool.discard('b')
                self.assertTrue(f.closed)
                f,_=spool.files['c']
            self.assertTrue(f.closed)
            self.assertEqual(spool.used,0)

    def test_expired_combined_does_not_make_new_io(self):
        job={'leaseId':'expired','cull':True,'retouch':True,'items':[item(i) for i in range(3)],
             'leaseExpiresAt':(datetime.now(timezone.utc)-timedelta(seconds=5)).isoformat()}
        with patch.object(worker,'_download_photo_bytes') as download, \
             patch.object(worker,'_publish_jpegs') as publish, \
             patch.object(worker,'effective_retouch_concurrency',return_value=4), \
             contextlib.redirect_stdout(io.StringIO()):
            result=worker.process_claimed_job(job,'https://fixture.invalid','fixture',types.SimpleNamespace(yunet_path=None),
              lambda:self.fail('model should not be loaded'),landmarker_factory=lambda:self.fail('new model should not be loaded'))
        download.assert_not_called();publish.assert_not_called()
        self.assertEqual(result['failedPhotoIds'],['0','1','2'])
        self.assertEqual(result['cullDecisions'],[])
        self.assertEqual(result['retouchedPhotos'],[])


if __name__=='__main__':unittest.main()
