"""Offline-only local engine smoke test; synthetic image, no credentials or HTTP."""
from __future__ import annotations
import hashlib
import io
import os
from pathlib import Path
import cv2, mediapipe, numpy, PIL
from PIL import Image, ImageDraw
from retouch_service.pipeline import RetouchEngineAdapter, RetouchRequestOptions
from realtime_pipeline.quality_cull import create_face_landmarker
from retouch_v3.version import ENGINE_VERSION

def main() -> None:
    yunet=Path(os.environ["YUNET_PATH"])
    landmarker=Path(os.environ["SNAPFLARE_LANDMARKER_PATH"])
    for model,digest in ((yunet,"8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),(landmarker,"64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff")):
        if hashlib.sha256(model.read_bytes()).hexdigest()!=digest:
            raise RuntimeError(f"Model checksum mismatch: {model.name}")
    print(f"Engine {ENGINE_VERSION} · OpenCV {cv2.__version__} · MediaPipe {mediapipe.__version__} · NumPy {numpy.__version__} · Pillow {PIL.__version__}",flush=True)
    im=Image.new("RGB",(640,480),"#75889f")
    dr=ImageDraw.Draw(im);dr.rectangle((120,100,430,350),fill="#dbb070");dr.ellipse((250,120,350,240), fill="#e1c4a4")
    buf=io.BytesIO();im.save(buf,format="JPEG")
    adapter=RetouchEngineAdapter(yunet_path=yunet)
    result=adapter.process_bytes(buf.getvalue(),RetouchRequestOptions(max_edge=640))
    with Image.open(io.BytesIO(result.jpeg_bytes)) as out:
        out.verify()
    assert result.width>0 and result.height>0
    lm=create_face_landmarker(landmarker,num_faces=16)
    try:
        # Exercise the actual model on the synthetic image.
        lm.detect(mediapipe.Image(image_format=mediapipe.ImageFormat.SRGB,data=numpy.array(im)))
    finally: lm.close()
    print(f"离线自检通过：真实修图输出 {result.width}×{result.height} JPEG；筛选模型已加载并推理。不访问云端。",flush=True)

if __name__=="__main__": main()
