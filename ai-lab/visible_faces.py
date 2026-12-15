"""Local visibility check only, no face embeddings or identity matching."""
import cv2
import numpy as np

def visible_faces(image,boxes,masks,model='yunet.onnx',threshold=.8):
    detector=cv2.FaceDetectorYN.create(str(model),'',image.size,threshold)
    _,faces=detector.detect(cv2.cvtColor(np.asarray(image),cv2.COLOR_RGB2BGR))
    if faces is None:
        return {}
    candidates=[]
    for j,row in enumerate(faces):
        x,y,w,h=row[:4]
        cx,cy=x+w/2,y+h/2
        for i,((x0,y0,x1,y1),mask) in enumerate(zip(boxes,masks)):
            if not (x0<=cx<x1 and y0<=cy<y0+.6*(y1-y0)):
                continue
            patch=mask[max(0,int(y+h*.2)):int(y+h*.8),max(0,int(x+w*.2)):int(x+w*.8)]
            if patch.size and patch.mean()>.5:
                candidates.append((float(patch.mean()*row[-1]),i,j))
    chosen,used={},set()
    for _,i,j in sorted(candidates,reverse=True):
        if i not in chosen and j not in used:
            x,y,w,h=faces[j,:4]
            chosen[i]=tuple(map(int,(x,y,x+w,y+h)))
            used.add(j)
    return chosen
