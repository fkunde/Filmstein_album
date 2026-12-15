# Snapflare Standalone AI Retouch Service (V4.4 Prototype)

独立可部署的非生成式商业 AI 自动修图服务原型（与主站 Next.js 代码完全解耦，当前仅位于 `ai-lab/`，未接入正式线上站点）。

## 架构解耦（为什么以后改引擎不会影响服务与主站）

```text
HTTP / CLI 外壳 (retouch_service/server.py, cli.py)
        ↓  固定契约 (RetouchRequestOptions -> RetouchResult)
引擎适配层 (retouch_service/pipeline.py)
        ↓  可随时迭代升级
修图算法内核 (retouch_v3/: analyzer, engine, skin, brand, crop, scene_sync)
```

- **改算法 / 升级内核（如 V4.4 → V5.0）**：只修改 `retouch_v3/` 内部逻辑，对外 HTTP 接口与响应格式不变；
- **新增预设或挂载 `.cube` LUT**：直接新增 JSON 配方或通过请求参数 `preset` / `lut_path` 热插拔；
- **灰度与回滚**：每次返回均带 `engine_version` 与完整可解释 `params` JSON，随时按镜像标签回滚。

## 本地启动

```bash
PYTHONPATH=ai-lab /Users/yuki/filmstein_album/ai-lab/private/bench/bin/python -m retouch_service.server --port 8787
```

## 接口说明

- `GET /health`：健康检查、引擎版本、已加载预设列表与活跃场景同步会话数
- `GET /presets`：查看内置预设配方与默认参数
- `POST /v1/retouch`：
  - **二进制直传模式**（`Content-Type: image/jpeg`，参数走 Query String，直接返回处理后的 JPEG 并在响应头附带 `X-Snapflare-Engine` / `X-Snapflare-Timing-Ms` / `X-Snapflare-QC-Passed`）：
    ```bash
    curl -X POST "http://127.0.0.1:8787/v1/retouch?preset=clean_tech_cool&brand_preset=vivo&session_id=album-01" \
      -H "Content-Type: image/jpeg" \
      --data-binary @input.jpg \
      -o preview_1920.jpg
    ```
  - **JSON 模式**（`Content-Type: application/json`，传 `image_base64` 与自定义参数，返回 `image_base64` + 完整可解释 `params` JSON + `qc` + `timing_ms`）
- `DELETE /v1/sessions/<session_id>`：释放指定活动相册的实时场景同步缓存

## Docker 构建（纯 CPU 容器）

```bash
docker build -f ai-lab/retouch_service/Dockerfile -t snapflare-retouch:v4.4 .
docker run --rm -p 8787:8787 -m 1g snapflare-retouch:v4.4
```
