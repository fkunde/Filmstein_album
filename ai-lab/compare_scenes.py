"""Run from private/ with the experiment 01 weights. Input: directory of originals."""
import json,sys
from pathlib import Path
import numpy as np
from PIL import Image,ImageOps,ImageDraw,ImageFont
import torch
import onnxruntime as ort
from transformers import Sam2Model,Sam2Processor
torch.set_num_threads(4)
torch.set_grad_enabled(False)
# One box per target in EXIF-corrected 480px long-edge coordinates.
cases={
 8134:[(198,84,280,318),(265,99,340,316)],
 7198:[(0,0,169,282),(96,47,210,275),(150,48,286,267),(284,65,457,264)],
 7799:[(7,178,270,292)]
}
root=Path('experiment02')
root.mkdir(exist_ok=True)
model='facebook/sam2.1-hiera-tiny'
proc=Sam2Processor.from_pretrained(model,local_files_only=True)
sam,info=Sam2Model.from_pretrained(model,local_files_only=True,output_loading_info=True)
assert not any(info.values()),info
sam.eval()
folder=Path('onnx-community/BiRefNet_lite')
cfg=json.loads((folder/'preprocessor_config.json').read_text())
opt=ort.SessionOptions()
opt.intra_op_num_threads=4
net=ort.InferenceSession(str(folder/'model.onnx'),sess_options=opt,providers=['CPUExecutionProvider'])
for n,boxes in cases.items():
    with Image.open(Path(sys.argv[1])/f'CRX_{n}.JPG') as source:
        im=ImageOps.exif_transpose(source).convert('RGB')
    im.thumbnail((1536,1536))
    im.info.clear()
    im.save(root/f'{n}.jpg',quality=96)
    scaled=[[round(v*max(im.size)/480) for v in b] for b in boxes]
    inp=proc(images=im,input_boxes=[scaled],return_tensors='pt')
    pred=sam(**inp,multimask_output=False)
    masks=proc.post_process_masks(pred.pred_masks,inp.original_sizes)[0][:,0].numpy()
    assert masks.shape==(len(boxes),im.height,im.width)
    for k,m in enumerate(masks):
        Image.fromarray(m.astype('uint8')*255).save(root/f'{n}-person{k}.png')
    union=masks.any(axis=0)
    x=np.array(im.resize((1024,1024),Image.Resampling.BILINEAR))/255
    x=(x-cfg['image_mean'])/cfg['image_std']
    y=net.run(None,{net.get_inputs()[0].name:x.transpose(2,0,1)[None].astype('float32')})[0].squeeze()
    if y.min()<-.01 or y.max()>1.01:
        y=torch.from_numpy(y).sigmoid().numpy()
    alpha=Image.fromarray(np.rint(y.clip(0,1)*255).astype('uint8')).resize(im.size,Image.Resampling.BILINEAR)
    alpha.save(root/f'{n}-bi.png')
    sm=Image.fromarray(union.astype('uint8')*255)
    sm.save(root/f'{n}-sam.png')
    binary=np.asarray(alpha)>=128
    print(n, 'overlap',round((binary&union).sum()/(binary|union).sum(),3),flush=True)
    guide=im.copy()
    for b,c in zip(scaled,['#32ebd0','#ffd166','#f89bce','#82aaff']):
        ImageDraw.Draw(guide).rectangle(b,outline=c,width=4)
    guide.save(root/f'{n}-boxes.jpg',quality=95)
