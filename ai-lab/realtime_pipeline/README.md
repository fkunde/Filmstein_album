# Snapflare End-to-End Real-Time Workflow Prototype (`ai-lab/realtime_pipeline/`)

独立可运行的完整实时交付链路原型（位于 `ai-lab/`，**未改动线上正式站点**，100% 保留原图，零云端上传）：

```text
相机即拍即传（原图流）
        ↓  Stage 1: quality_cull.py (~50–90 ms/张)
           MediaPipe FaceLandmarker + YuNet 群像放大补扫
           → 逐人闭眼检测 / 人脸对焦锐度 / 自然表情 / 曝光安全
        ↓  Stage 2: BurstCullerSession（流式连拍聚簇 + 优选）
           按 EXIF 时间间隔 + 轻量视觉指纹实时聚簇
           → 剔除闭眼 (`CULLED_BLINK`) / 模糊 (`CULLED_BLUR`) / 连拍重复 (`CULLED_DUPLICATE`)
           → 仅把每组「最佳 1 张」(`SELECTED_BEST`) 送入精修（节省 60%–80% 修图算力）
        ↓  Stage 3: RetouchEngineAdapter (Engine V5.1.2 + SceneSyncSession)
           仅对优胜张执行六大商业场景路由 + 亮度-色度解耦补光 + 微磨皮 + 2A 调平 + 同场景色彩同步
        ↓  Stage 4: 实时水印预览 + 客户相册直看输出 + 完整可解释审计 JSON
```

## 快速运行（MWC vivo 真实连拍序列）

```bash
PYTHONPATH=ai-lab /Users/yuki/filmstein_album/ai-lab/private/bench/bin/python \
  ai-lab/realtime_pipeline/demo_mwc_live.py \
  --files /path/to/shot1.JPG /path/to/shot2.JPG ...
```
