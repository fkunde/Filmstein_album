#!/usr/bin/env bash
# Snapflare Mac Pull Worker — Double-click or run in Terminal to connect to cloud Snapflare
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "${REPO_DIR}"

PYTHON_BIN="${PYTHON_BIN:-${REPO_DIR}/ai-lab/private/bench/bin/python}"
if [[ ! -x "${PYTHON_BIN}" ]]; then
  echo "ERROR: Python environment not found at ${PYTHON_BIN}" >&2
  exit 1
fi

export PYTHONPATH="${REPO_DIR}/ai-lab"
export YUNET_PATH="${YUNET_PATH:-${REPO_DIR}/ai-lab/retouch_service/models/yunet.onnx}"
export SNAPFLARE_LANDMARKER_PATH="${SNAPFLARE_LANDMARKER_PATH:-${REPO_DIR}/scripts/blink/face_landmarker.task}"
export PYTHONDONTWRITEBYTECODE=1

exec "${PYTHON_BIN}" -m retouch_service.worker "$@"
