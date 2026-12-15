#!/usr/bin/env bash
# Snapflare AI Retouch & Burst Culling Service — Bare-Metal Linux Python Installer
# Usage (from repository root on your Linux server):
#   bash ai-lab/retouch_service/deploy/install_linux.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# Keep venv OUTSIDE the Next.js repo root so Next.js 16 Turbopack never scans Python symlinks!
VENV_DIR="${VENV_DIR:-/opt/snapflare-retouch-venv}"
PYTHON_BIN="${PYTHON_BIN:-python3}"

echo "==> [1/4] Checking Python version (${PYTHON_BIN})..."
"${PYTHON_BIN}" --version

echo "==> [2/4] Creating/updating venv at ${VENV_DIR}..."
"${PYTHON_BIN}" -m venv "${VENV_DIR}"
"${VENV_DIR}/bin/pip" install --upgrade pip wheel
"${VENV_DIR}/bin/pip" install -r "${REPO_DIR}/ai-lab/retouch_service/requirements.txt"

echo "==> [3/4] Verifying tracked commercial-safe model weights..."
ls -lh "${REPO_DIR}/ai-lab/retouch_service/models/yunet.onnx"
ls -lh "${REPO_DIR}/scripts/blink/face_landmarker.task"

echo "==> [4/4] Quick import smoke test..."
PYTHONPATH="${REPO_DIR}/ai-lab" "${VENV_DIR}/bin/python" -c "
import cv2, numpy, PIL, mediapipe
import retouch_v3, retouch_service.server, realtime_pipeline.quality_cull
print('OK: numpy', numpy.__version__, 'cv2', cv2.__version__, 'mediapipe', mediapipe.__version__)
"

echo ""
echo "DONE! To run manually for testing:"
echo "  cd ${REPO_DIR} && PYTHONPATH=${REPO_DIR}/ai-lab ${VENV_DIR}/bin/python -m retouch_service.server --host 127.0.0.1 --port 8787"
echo ""
echo "Or install systemd daemon (edit User & paths inside snapflare-retouch.service first):"
echo "  sudo cp ${REPO_DIR}/ai-lab/retouch_service/deploy/snapflare-retouch.service /etc/systemd/system/"
echo "  sudo systemctl daemon-reload && sudo systemctl enable --now snapflare-retouch"
echo "  curl http://127.0.0.1:8787/health"
