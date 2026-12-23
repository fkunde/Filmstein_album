#!/usr/bin/env bash
# Apple Silicon, Python 3.11 isolated environment. No server login or task claim.
set -euo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
SUPPORT="$HOME/Library/Application Support/Snapflare Engine"
PYTHON="${PYTHON_BIN:-/opt/homebrew/bin/python3.11}"
[[ "$(uname -m)" == arm64 ]] || { echo "This tested lock file is for Apple Silicon; validate an Intel lock separately." >&2; exit 1; }
[[ -x "$PYTHON" ]] || { echo "Install Python 3.11 first, or set PYTHON_BIN." >&2; exit 1; }
"$PYTHON" -c 'import sys; assert sys.version_info[:2]==(3,11), "Python 3.11 required"'
mkdir -p "$SUPPORT/models"
chmod 700 "$SUPPORT" "$SUPPORT/models"
if [[ ! -x "$SUPPORT/runtime/bin/python" ]]; then "$PYTHON" -m venv "$SUPPORT/runtime"; fi
"$SUPPORT/runtime/bin/python" -m pip --disable-pip-version-check install --only-binary=:all: -r "$HERE/requirements-mac.lock.txt"
"$SUPPORT/runtime/bin/python" -m pip check
"$SUPPORT/runtime/bin/python" - <<'PY'
import hashlib,os,pathlib,tempfile,urllib.request
p=pathlib.Path.home()/'Library/Application Support/Snapflare Engine/models/face_landmarker.task'
expected='64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
if not p.exists() or hashlib.sha256(p.read_bytes()).hexdigest()!=expected:
    with urllib.request.urlopen('https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',timeout=60) as response:
        data=response.read(5000000)
    if hashlib.sha256(data).hexdigest()!=expected: raise ValueError('Unexpected model checksum')
    with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as t:
        t.write(data)
        tmp=t.name
    try: os.replace(tmp,p)
    finally: pathlib.Path(tmp).unlink(missing_ok=True)
p.chmod(0o600)
print('Landmarker SHA-256 verified')
PY
PYTHONPATH="$ROOT/ai-lab" PYTHONDONTWRITEBYTECODE=1 YUNET_PATH="$ROOT/ai-lab/retouch_service/models/yunet.onnx" SNAPFLARE_LANDMARKER_PATH="$SUPPORT/models/face_landmarker.task" "$SUPPORT/runtime/bin/python" "$HERE/self_check.py"
