#!/bin/zsh
set -eu
cd -- "${0:A:h}"
if [[ -x .venv/bin/python && -f face_landmarker.task ]];then
  exec .venv/bin/python worker.py
fi
root="$HOME/Documents/Codex/2026-12-13/ai"
if [[ -x "$root/.venv/bin/python" && -f "$root/face_landmarker.task" ]];then
  export SNAPFLARE_MODEL="$root/face_landmarker.task"
  exec "$root/.venv/bin/python" worker.py
fi
echo "请先按 docs/blink.md 安装检测环境。"
exit 1
