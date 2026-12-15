"""Offline diagnostic on experiment02 images + cached BiRefNet probabilities.
Run from private/ with bench/bin/python ../all_people.py. No manual boxes used.
"""
from pathlib import Path
import sys
from visible_faces import visible_faces
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch
import torchvision as tv
from transformers import Sam2Model, Sam2Processor

torch.set_num_threads(5)
torch.set_grad_enabled(False)
face_only = '--visible-faces' in sys.argv
src, dst = Path('experiment02'),Path('experiment04' if face_only else 'experiment03')
dst.mkdir(exist_ok=True)
detector = tv.models.detection.maskrcnn_resnet50_fpn_v2(weights='DEFAULT', progress=False).eval()
sam = None

def refine(image, boxes):
    global sam,processor
    if sam is None:
        key='facebook/sam2.1-hiera-tiny'
        processor=Sam2Processor.from_pretrained(key,local_files_only=True)
        sam=Sam2Model.from_pretrained(key,local_files_only=True).eval()
    inputs=processor(images=image,input_boxes=[boxes],return_tensors='pt')
    out=sam(**inputs,multimask_output=False)
    return processor.post_process_masks(out.pred_masks, inputs.original_sizes)[0][:,0].numpy()

def analyze(n):
    source=Path('experiment01') if n==7449 else src
    image = Image.open(source/('Original.jpg' if n==7449 else f'{n}.jpg')).convert('RGB')
    pred = detector([tv.transforms.functional.to_tensor(image)])[0]
    keep = (pred['labels']==1)&(pred['scores']>=.8)
    boxes=pred['boxes'][keep].tolist()
    masks=pred['masks'][keep,0].numpy()
    bi_image=Image.open(source/('BiRefNet.png' if n==7449 else f'{n}-bi.png'))
    bi=np.asarray(bi_image)/255.
    guide=image.copy()
    draw=ImageDraw.Draw(guide)
    excluded=np.zeros_like(bi,dtype=bool)
    if face_only:
        faces=visible_faces(image,boxes,masks)
        print(n,'people',len(boxes),'visible',len(faces),flush=True)
        for i,box in enumerate(boxes):
            if i not in faces:
                excluded |= masks[i]>.35
                draw.rectangle(box,outline='#ff9555',width=5)
            else:
                draw.rectangle(faces[i],outline='#2effbc',width=5)
        boxes=[boxes[i] for i in faces]
        masks=masks[list(faces)]

    coverage=[float((bi[m>.5]>.5).mean()) if (m>.5).any() else 0 for m in masks]
    missing=[i for i,c in enumerate(coverage) if c<.75]
    fixes=dict(zip(missing,refine(image,[boxes[i] for i in missing]))) if missing else {}
    merged=np.zeros_like(bi)
    for i,(box,m) in enumerate(zip(boxes,masks)):
        if not face_only: draw.rectangle(box,outline='#ffba44' if i in missing else '#28ffcc',width=4)
        # Limit the foreground to the vicinity of each detected person.
        nearby=cv2.dilate((m>.3).astype('uint8'),np.ones((29,29),np.uint8))
        person=bi*nearby
        if i in fixes:
            person=np.maximum(person,fixes[i]*nearby)
        # Fill interior holes; avoid multiplying strength in overlapping regions.
        merged=np.maximum(merged,np.maximum(person,np.clip((m-.65)/.3,0,1)))
    merged=cv2.GaussianBlur(merged,(0,0),2)
    merged[excluded]=0
    assert np.isfinite(merged).all() and (len(boxes)>0)==bool(merged.any())
    mask=Image.fromarray(np.rint(merged*255).astype('uint8'))
    mask.save(dst/f'{n}-all.png')
    guide.save(dst/f'{n}-auto.jpg',quality=95)
    print(n,len(boxes),[round(c,2) for c in coverage],missing,flush=True)
    return guide,bi_image,mask

cases=[7198,8134,7449,7799] if face_only else [7198,8134,7799]
sheet=Image.new('RGB',(1744,432*len(cases)+14),'#141518')
draw=ImageDraw.Draw(sheet)
font=ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc',27)
for row,n in enumerate(cases):
    for col,(im,title) in enumerate(zip(analyze(n),[f'CRX_{n}    /    Faces' if face_only else f'CRX_{n}    /    Auto boxes','BiRefNet Lite','Visible faces only' if face_only else 'All people    /    Auto'])):
        if n==7799:im=im.crop((0,406,1024,1089))
        x,y=16+576*col,10+432*row
        draw.text((x,y+3),title,fill='white',font=font)
        sheet.paste(im.resize((560,373),Image.Resampling.LANCZOS),(x,y+44))
sheet.save(dst/'results.png')
sheet.resize((960,round(sheet.height*960/1744))).save(dst/'small.png')
