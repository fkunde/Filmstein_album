"""Experimental event JPEG correction. Input is the notebook's prepare() tuple."""
import cv2
import numpy as np
from PIL import Image

def preview_v2(prepared, balance=.80, fill=1.):
    rgb,person,face = prepared
    lab = cv2.cvtColor(rgb.astype(np.float32)/255, cv2.COLOR_RGB2LAB)
    l,a,b = cv2.split(lab)
    small = lab[::4,::4]
    mid = small[(small[:,:,0]>15)&(small[:,:,0]<94)]
    if not len(mid):
        return Image.fromarray(rgb)
    # Broad warm casts span shadows and midtones. Keep isolated gold objects.
    coverage = np.mean(mid[:,2]>15)
    warm = float(np.clip((coverage-.28)/.55,0,1)*np.clip(np.mean(mid[:,2])/28,0,1))
    correction = balance * warm
    skin = np.clip(face,0,1)
    yellow = np.maximum(b,0)
    b -= correction*(.33*yellow+10*np.clip(yellow/18,0,1))*(1-.38*skin)
    a -= correction*(.24*np.maximum(a,0)+.24*np.minimum(a,0)*2)*(1-.4*skin)
    # Preserve the black point and taper the lift near highlights.
    lights = float(np.mean(small[:,:,0]>95))
    backlit = float(np.clip(lights/.15,0,1))
    weight = np.clip(l/22,0,1)*np.clip((76-l)/38,0,1)
    l += fill*weight*(2*warm+backlit*2+person*2+skin*6)
    l -= warm*3*np.clip((l-65)/24,0,1)
    # For scenes without a broad cast retain warm colours and deepen midtones.
    tone = float(np.clip((np.median(small[:,:,0])-53)/15,0,1))*(1-warm)*(1-backlit)
    l -= tone*5.7*np.clip(l/25,0,1)*np.clip((100-l)/14,0,1)
    a *= 1+.09*tone
    b *= 1+.12*tone
    result=cv2.cvtColor(cv2.merge((l,a,b)),cv2.COLOR_LAB2RGB)
    return Image.fromarray(np.rint(result.clip(0,1)*255).astype('uint8'))
