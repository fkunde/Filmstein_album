# Snapflare Standalone AI Retouch & Burst Culling Worker (CPU-only, commercial-safe)
# Build from repository root:
#   docker build -f ai-lab/retouch_service/Dockerfile -t snapflare-retouch:v5.0 .
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    MALLOC_ARENA_MAX=2 \
    HOST=0.0.0.0 \
    PORT=8787 \
    YUNET_PATH=/app/models/yunet.onnx \
    SNAPFLARE_LANDMARKER_PATH=/app/models/face_landmarker.task

WORKDIR /app

COPY ai-lab/retouch_service/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY ai-lab/retouch_v3 /app/retouch_v3
COPY ai-lab/realtime_pipeline /app/realtime_pipeline
COPY ai-lab/retouch_service /app/retouch_service
COPY ai-lab/retouch_service/models/yunet.onnx /app/models/yunet.onnx
COPY scripts/blink/face_landmarker.task /app/models/face_landmarker.task

EXPOSE 8787

CMD ["python", "-m", "retouch_service.server"]
