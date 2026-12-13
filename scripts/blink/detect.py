from pathlib import Path
import io, os, math
ROOT = Path(__file__).resolve().parent
os.environ['MPLCONFIGDIR'] = str(ROOT / '.mpl')
os.environ['XDG_CACHE_HOME'] = str(ROOT / '.cache')
from PIL import Image, ImageOps
import pillow_heif
import mediapipe as mp
import numpy as np

pillow_heif.register_heif_opener()
LIMIT = 16
vision = mp.tasks.vision

def make_model():
    return vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(Path(os.environ.get('SNAPFLARE_MODEL',ROOT/'face_landmarker.task')))),
        num_faces=LIMIT, output_face_blendshapes=True))

def classify(blink, ear, eye_width):
    if eye_width < 12:
        return 'review'
    if (min(blink) >= .55 and max(ear) < .23) or (max(ear) < .15 and min(blink) >= .4 and max(blink) >= .6):
        return 'closed'
    if max(blink) >= .45 or min(ear) < .17:
        return 'review'
    return 'clear'

def analyze(data, model):
    with Image.open(io.BytesIO(data)) as original:
        if original.width * original.height > 100_000_000:
            raise ValueError('image too large')
        original.draft('RGB', (1800, 1800))
        img = ImageOps.exif_transpose(original).convert('RGB')
    img.thumbnail((2048,2048))
    w,h = img.size
    faces = []
    def scan(rect):
        x,y,x2,y2 = rect
        part = img.crop(rect)
        frame = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(part))
        result = model.detect(frame)
        for points, cats in zip(result.face_landmarks, result.face_blendshapes):
            p = [(x+pt.x*part.width, y+pt.y*part.height) for pt in points]
            xs,ys = zip(*p)
            l,t,r,b = max(0,min(xs)),max(0,min(ys)),min(w,max(xs)),min(h,max(ys))
            if r<=l or b<=t: continue
            if (x and l<x+4) or (y and t<y+4) or (x2<w and r>x2-4) or (y2<h and b>y2-4):
                continue
            def dist(i,j): return math.dist(p[i],p[j])
            def eye(a,b,c,d,e,f):
                width = dist(a,d)
                return (dist(b,f)+dist(c,e))/(2*max(width,1)),width
            eyes = [eye(362,385,387,263,373,380),eye(33,160,158,133,153,144)]
            scores = {c.category_name:c.score for c in cats}
            blink = [scores['eyeBlinkLeft'],scores['eyeBlinkRight']]
            ear = [v for v,_ in eyes]
            state = classify(blink,ear,min(s for _,s in eyes))
            box = [l/w,t/h,(r-l)/w,(b-t)/h]
            for f in faces:
                a,c,d,e = f['box']
                if abs(a+d/2-(l+r)/(2*w)) < .42*max(d,box[2]) and abs(c+e/2-(t+b)/(2*h)) < .42*max(e,box[3]):
                    break
            else:
                faces.append(dict(box=box,blink=[round(v,3) for v in blink],state=state))
    scan((0,0,w,h))
    if max(w,h)>=800 and (not faces or max(f['box'][2]*f['box'][3] for f in faces)<.095):
        for x in (0,int(.39*w)):
            for y in (0,int(.39*h)):
                scan((x,y,min(w,x+math.ceil(.61*w)),min(h,y+math.ceil(.61*h))))
    faces.sort(key=lambda f:f['box'][0])
    state = 'none' if not faces else 'clear'
    if len(faces)>=LIMIT or any(f['state']=='review' for f in faces): state='review'
    if any(f['state']=='closed' for f in faces): state='closed'
    return dict(state=state,faces=faces)
