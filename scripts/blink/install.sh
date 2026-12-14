#!/bin/sh
set -eu
cd "$(dirname "$0")"
python3.13 -m venv .venv
.venv/bin/python -m pip install -r requirements-blink.txt
.venv/bin/python - <<'PY'
import hashlib
from pathlib import Path
from urllib.request import urlopen
path = Path("face_landmarker.task")
expected = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"
if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest()!=expected:
    with urlopen("https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",timeout=60) as response:
        model = response.read(5000000)
    if hashlib.sha256(model).hexdigest()!=expected:
        raise ValueError("Unexpected model checksum")
    path.write_bytes(model)
from detect import make_model
make_model().close()
PY
