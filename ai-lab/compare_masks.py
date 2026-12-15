"""Offline segmentation comparison. Run from ai-lab/private with cached weights."""
import json, time, sys
from pathlib import Path
import numpy as np
from PIL import Image,ImageOps
import onnxruntime as ort
import torch
import mediapipe as mp
from transformers import Sam2Model,Sam2Processor, SegformerImageProcessor,SegformerForSemanticSegmentation

torch.set_num_threads(4)
torch.set_grad_enabled(False)
im=ImageOps.exif_transpose(Image.open(sys.argv[1])).convert('RGB')
im.thumbnail((1536,1536))
w,h=im.size
out=Path('experiment01')
out.mkdir(exist_ok=True)
im.save(out/'Original.jpg',quality=96,exif=b'')
def save(name,m):
    m=np.asarray(m,dtype='float32').squeeze()
    assert m.ndim==2 and np.isfinite(m).all()
    print(name,m.shape, round(float(m.min()),3),round(float(m.max()),3),flush=True)
    mask=Image.fromarray(np.rint(np.clip(m,0,1)*255).astype('uint8')).resize(im.size,Image.Resampling.BILINEAR)
    mask.save(out/(name+'.png'))
def onnx(folder,name):
    cfg=json.loads(Path(folder,'preprocessor_config.json').read_text())
    opt=ort.SessionOptions()
    opt.intra_op_num_threads=4
    session=ort.InferenceSession(folder+'/model.onnx',sess_options=opt,providers=['CPUExecutionProvider'])
    inp=session.get_inputs()[0]
    print(inp.shape,flush=True)
    size=cfg['size']
    dims=(size['width'],size['height']) if 'width' in size else tuple(round(n*512/min(w,h)/32)*32 for n in im.size)
    if isinstance(inp.shape[2],int):dims=tuple(inp.shape[2:][::-1])
    x=np.array(im.resize(dims,Image.Resampling.BILINEAR))/255
    x=(x-cfg['image_mean'])/cfg['image_std']
    m=session.run(None,{inp.name:x.transpose(2,0,1)[None].astype('float32')})[0]
    if m.min()<-.01 or m.max()>1.01:
        m=torch.from_numpy(m).sigmoid().numpy()
    save(name,m)
def sam():
    key='facebook/sam2.1-hiera-tiny'
    proc=Sam2Processor.from_pretrained(key,local_files_only=True)
    model=Sam2Model.from_pretrained(key,local_files_only=True).eval()
    box=[round(w*.545),round(h*.26),round(w*.79),h-1]
    inputs=proc(images=im,input_boxes=[[box]],return_tensors='pt')
    pred=model(**inputs,multimask_output=False)
    m=proc.post_process_masks(pred.pred_masks,inputs.original_sizes)[0]
    save('SAM 2',m)
def seg():
    key='nvidia/segformer-b0-finetuned-ade-512-512'
    proc=SegformerImageProcessor.from_pretrained(key,local_files_only=True)
    model=SegformerForSemanticSegmentation.from_pretrained(key,local_files_only=True).eval()
    logits=model(**proc(images=im,return_tensors='pt')).logits
    save('SegFormer',torch.nn.functional.interpolate(logits,size=(h,w),mode='bilinear',align_corners=False).argmax(1)==model.config.label2id['person'])
def media():
    vision=mp.tasks.vision
    with vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(base_options=mp.tasks.BaseOptions(model_asset_path='model.tflite'),output_confidence_masks=True)) as model:
        result=model.segment(mp.Image(image_format=mp.ImageFormat.SRGB,data=np.array(im)))
        save('MediaPipe',1-result.confidence_masks[0].numpy_view())
for func in [media,seg,sam,lambda:onnx('Xenova/modnet','MODNet'),lambda:onnx('onnx-community/BiRefNet_lite','BiRefNet')]:
    try:func()
    except Exception:
        import traceback
        traceback.print_exc()
