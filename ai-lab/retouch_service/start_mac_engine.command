#!/usr/bin/env bash
# Snapflare AI Retouch & Burst Culling Engine — Mac M4 Max One-Click Launcher
# Optional local config (kept OUTSIDE git repo so secret is never committed):
#   ~/.snapflare-retouch.env
# Example contents of ~/.snapflare-retouch.env:
#   SNAPFLARE_RETOUCH_SECRET="your-long-random-secret"
#   HOST="127.0.0.1"   # Use 127.0.0.1 for Cloudflare Tunnel, or 0.0.0.0 for Tailscale
#   PORT="8787"
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "${REPO_DIR}"

if [[ -f "${HOME}/.snapflare-retouch.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${HOME}/.snapflare-retouch.env"
  set +a
fi

PYTHON_BIN="${PYTHON_BIN:-${REPO_DIR}/ai-lab/private/bench/bin/python}"
if [[ ! -x "${PYTHON_BIN}" ]]; then
  echo "ERROR: Python environment not found at ${PYTHON_BIN}" >&2
  echo "Please set PYTHON_BIN or check ai-lab/private/bench." >&2
  exit 1
fi

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8787}"

echo "============================================================"
echo " Snapflare AI Retouch Engine (Mac Local Worker)"
echo " Repo:   ${REPO_DIR}"
echo " Listen: http://${HOST}:${PORT}"
if [[ -n "${SNAPFLARE_RETOUCH_SECRET:-}" ]]; then
  echo " Auth:   ENABLED (SNAPFLARE_RETOUCH_SECRET loaded)"
else
  echo " Auth:   OFF (localhost only; set SNAPFLARE_RETOUCH_SECRET in ~/.snapflare-retouch.env for remote tunnel)"
fi
echo "============================================================"

export PYTHONPATH="${REPO_DIR}/ai-lab"
export YUNET_PATH="${YUNET_PATH:-${REPO_DIR}/ai-lab/retouch_service/models/yunet.onnx}"
export SNAPFLARE_LANDMARKER_PATH="${SNAPFLARE_LANDMARKER_PATH:-${REPO_DIR}/scripts/blink/face_landmarker.task}"
export PYTHONDONTWRITEBYTECODE=1

exec "${PYTHON_BIN}" -m retouch_service.server --host "${HOST}" --port "${PORT}"
