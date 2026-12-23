"""Small synthetic test of actual Mac worker derivative path."""
import io
import unittest
from unittest.mock import patch
from PIL import Image
from test_worker_bounded import worker
from retouch_service.display_jpeg import HD_MAX_BYTES, sanitize_jpeg, build_display_and_thumb

def sample(w, h, orientation=None):
    out = io.BytesIO()
    im = Image.new("RGB", (w, h), "#781122")
    kwargs = {}
    if orientation:
        exif = im.getexif()
        exif[274] = orientation
        kwargs['exif'] = exif
    im.save(out, format="JPEG", quality=94, **kwargs)
    return out.getvalue()

class DisplayJpegPolicyTest(unittest.TestCase):
    def make(self, jpeg):
        item={'photoId':'fixture','edge':'4000'}
        out={}
        def upload(url,data,**kwargs):out[url]=data
        with patch.object(worker,'_send_metadata',return_value=(200,{'success':True,'uploads':{b:b for b in ('original','display','thumb')}})) as send, patch.object(worker,'_upload_staged_jpeg',side_effect=upload):
            worker._publish_jpegs('https://fixture.invalid','fixture','worker','lease',item,jpeg)
        manifest=send.call_args.args[2]['files']
        for b,data in out.items():self.assertEqual(manifest[b]['bytes'],len(data))
        return out,manifest

    def test_exact_threshold_passthrough_original_and_no_trailer(self):
        src=sample(4000,500)
        src+=b'P'*(HD_MAX_BYTES-len(src))
        outputs,manifest=self.make(src)
        self.assertEqual(outputs['original'],src)
        self.assertEqual(outputs['display'],sanitize_jpeg(src))
        self.assertEqual(manifest['display']['width'],4000)
        self.assertEqual((manifest['thumb']['width'],manifest['thumb']['height']),(400,50))
        self.assertLess(manifest['display']['bytes'],HD_MAX_BYTES)
        with Image.open(io.BytesIO(src)) as a, Image.open(io.BytesIO(outputs['display'])) as b:
            self.assertEqual(a.tobytes(),b.tobytes())

    def test_over_bytes_and_edge_have_correct_dimensions_and_reencode(self):
        small=sample(4000,500)
        over=small+b'P'*(HD_MAX_BYTES+1-len(small))
        outputs,manifest=self.make(over)
        self.assertEqual(outputs['original'],over)
        self.assertNotEqual(outputs['display'],sanitize_jpeg(over))
        self.assertEqual((manifest['display']['width'],manifest['display']['height']),(4000,500))
        outputs,manifest=self.make(sample(6000,500))
        self.assertEqual((manifest['display']['width'],manifest['display']['height']),(4000,333))

    def test_alpha_metadata_not_retained_and_orientation_corrected(self):
        original=sample(1200,800,6)
        outputs,manifest=self.make(original)
        self.assertEqual((manifest['display']['width'],manifest['display']['height']),(800,1200))
        with Image.open(io.BytesIO(outputs['display'])) as image:
            self.assertIsNone(image.getexif().get(274))
        self.assertIsNone(sanitize_jpeg(original[:-2]))
        self.assertIsNone(sanitize_jpeg(original[:2]+b'\xff\xee\x00\x02'+original[2:]))

if __name__=='__main__':unittest.main()
