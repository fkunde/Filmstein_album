import hashlib
from pathlib import Path
import tempfile
from unittest import TestCase
from unittest.mock import patch
from worker import LocalPhotos, process_batch, ThreadPoolExecutor, WINDOW

class TestWorker(TestCase):
    def test_selects_verified_bytes_and_ignores_outside_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/'photos'
            root.mkdir()
            outside=Path(tmp)/'example.jpg'
            outside.write_bytes(b'outside')
            (root/'link.jpg').symlink_to(outside)
            (root/'inside.jpg').write_bytes(b'inside')
            local=LocalPhotos(root)
            local.refresh()
            digest=hashlib.sha256(b'outside').hexdigest()
            for name in ('../example.jpg','link.jpg','inside.jpg'):
                self.assertIsNone(local.find(dict(name=name,sha=digest)))
            self.assertEqual(local.find(dict(name='inside.jpg',sha=hashlib.sha256(b'inside').hexdigest())),b'inside')

    @patch('worker.analyze',return_value={'state':'clear','faces':[]})
    def test_batch(self,analyze):
        class Fake:
            sent=[]
            def call(self,action,**kw):
                if action=='claim':
                    return {'jobs':[dict(file=i,lease=i,url=i) for i in range(kw['limit'])]}
                self.sent.append(kw['items'])
                return {'accepted':len(kw['items'])}
            def download(self,url):
                if url==1: raise ValueError('bad input')
                return b'test'
        server=Fake()
        with ThreadPoolExecutor(max_workers=WINDOW) as pool:
            self.assertEqual(process_batch(server,None,LocalPhotos(),pool),20)
        self.assertEqual(len(server.sent),1)
        self.assertEqual(sum(r['state']=='failed' for r in server.sent[0]),1)
        self.assertTrue(all(set(r)=={'file','lease','state','boxes','source'} for r in server.sent[0]))

    def test_idle_delay(self):
        from worker import idle_delay
        self.assertEqual([idle_delay(i) for i in [1,3,6,9,12,100000]], [3,6,12,24,30,30])

    def test_worker_identifies_itself_without_default_credentials(self):
        from worker import Server
        api=Server('https://snapflare.filmstein.com','sfblink_'+'0'*64)
        headers=dict(api.http.addheaders)
        self.assertTrue(headers['User-Agent'].startswith('Snapflare-Blink/'))
        self.assertNotIn('Authorization',headers)
