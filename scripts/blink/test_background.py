import hashlib
import io
from unittest import TestCase
from unittest.mock import patch
from background import check


class BackgroundTests(TestCase):
    @patch('background.http.open')
    def test_refuses_foreign_hosts(self, fetch):
        for url in ['http://photo.filmstein.com/test', 'https://photo.filmstein.com.fake.org/test',
                    'https://bad@photo.filmstein.com/test']:
            with self.assertRaises(ValueError):
                check({'url': url}, None)
        fetch.assert_not_called()

    @patch('background.analyze')
    @patch('background.http.open')
    def test_verifies_bytes_and_returns_only_review_boxes(self, fetch, analyze):
        job = dict(url='https://photo.filmstein.com/demo', sha=hashlib.sha256(b'photo').hexdigest())
        fetch.return_value = io.BytesIO(b'wrong')
        with self.assertRaises(ValueError):
            check(job, None)
        analyze.assert_not_called()
        fetch.return_value = io.BytesIO(b'photo')
        box = [.15, .12, .2, .3]
        analyze.return_value = dict(state='closed', faces=[dict(state='closed', box=box, blink=[.8,.7])])
        self.assertEqual(check(job, None), dict(state='closed', boxes=[box]))
