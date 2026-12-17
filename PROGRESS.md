# Snapflare 项目记录

## 2026-12-14 · 即拍即传 AI 基础修图

用户已认可计划，尚未启动开发或实验。下一步等用户确认开始，从 01 收集样片入手。第一版仅做 01–05，独立于线上相册。

### 目的与边界

让展会、发布会和商业活动的相机直出 JPEG 在上传后几秒内达到客户预览水准。最终精修由摄影师完成。保留原图，调整可撤销，原片足够好时尽量少动。暂不用生成式模型，不换脸、不重塑五官、不替换背景、不重度磨皮。

### 第一版 P0

1. **测试图库**。先选 20–30 张真实样片，逐步扩展到约 100 张。覆盖展会、舞台、合影、抓拍、产品和晚宴混合光。尽量配对同一张的直出、摄影师手修、像素蛋糕版本，用于分析和盲评，暂不训练模型。
2. **本地实验室**。Mac M4 Pro 上用 Python、OpenCV、NumPy 和 Gradio 做导入、批处理、前后对比、蒙版查看、参数调节和导出。优先本地处理客户照片，Colab 仅用获准云端测试的素材，不新增付费服务。
3. **全局校正**。处理曝光、白平衡、偏色、高光阴影、黑白场、对比度、自然饱和度、轻度锐化和降噪。保留舞台氛围和品牌色。
4. **局部蒙版**。区分人物、面部与背景，羽化边缘，保护肤色。只定位区域，不识别个人身份。优先 PyTorch / Apple MPS，必要时用 Colab GPU 比较 SAM 2、BiRefNet、YOLO、MediaPipe、Depth Anything V2 等候选方案，评估授权、速度和画质。
5. **智能补光**。参考醒图闪光灯，逐张计算人物与面部提亮、背景亮度及 LED 屏高光控制，避免光晕和失真。参考 Lightroom 自适应蒙版，保留独立可调参数。

### 验收与后续

由摄影师盲评直出、本系统和像素蛋糕版本。实验目标为至少 90% 可直接预览、明显修坏不超过 2%、每张展示图处理 1–3 秒、原图保留 100%、新增算力费用 €0。均未实测，首批小样只用于探索。

效果获认可后再推进 P1 的 06 产品局部增强、07 场景自适应和组内色彩同步（参考像素蛋糕）、08 批量性能优化、09 接入 Snapflare。候选流程为上传 → R2 保留原图 → 闭眼和严重曝光异常质检 → 基础修图 → 水印 → 客户相册。考虑 FastAPI 和 Supabase 记录任务及参数。工作台拟提供关闭、自然校正（默认推荐）、智能补光、增强通透。10 连拍优选排在 P2。

## 2026-12-14 · 已启动，改为 Colab 优先

用户要求第一版全流程在 Colab 运行。笔记本见 [Snapflare AI Lab](https://colab.research.google.com/drive/1IAZBWn0UJ-uCaO6QGCJY_3nr3xP3_Ggz)，本地副本在 ai-lab/。使用 MediaPipe 多类别人物分割、OpenCV、ipywidgets、CPU，无需 Gradio 公网链接。已在 Mac 用 5 张 public/landing 素材测试核心处理、零调整像素一致性、预览及 ZIP。上传的笔记本不含样片。真实样片盲评、云端性能及线上对接未完成。

## Colab CLI 接入

已安装 google-colab-cli 0.8.1。首次用 ai-lab/Colab登录.command 在本机完成授权，使用 colab usage 核对额度。ai-lab/check_colab.py 从本地笔记本提取处理函数，用合成灰阶图验证分割输出、零调整及模拟局部补光。--local 测试已通过。云端用 python3 ai-lab/check_colab.py --cpu，成功标志为 SNAPFLARE_OK。仅传代码，无样片，不挂载 Drive。合成图不代表真实人物分割效果。

Colab CLI 授权成功，标准 CPU 云端测试已通过（SNAPFLARE_OK 0.10.32，合成图测试段 0.352 秒，不含启动与安装）。运行时已释放，前后余额均显示 200.00，活动实例 0。未上传照片。下一步用获准云端处理的直出 JPEG 验证。

## 实验 01 · 本地人物蒙版
仅 CRX_7449，长边 1536，未上传。ai-lab/compare_masks.py 输出在 ai-lab/private/experiment01/。BiRefNet Lite 自动结果较完整，含手中物件。SAM 2.1 Tiny 用一个人工框，排除了部分手持物。MODNet 误选展板，MediaPipe 有背景残留，SegFormer B0 边缘粗。仅供单图判断，未替换生产模型。

## 实验 02 · 三场景主体识别
本地已完成 CRX_8134 双人合影、7198 四人遮挡、7799 产品，未上传。由 ai-lab/private 运行 ../compare_scenes.py 原图目录，再运行 ../scene_report.py。结果在 private/experiment02/Report.html。BiRefNet Lite 全自动，SAM 2.1 Tiny 人工提示框分别 2、4、1 个。遮挡时前者漏选左侧人物，后者有局部空洞。仅单组观察，未改生产流程。

## 实验 03 · 所有人参与补光
用户明确要覆盖所有人。ai-lab/all_people.py 在本地复用实验 02 的 BiRefNet，Mask R-CNN 自动检出人物（分数 ≥0.8），覆盖低于 75% 时用自动框提示 SAM 2，取最大值合并，非人物不补光。7198 找到四人，8134 两人，7799 零人。左下手部有碎片。仅完成选区实验，未接入补光或线上。

## 实验 04 · 更新补光规则
仅对看得见脸的人做人物局部调整，逐人判断。背影或未检出脸的身体不参与。实验入口 all_people.py --visible-faces，YuNet 置信度暂取 0.8，结合人物实例匹配，未识别身份。7198 4/4、8134 2/2、7449 0/1、7799 0/0。仅本地选区实验，尚未接入线上。

## 2026-12-15 · 修复 Supabase 异常高频轮询（Commit `ea39336`）
通过 Supabase 生产 `edge_logs` 与数据库只读诊断，100% 锁定持续每 4.000 秒一次的全量管理端读取来自项目 `feaab360-7856-48b4-9387-aafa5fedf87d`（Segovia，209 张图 / 625 文件）：`uploadDirect.ts` 回滚漏改 `photos.metadata.pending_upload.status`，导致 12 月 13 日超时的 `GP-1EB72E72CC3F` 永久停留在 `processing`，触发未刷新的旧版管理端标签页无限轮询（同时查出 `bf2f59cd` 有 7 条 12 月 8 日卡死的僵尸占位）。

已执行并验证：
1. 非破坏性同步上述僵尸占位状态为 `failed`，生产 `edge_logs` 中 `/projects`、`/photos`、`/photo_files`、`/photo_admin_color_tags`、`/photo_client_marks`、`get_admin_user_by_id` 当场由 ~5,100 次/小时降至 **0 次**（连续观察 11+ 分钟，无 5xx）。
2. 在独立 `git worktree` 完成 14 个文件根治修复并推送 `origin/main`（`ea39336`）：补全 `uploadDirect.ts` 回滚状态同步与超时占位自愈；合并 `GET /api/projects/[id]` 重复 `projects` 查询、将标签/客户标记纳入 `adminReads` 缓存（写操作即时失效）、增加 15 秒管理员鉴权复用与 `ETag/304`；治理 `ProjectEditDialog` / `ProjectStorageManagementPanel`、`app/upload/[token]/page.tsx`、`BlinkPanel`、`usePhotoPolling`（跨标签页 `BroadcastChannel` 去重）及 `ftpIngestScheduler` 退避。
3. 修复已同步至本地主工作区（未破坏未提交开发内容），本地 `npm test`（44/44）与 `tsc --noEmit` 均通过，临时 worktree 已清理。

## 实验 05 · 199 对只读盘点与 14 张分层随机光学诊断
确认人工成片全部由相机直出 sRGB JPEG 修出（未来生产亦仅 JPEG 输入）。确认新的人物局部补光边界：仅处理前景/清晰主体人物的正脸，忽略侧脸、背景虚化/极小路人及背影。

本地脚本 `ai-lab/diagnose_pairs.py`（只读、未上传、0 Colab 算力）盘点 199 对 EXIF（Canon EOS R5，08:26–15:33，自动切出 6 个拍摄时段：暗室内、户外阴天、混合光、强暖光古堡、LED 舞台），排除早期调参的 7449/7460/7384 后分层随机抽样 14 对完成 SIFT/RANSAC 对齐与线性 RGB / LAB 分区诊断，输出报告 `ai-lab/private/experiment05/report.html` 与 `summary.json`。核心规律（中位数）：阴影提亮 +0.90 EV、中灰 +0.58 EV、高光压制 -0.13 EV；主体人脸亮度由 L* 41.4 提至 54.9，且 8/8 人像样片均出现人脸相对背景额外补光（中位数 +0.25 EV，最高 +0.41 EV），同时肤色色偏保持稳定（Δa +0.5 / Δb -0.13）。同步发现初版绝对人脸尺寸阈值（4.8%）会误滤舞台中远景主角（CRX_7830/8089），下一阶段需改为结合焦内清晰度与画面相对主次判断。

## 实验 06 · Engine V3.1 线性引擎 + 主体智能补光原型（14 张随机样片）
搭建独立可解释非生成式处理引擎 `ai-lab/retouch_v3/`（`engine.py` + `analyzer.py` + `run_v3_experiment.py`）：sRGB↔Linear RGB 物理曝光、高光 Filmic 滚降保护、Guided Filter 边缘贴合阴影/高光恢复与逐人独立智能补光（重叠取最大值、零光晕）、肤色保护、Layer 2 `.cube` 3D LUT/预设插槽，以及 Layer 5 高光溢出自动回退质检。

在 14 张未参与过早期调参的随机分层样片（1920px 商业目标分辨率，M4 Max 本地纯 CPU，0 Colab 算力，0 上传）上实测 V3.1：
- 速度：单张平均 **577 ms**（P95 **652 ms**），远低于 1–3 秒商业目标；
- 光学对齐指标：14 张平均对齐色差 ΔE（vs 人工）由原图 **9.20** 降至 **6.85**，主体人脸亮度中位数由 **L* 41.7** 提至 **55.0**（与人工中位数 54.9 基本一致），LED 混光舞台（7830/8089/8094）与阴天外拍（7255/7323/7616）均明显改善且零高光溢出告警；
- 产出可视化三栏对比报告 `ai-lab/private/experiment06/report.html`（含可一键切换的补光热力图与每张完整 JSON 参数单）及总览拼图 `overview_part1.jpg` / `overview_part2.jpg`；待摄影师盲评并反馈短板（如 7561 亮棚略偏灰、7206/7797 暖墙可再干净一点、7394 雕像人脸误检）。

## 实验 07 · Engine V3.2 黑位防发灰 + 品牌 KV 保护接口 + 2A 保守自动拉直
按摄影师确认方案，新增两大独立可控模块并修补 V3.1 短板：
1. **黑位防发灰 + 品牌 KV/Logo 保护（`ai-lab/retouch_v3/brand.py`）**：
   - 全局深黑平坦区与白字 Logo 周围黑底自动锚定（`black_anchor_mask`），防止 DJI 黑色易拉宝、黑色桌布、黑色电子展牌在提阴影时漂灰；
   - 默认启用**策略 ①（`preserve` 保真防漂移）**保护品牌蓝屏/展板色调不被强去黄与预设带偏，同时完整保留 `kv_paths`/`logo_paths`（支持 SIFT+RANSAC KV 定位与主色板提取，后续可直接接入 vivo 等新品牌 KV）与**策略 ②（`match_kv_strength` 强对齐 KV 真色）**预留接口。
2. **2A 保守自动 Cropping（`ai-lab/retouch_v3/crop.py`）**：
   - 仅做重力垂直线优先的 ±0.4°~3.5° 自动拉直 + 严格锁定原长宽比最小去黑边，自动排除广角梯形汇聚与斜拍透视干扰，并保护所有主体人脸头顶留白；合成网格 ±2.2° 自测残差 ≤ 0.01°。
3. **14 张 1920px 实测结果（`ai-lab/private/experiment07/report.html`，M4 Max 本地纯 CPU，0 Colab，0 上传）**：
   - 平均单张耗时 **754 ms**（P95 **867 ms**）；
   - `CRX_7206`/`7561`/`7797` 黑色品牌桌布与展牌保持深邃沉实黑（`7561` ΔE `8.21→3.88`，`7797` `8.27→6.41`），`CRX_7394` 雕像误检归零（`0/1`）；
   - 2A 保守拉直仅在确有建筑歪斜的 2/14 张触发（`CRX_7206` `-1.61°`、`CRX_8094` `-1.49°`），斜拍外景 `CRX_7616` 零误转。

## 实验 08 · MWC 2026 vivo 跨场景零调参验证（16 张随机抽样）
对 `/Volumes/My Book/2026Mar MWC Vivo` 完成纯只读自动配对（剥离 `(?:__\d+)+$` 后缀并去重镜像拷贝）：11,947 张原图 JPEG 与 1,784 张 `无水印/` 精修图共唯一配对 **1,023 对 JPEG**（跨 9 个商业分类，未配对 760 张主要为仅含 `.ARW` RAW 的机位）。新增官方 `vivo Blue`（RGB 30,70,230 / Pantone 2728C → LAB `38.4, +46.8, -83.3`）与上传 Logo 的品牌配置 `default_vivo_mwc_profile()`，在 16 张分层随机样片（1920px）上直接跑**零调参 Engine V3.2**（脚本 `ai-lab/run_mwc_vivo_experiment.py`，输出 `ai-lab/private/experiment08/report.html`）。

核心跨场景发现：
- **表现稳健的部分**：单张平均耗时 **787 ms**（P95 **903 ms**）；`vivo Blue` 地毯/展墙/标牌保真命中精准（`YAO_6540` 17.3%、`YAO_4747` 11.9%，边界清晰不伤人物）；黑位锚定使黑底旗舰产品图 `YAO_1173`（91.2%）保持纯黑质感；2A 保守拉直 3/16 触发且 16/16 零裁坏。
- **暴露出的 2 个核心跨场景短板（极具价值）**：
  1. **白色科技展厅/高白会议室被误加暖**：`vivo Blue` 展区拉低整图 `b_mid` 后触发了旧版“阴天偏冷自动加暖 +80”规则，导致白墙展台略偏黄（而 MWC 精修中位数为 `Δb* = -5.0` 清冷干净白）；
  2. **“白加黑减”高调场景被误压暗**：白会议桌/大白墙/亮展台（`YAO_5413`/`DZW_7419`/`YAO_3303`）因高亮占比大被压低 `-0.18 EV` 显得偏灰，而商业展馆白墙需要适度提亮保持通透。
  因此零调参平均对齐色差由原图 8.23 略升至 8.53，下一步待用户确认后升级至 V3.3 跨场景通用版（同时回归验证塞戈维亚 14 张不退化）。

## 实验 09 · Engine V4.1（清冷科技感默认预设 + 分肤色人脸匀光 + 氛围优先软护栏）双活动 30 张回归验证
按用户确认的路线 3 第一步与审美/人像新要求，完成 Engine V4.1 架构重构（`ai-lab/retouch_v3/{engine.py,analyzer.py,brand.py}`），在 **MWC 2026 vivo（16 张）** 与 **Segovia DJI（14 张）** 共 30 张 1920px 样片上本地 CPU 同步回归验证（0 Colab、0 上传、原图只读）：
1. **通透白位 + “白加黑减” + 清冷科技感默认预设（`clean_tech_cool`）**：
   - Filmic 高光拐点由 `0.72` 抬至 `0.83`（约 `L* 93.5`），白位曲线在高亮区 `0.86~0.96` 柔滑收口，彻底释放高调白展台的通透感而不硬切高光；
   - 新增中性表面白平衡采样（屏蔽高饱和品牌蓝墙/地毯干扰）并取消蓝色展馆误回暖；高调白展台（`high_key_white_booth`）按“白加黑减”正向提亮，亮场景全局阴影提亮克制在 `+10~+24` 保留西装/发丝立体感；
   - 默认开启单档位 **`clean_tech_cool`（干净通透、略微清冷科技感）** 预设（同时保留多预设 JSON 架构扩展口）。
2. **氛围优先 + 品牌软护栏**：
   - 黑位锚定（`black_anchor_mask`）维持强保护防黑底漂灰；品牌色保护（`brand_hue_mask`）下调为氛围优先软护栏（WB 保护 `0.55→0.22`、饱和度保护 `0.70→0.30`），防止品牌色畸变的同时不再掣肘整体科技通透氛围；策略 ②（`match_kv_strength=0.0`）接口继续保留。
3. **分肤色自适应测光 + 逐像素匀光/压油光（纯光学无磨皮）**：
   - 基于白平衡与全局曝光归一化后的非高光受光面皮肤计算光学 `ITA°` 肤色反射率分档（`fair` / `medium` / `tan_brown` / `deep`），各档位独立设定目标亮度上限与最大补光幅值（黑人/深肤色与亚洲中肤色均不被漂白，自然保留真实肤色层次）；
   - 脸部补光升级为逐像素亮度自适应（仅提亮暗部脸颊/眼窝，已亮额头/颧骨补光自然归零）+ 过曝油光热点负向柔压（`hotspot_tame_ev`）+ 分肤色轻量去黄去油腻（纯 LAB 色度调整、零模糊），同时收紧虚化背景路人过滤（排除 `YAO_6185` 虚化背景人）。
4. **30 张双活动 1920px 实测结果（M4 Max 本地纯 CPU）**：
   - **MWC vivo 16 张**（`ai-lab/private/experiment09_vivo/{report.html,overview_part1.jpg,overview_part2.jpg,face_crops_compare.jpg}`）：对齐色差 ΔE 由 V3.2 的 **8.53 降至 6.77**（原图 8.23，如 `DZW_7419` `13.2→7.00`、`YAO_3303` `16.1→7.17`、`YAO_6540` `10.6→7.58`、`YAO_3382` `6.5→4.74`、`DZW_4734` `6.7→5.84`）；QC **16/16 全部通过**；平均耗时 **1,282 ms**（单次渲染 ~830–900 ms）；2A 拉直 3/16 零误裁；
   - **Segovia DJI 14 张**（`ai-lab/private/experiment09_dji/{report.html,overview_part1.jpg,overview_part2.jpg,face_crops_compare.jpg}`）：对齐色差 ΔE **9.20 → 8.51**；QC **14/14 全部通过**；平均耗时 **912 ms**（单次 ~760 ms）；2A 拉直 2/14 零误裁；1:1 人脸对比显示额头高光过曝与黄腻感显著收敛。

## 实验 10 · 方案 1 商业高低频分离微磨皮（Engine V4.2）1:1 人脸对比验证
按用户确认的方案 1，新增独立非生成式模块 `ai-lab/retouch_v3/skin.py` 并接入 `analyzer.py`（透传 YuNet 5 点五官关键点与可解释 `skin_retouch` JSON 参数）和 `engine.py`：
1. **三频段按人脸尺寸自适应高低频分离**：在每个纳入补光的主体人脸 ROI 内执行（避免全图浪费算力），把皮肤拆为低频 3D 立体明暗、中频斑驳/轻微痘印/色块不均（双边保边柔化 + LAB 色度匀色）、高频真实毛孔纹理（保留 68%–75%，仅轻压极端油光噪点，拒绝塑料假面）。
2. **五官、眼镜与胡须三重防误磨**：利用 5 点关键点挖空双眼、眉毛、嘴唇、鼻翼；用高梯度边缘守卫保护眼镜框、睫毛与发丝；在下颌皮肤（严格排除嘴部/牙齿）自动检测男宾胡茬/络腮胡（`BeardGuard`），触发后强保护下半张脸并自动保守降力度（实测 `YAO_4747`/`YAO_5059`/`CRX_7206`/`CRX_7546` 同框有胡须与无胡须人像区分准确）。
3. **1:1 五栏特写对比实测（`ai-lab/private/experiment10_skin/{face_compare_vivo.jpg,face_compare_dji.jpg,report.html}`）**：
   - 在 MWC vivo + Segovia DJI 共 14 张特写/中景主体脸上对比「原图｜V4.1 无磨皮｜轻度 35%｜中度 60%｜人工精修」；
   - 1920px 渲染耗时增量仅 **+14~48 ms**（单张总渲染耗时仍在 **550–745 ms** 内，4 张超大近景脸特例 `CRX_7546` 为 +147 ms / 总 708 ms）；
   - 视觉复检确认：眼睛、眼镜框、眉毛、嘴唇、胡茬 100% 锐利无糊边，皮肤斑驳与泛红显著收敛；**用户已拍板锁定「极自然微质感（`strength=0.35`, `texture_preserve=0.74`, `beard_conservative=True`）」为 V4.2 默认开启配置**。

## 实验 11 · 路线 A：18 张极难压力盲测 + 实时流式同场景连拍同步（`scene_sync.py`）
按用户确认的路线 A，完成两项核心商业稳定性研发与验证（脚本 `ai-lab/run_stress_and_sync_experiment.py`，输出 `ai-lab/private/experiment11_stress/`，纯本地只读 0 Colab）：
1. **实时流式「AI 同场景色彩同步」（`ai-lab/retouch_v3/scene_sync.py`）**：
   - 面向 Snapflare 即拍即传实时场景，使用 ~1.5 ms 轻量 LAB 视觉指纹（色域直方图 + 8×6 空间布局）+ 时间窗/色偏/亮度跳变三重护栏自动聚类；
   - 同场景内强锚定白平衡（`w_wb=0.68`）并自适应锚定曝光/阴影（`w_tone=0.52`），同时保持逐人补光、磨皮与 2A 拉直 100% 逐张独立；
   - **3 组真实 MWC 连拍序列（3×6=18 张）实测**：
     - `Seq1_Signing`（签约连拍 6 张）：全部精准归入 1 个场景簇，ΔE 低至 **3.68**，帧间色温抖动 `std(b*)=0.26`（比人工 0.35 更稳）、亮度抖动 `std(L*)=0.88`（比人工 1.17 更稳）；
     - `Seq2_Leaders_Han`（行走切场 6 张）：精准把 3 张紫色高通展墙归入同一簇（`sim=0.895~0.963`），并自动将走廊、会议桌、橙色骁龙大屏切分为独立簇，零跨场景误串色；
     - `Seq3_Experience`（展区走动 6 张）：前 5 张同背景精准聚类，第 6 张切亮屏自动建新簇，ΔE **5.85**，`std(b*)=1.08`（稳于人工 1.14）。
2. **18 张全新未见过极难样本压力盲测（6 深肤色/低亮人像 + 6 多肤色/强光比同框 + 6 极端高动态/逆光）**：
   - 视觉复检确认 **18/18 零严重翻车（0% 翻车率）**，平均对齐色差由原图 **8.12 降至 7.22**，平均耗时 **1,168 ms**（单次渲染 ~830–960 ms）；
   - 盲测过程中发现并立即修复了**冷光展馆（`b* ≈ 4`）下 `ITA°` 分母过小导致阴影中亚洲/欧美嘉宾被误判为 `deep` 肤色**的光学边界问题（修正为 `max(b_lit_wb, 12.0)` 稳定分母 + 结合场景亮度区分真深肤色与阴影脸），二次复检确认 `YAO_3220 #3`/`DZW_7648 #2`/`YAO_2336 #9`/`YAO_5994 #3`/`YAO_2026 #4` 全部恢复自然补光且同框亮脸（如 `YAO_5994 #1` `hot -0.26`、`YAO_4177 #1` `hot -0.25`）零过曝，真深肤色嘉宾（如 `YAO_6181` 中间嘉宾）自然无漂白。

## 实验 11-B · Engine V4.3 适度增强版（人脸补光 +30% + 微磨皮默认 46%）18 张盲测复检
按用户明确要求仅适度加强**主体人脸补光亮度（+30%）**与**微磨皮力度（`35% → 46%`, `texture_preserve=0.70`, `beard_conservative=True`）**，保持清冷科技感全局色调不变（`ai-lab/retouch_v3/{analyzer.py,engine.py}`，输出 `ai-lab/private/experiment11_v43/`）：
- 扩大面部高斯有效覆盖核（`rx 0.72→0.78`, `ry 0.80→0.86`）并提升各肤色档位目标上限与 `max_fill_ev`（+30%，深肤色仍严格封顶防漂白、已亮额头仍衰减归零 + 油光柔压）；
- 18 张极难压力盲测实测：平均对齐色差进一步由 **7.22 降至 7.18**（原图 8.12），平均耗时保持 **1,164 ms**（单次 ~800–960 ms）；1:1 人脸特写复检确认 `YAO_2336 #3`（`53.9→64.1`）、`YAO_4753 #4`（`39.3→53.9`）、`DZW_7648 #2`（`34.8→49.2`）、`YAO_3220 #3`（`33.6→45.0`）等暗部/合影人脸明显更白净透亮细腻，眼镜框、五官与胡须零糊边、零光晕。

## 实验 12 · 路线 1：本地 100 张规模化生产压测 + 全依赖商用开源许可核查（Engine V4.3）
在本地 M4 Max 对 **100 张跨活动实拍图**（70 张 MWC 2026 vivo 覆盖 9 商业分类 + 30 张 Segovia DJI 覆盖 6 时间段，按拍摄时间序模拟实时流式处理，脚本 `ai-lab/run_bench_100.py`，输出 `ai-lab/private/experiment12_bench100/`，0 Colab / 0 上传）完成生产级压测与商用许可审计：
1. **运行时商用开源许可审计（100% 商用合规，零 GPU / 零 PyTorch / 零 GPL 或非商用权重）**：
   - `ai-lab/retouch_v3/` 静态导入审查确认运行时仅依赖 3 个基础库 + 1 个 232 KB 轻量 ONNX 权重：
     - `numpy`（BSD-3-Clause）
     - `opencv-python-headless`（生产部署用 headless 版，Apache-2.0；SIFT 专利已于 2020-03 过期并合入主库 Apache-2.0；无 `xfeatures2d` 非自由算法）
     - `Pillow`（MIT-CMU）
     - `yunet.onnx`（232,589 bytes，SHA256 `8f2383e4...`，OpenCV Zoo `face_detection_yunet` / Shiqi Yu，**MIT License**）
   - 正式商用只需附带 `THIRD_PARTY_LICENSES.txt` 保留版权声明即可。
2. **100 张 1920px 性能、内存与吞吐实测**：
   - 冷启动 + 模型加载：**12.6 ms**（import 9.0 ms + YuNet 3.6 ms）；
   - 算法主链路耗时（分析+同步+渲染+QC+拉直）：P50 **901.7 ms** / 均值 **1,005.4 ms** / P95 **1,816.9 ms** / 最大 **1,995.6 ms**；
   - 完整端到端（5808×3872 原图解码→1920px Q90 JPEG 编码，均文件大小 338.9 KB）：P50 **1,055.3 ms** / 均值 **1,144.4 ms** / P95 **1,970.7 ms**（解码 133 ms + 分析 164 ms + 渲染 689 ms + 编码 5.8 ms）；
   - 4 进程 CPU 并发吞吐：**166.9 张/分钟**（100 张约 **36.0 秒**）；单进程独立生产峰值内存 **1,264 MB**（适配标准 2 GB CPU 容器）；
   - 云端纯 CPU 成本估算（按保守云端 2 vCPU 约为 M4 Max 1.8x 耗时 ≈ 2.06 s/张）：AWS Lambda 3 GB 约 **\$0.0103 / 100 张**、Google Cloud Run 2 vCPU 约 **\$0.0109 / 100 张**、专用 4 vCPU 节点约 **\$0.0003 / 100 张**（远低于 \$0.10/100 张预算目标近 10 倍）。
3. **100 张画质统计与最差 8 张 / 随机 16 张人工视觉审计**：
   - 整体对齐色差 ΔE **8.46 → 7.40**（76.0% 改善），其中 MWC vivo 70 张 **8.47 → 6.96**（**84.3% 改善**）；
   - 2A 拉直触发 15/100 张；主体人脸纳入 201/361（`fair 152 / medium 42 / tan_brown 5 / deep 2`，`BeardGuard` 触发 71 次）；
   - 视觉审计 `worst_cases_audit.jpg`（100 张最差 8 张）与 `random_spotcheck_part1/2.jpg`（随机 16 张）：5 张高光告警样本画面均干净可用；真正明显色偏失准仅 **1/100 张**（`CRX_7490` 户外大面积实木门被误判为室内钨丝灯强降温 `-370`），真实明显修坏率 **~1%（≤ 2% 目标达标）**、商业预览可用率 **~98%（≥ 90% 目标达标）**。

## 实验 13 · 路线 B：Engine V4.4（修复 1% 户外木门边界 + 内存腰斩提速）+ 独立可部署服务原型（`ai-lab/retouch_service/`）
按用户确认，完成 3 项独立交付（全程位于 `ai-lab/`，未改动正式线上 Next.js 站点，0 Colab / 0 上传）：
1. **修复 1% 户外实木门/米黄石墙误降温边界（`analyzer.py` → `v4.4`）**：
   - 新增「严格中性日光面（`chroma < 11`）+ 亮日光高光 + 绿植」联合光学判据，避免把自然暖色物体（实木门、米黄砂岩、木饰面走廊）误判为室内钨丝灯强降温；
   - 视觉对比（`ai-lab/private/experiment12_bench100/wood_door_fix_compare.jpg`）确认：`CRX_7490` ΔE 由 **18.56 降至 9.96**（木门恢复自然实木色）、`CRX_7495` 由 **9.61 降至 5.51**，且 6 张真实室内钨丝灯样片（`7206/7429/7797/7950/8089/8094`）零回退。
2. **内存与速度深度优化（`engine.py`, `brand.py`, `analyzer.py`）**：
   - 线性转换改为 256/4096 查表 LUT（消除 `np.where(np.power(...))` ~180 MB 瞬时峰值），人脸测光改为逐脸 ROI、皮肤与品牌掩码改 1/2 缩放 + 导向滤波还原，Step 3/4 拆分子函数即时释放中间矩阵，YuNet 改为进程级线程安全单例缓存；
   - 实测 Python 峰值内存腰斩（**621.9 MB → 305.6 MB**，连续 5 张稳态常驻仅 **8.6 MB** 零泄漏）；1920px 端到端 HTTP 实测耗时压至 **585–640 ms**（较 V4.3 提速约 40%）。
3. **独立可部署修图服务原型（`ai-lab/retouch_service/`）**：
   - 架构解耦：`server.py`（零额外重依赖 stdlib `ThreadingHTTPServer`，提供 `GET /health`、`GET /presets`、`POST /v1/retouch`（支持二进制直传 JPEG 与 JSON+Base64 双模式）、`DELETE /v1/sessions/<id>`）、`pipeline.py`（独立适配层，后续升级引擎/加预设不影响外部接口）、`cli.py`、`Dockerfile`（纯 CPU `python:3.12-slim` + `MALLOC_ARENA_MAX=2`）、`requirements.txt`、`THIRD_PARTY_LICENSES.txt`、`README.md`；
   - 端到端集成测试（`ai-lab/retouch_service/test_service.py`）**5/5 全部通过**，CLI 冒烟测试 582 ms QC PASS。

## 实验 14 · 原生 Lightroom `.xmp` 风格引擎（`xmp_preset.py`）+ 企业商务预设 6 款应用对比
基于用户放入工作目录 `Preset_Collaction/【00237】企业商务预设/` 的 25 份 Lightroom `.xmp` 预设，实现通用非生成式 `.xmp` 解析与渲染模块 `ai-lab/retouch_v3/xmp_preset.py`，并全链路接入 `retouch_v3`（Layer 2）与 `retouch_service`（HTTP/CLI 均支持 `--xmp` / `xmp_path` 与 `xmp_strength`）：
1. **核心能力与安全策略**：
   - 自动剥离 RAW 预设里危险的固定 `Exposure2012=+1.0` 覆盖，**仅提取纯风格 DNA**：4 通道 Fritsch-Carlson 单调三次样条点曲线（Master/R/G/B，端点外平截匹配 Lightroom）、分离色调（Split Toning + Balance）、相机三原色校准（3×3 行归一化矩阵保持纯白/中性灰不偏色）及 8 色 HSL（兼容未来任意新 `.xmp`）；
   - 挂载 `.xmp` 时 Layer 1 自动退回纯净光学中性底子（保留自适应曝光、黑位防灰、分肤色匀光与 46% 微磨皮），并叠加肤色/黑位/品牌保护避免预设破坏肤色或把黑展板提灰。
2. **6 款代表商务预设 × 6 个跨活动场景实拍验证（`ai-lab/private/experiment14_xmp/{compare_01..06.jpg,report.html}`）**：
   - 覆盖 MWC vivo（白会议室 `YAO_5413`、蓝墙合影 `YAO_6540`、近景人像 `DZW_4734`、暗光 VIP `YAO_5059`）与 Segovia DJI（室内暖光人像 `CRX_7950`、蓝色舞台 `CRX_7830`）；
   - 1920px 下挂载 `.xmp` 整张端到端耗时约 **748–897 ms**（单次渲染增量约 ~70–145 ms）；
   - 视觉复检 6 款风格区隔清晰无偏色翻车（修复了 2 点曲线插值导致的 `XMP-09` 绿通道下弯问题），尤其 `XMP-01`（清透冷白商务）、`XMP-09`（高级低饱和商务）、`XMP-17`（红润去杂绿）与 `XMP-22`（冷影暖金）极具商业质感，待用户看图挑选心仪款式。
   - **第二轮力度校准 + 6 张全新丰富场景验证（`ai-lab/private/experiment14_xmp/fresh_01..06.jpg`）**：接回 `.xmp` 的相对 `Contrast/Blacks/Whites/Shadows/Highlights` 影调性格并将相机三原色校准与分离色调对齐 Lightroom 真实视觉幅度（×2.5），在全新 6 景（咖啡静物 `YAO_4093`、巨型蓝展厅 `YAO_2282`、木桌会议 `DZW_7419`、双人工作人员 `YAO_3382`、户外棕榈古建 `CRX_7610`、暖光吊灯宴会厅 `CRX_7405`）上实测各款与 V4.4 默认版 `P95 ΔE` 拉开至 **8.7–13.6**，6 种商业性格肉眼一目了然。


### 2026-12-15 (Engine V5.0: 六大商业场景置信度路由 + 兜底安全档 + 暖活肤色去反光 + 合影调平 + 非生成式 LED 屏幕去摩尔纹, Experiment 15)
- **已完成的架构升级（仍保持在 `ai-lab/` 内独立研发，不触碰线上正式站）**：
  - **EXIF 物理测光与六大商业场景置信度路由器（`ai-lab/retouch_v3/analyzer.py` + `retouch_service/pipeline.py`）**：
    - 自动读取相机 JPEG EXIF（`EV_100 = log2(N²/t) - log2(ISO/100)`、`Flash`、`ISO`；剥离 EXIF 时平滑降级不报错），并基于真实 1,269 张样本（Segovia 199 + MWC 1,070）实测分布校准阈值（发现商业展会 85%–100% 白天展台均开补光灯，故将「晚宴闪光灯」严格限定为 `flash=True` + 低环境光 `EV_100 < 6.8` + 暗背景衰减，彻底避免误判白天白展台）；
    - 高置信命中六大商业分支并在 JSON `scene_route` 透明输出理由：`outdoor_sunny`（强控高光+提暗部+白天空防灰）、`outdoor_overcast`（阴天柔暖阳光感 `T=+32..+72` + 暖金微高光）、`indoor_keynote_pr`（发布会亮人暗背：锚定暗背景防噪灰、轻压杂乱背景亮度与饱和度、含 3/4 侧颜演讲者）、`indoor_warm_venue`（金暖宴会/古建厅保留 35%–40% 奢华暖氛围，不再强制冷蓝化）、`indoor_exhibition_booth`（白/蓝/黑红/绿展台自适应）、`indoor_evening_flash`（晚宴暗场闪光灯：压闪光油光、提暗背景、保留 ~45% 暖氛围并回暖闪光冷肤）；
    - **保守置信度兜底规则**：凡跨界、拿不准或特征不足的照片，一律自动回退到唯一统一的默认安全档 `default_clean_adaptive`（干净微清冷环境 + 暖活肤色防死白 + 黑位锚定 + 46% 微磨皮），零硬猜翻车。
  - **冷环境 / 暖活肤色双轨分离 & 局部环境色反光去除（`ai-lab/retouch_v3/engine.py`）**：
    - 彻底解决清冷模式下部分白皙/冷光人脸「发青、死白、没血色」问题：环境降温时皮肤白平衡保护提升至 `0.56`，并在检测人脸核心区建立分肤色健康暖活下限（`b_floor` 托底 + 绿/青展台反光 `a* < 5.5` 强拉回自然红润 + 红展台反光温和回压）；
    - 实测紫色 LED 展台 `YAO_3619` 人脸 `b*` 由 V4.4 的 `1.7`（冷紫死白）回暖至 `5.5`（自然健康肤色），舞台公关照 `CRX_8188` 人脸由 `b*=15.6`（苍白）回正至 `18.2`（通透红润）。
  - **集体合影专项优化（`ai-lab/retouch_v3/crop.py` + `analyzer.py`）**：
    - 当画面识别到 ≥3 位成排主人物（`is_group_photo=True`）时，自动启用 `2A_group_straighten`：结合建筑竖线 + 背景/地面横线 + 前排眼线中位斜率（Theil-Sen），调平门槛收紧至 `0.25°`，同时将左右肩宽与头顶防裁边距加倍，绝不裁切边缘人物；
    - 同步启用「同肤色带集体亮度均衡」：把角落/暗处人物柔和提亮至同肤色带中位水平（绝不把深肤色嘉宾漂白对齐浅肤色）。
  - **非生成式 LED 屏幕去摩尔纹模块（`ai-lab/retouch_v3/screen_moire.py`）**：
    - 100% 非生成式光学信号处理：严格排除前景人物与皮肤（绝不误伤西装条纹/粗花呢外套），基于高特异性平面发光屏交替色度震荡检测实现 **0% 误触发**（12 张非摩尔纹实景 12/12 `applied=False`，检测耗时仅 ~45 ms）；
    - 命中真实彩虹/网格摩尔纹时（实测 `YAO_5587_SEV` 重度彩虹+斜纹 LED 压测：`cov=22.8%`, `FFT=36` 陷波），通过「亮度引导双尺度色度滤波 + 局部 2D FFT 周期尖峰陷波 + 文字梯度保护微幅纹路平滑」大幅消除彩色彩虹波纹与斜网格（色度震荡 `8.30 → 5.04`，实测增量 `+275 ms`），屏幕上 `"Capture the Future"` / `"unesco"` 细小文字 100% 锐利无模糊。
- **Experiment 15 综合验证与微服务回归（`ai-lab/private/experiment15_v5/`）**：
  - 12 张全场景样本（覆盖 6 大路由 + 兜底 + 8 人合影 + 1:1 肤色特写 + 5 组 LED 摩尔纹 1:1 对照）全部 **12/12 QC PASS**，本地 M4 Max 单张 1920px 耗时 **603–1,025 ms**；
  - 独立微服务 `ai-lab/retouch_service/test_service.py` 升级至 **`v5.0`** 并 **5/5 E2E HTTP 集成测试全过**（含 `CRX_7490` 户外木门防蓝回归 `route=default_clean_adaptive, T=0.0, 746 ms`）。
- **V5.1 商业修图力度升级与两档对照（用户反馈「与原图区别偏小」后即时校准）**：
  - 量化对比 7 景发现旧版 V5.0 与原图平均色差仅 `ΔE 2.3–4.5`（中间调偏保守、暗部未充分打开、非肤色自然饱和度与清晰度过轻）；
  - 新增主力度旋钮 `intensity`（默认 `1.0` 商业标准档 / `1.35` 商业强质感档，同时开放至微服务 `RetouchRequestOptions`），抬升通透亮度与白展台空间、拉开暗部与中调立体对比（`Contrast 13–15`、`Clarity 12–14`、`Vibrance 13–20` 保护肤色仅提环境色彩）、提高人脸亮透目标 `+3–4 L*` 并微磨皮至 `54%`；
  - 新生成 3 张四列对比图（`exp15_v51_punch_part1.jpg`、`exp15_v51_punch_part2.jpg`、`exp15_v51_punch_faces_1to1.jpg`），`ORIG → V5.1` 视觉改变幅度跃升至 `ΔE 5.5–11.1`（对齐商业人工成片量级），`test_service.py` 5/5 全过（`QC=true`）。
- **V5.1.2 户外人像「亮度-色度解耦补光」修复（彻底解决晴天/室外提亮后人脸发黄发橙）**：
  - 根因定位：在线性 RGB 空间对暗面/人脸提亮 `ΔEV`（如 `+0.9 EV`）时，CIE LAB 色度 `a*, b*` 会按 $2^{\Delta EV / 3}$ 同步膨胀约 `1.23–1.26×`，加上暖高光 `highlight_warm` 此前未排除皮肤蒙版，导致晴天/室外人脸提亮后泛黄泛红（`a*` 从 `19→24.3`、`b*` 从 `11.3→14.3`）；
  - 光学修复（`engine.py` + `analyzer.py`）：① 暖调色温偏移对皮肤保护升至 `0.72` 且暖高光严格排除 `skin_protect_mask`；② 室内外暖景人脸新增 **线性提亮色度膨胀逆补偿**（按 $1 / 2^{\Delta EV / 3}$ 抵消补光带来的虚假橙黄增饱，同时保留冷光 `b_floor` 托底确保紫灯展台 `YAO_3619` 不发青）；
  - 实测 4 张户外真实人像（`exp15_outdoor_clean_skin.jpg`、`exp15_outdoor_clean_faces_1to1.jpg`）：`CRX_7661` 人脸提亮 `L* 48.4→68.9` 而 `a*` 稳稳锁在 `19.0→19.0`、`b* 11.3→12.3`；`CRX_7608` 人脸 `b*` 由之前 `17.1` 回正至 `14.5`、`a*` 由 `21.6→18.2`，`YAO_3619` 紫灯暖活肤色（`b* 3.2→5.0`）与 `test_service.py` 5/5 回归全部保持通过。


### 2026-12-15 (Experiment 16: Snapflare 完整实时工作流原型打通 — 相机连拍 → 剔闭眼/连拍优选 → V5.1.2 自动修图 + 场景同步 → 水印客户直看)
- **独立链路模块（严格位于 `ai-lab/realtime_pipeline/`，未触碰正式线上站点，100% 保留原图）**：
  - [quality_cull.py](file:///Users/yuki/filmstein_album/ai-lab/realtime_pipeline/quality_cull.py)：复用现有 MediaPipe `scripts/blink/face_landmarker.task`（Apache-2.0），并新增 **YuNet 引导的群像人脸放大补扫**（让 8–20 人远景大合影中每位嘉宾的闭眼与锐度均能精准检出），同步输出可解释综合分（`45%` 睁眼清晰度 + `30%` 组内相对对焦锐度 + `15%` 微笑/自然表情 + `10%` 曝光安全），严格忽略背景极小路人防误杀；
  - `BurstCullerSession` 流式连拍聚簇与防链式粘连机制（`max_gap_sec=2.5s`、`max_burst_span_sec=5.5s`、`max_burst_size=7`、与首帧锚点视觉相似度 `>= 0.85`）：把连续仪式动作自然拆分成独立精彩瞬间，每组自动剔除 `CULLED_BLINK` / `CULLED_BLUR` / `CULLED_DUPLICATE`，仅把优胜 1 张（`SELECTED_BEST`）送入精修（若整组全闭眼则触发安全兜底 `SELECTED_BEST_FALLBACK` 并标黄提醒）；
  - [runner.py](file:///Users/yuki/filmstein_album/ai-lab/realtime_pipeline/runner.py) 与 [demo_mwc_live.py](file:///Users/yuki/filmstein_album/ai-lab/realtime_pipeline/demo_mwc_live.py)：串联 Stage 1/2 优选 → Stage 3 `RetouchEngineAdapter`（V5.1.2 + `SceneSyncSession` 仅处理优胜张）→ Stage 4 实时预览水印 + 客户相册输出；顺手收紧了 `crop.py` 合影纯水平线调平防斜视角误旋保护（修复 `DZW_5515` 透视地毯线 `+2.14°` 误旋）。
- **MWC vivo 35 张真实连续相机卡原片端到端实测（`ai-lab/private/experiment16_realtime_e2e/`）**：
  - 实测样本：签约仪式 23 张连续原片（`YAO_5573..5598`）+ 8 人大合影 7 张连拍（`DZW_5515..5521`）+ 3 人合影 5 张连拍（`DZW_6111..6115`）；
  - **端到端指标**：35 张原图 → 自动聚成 **11 组独立瞬间** → 剔除 **3 张真闭眼 + 21 张连拍重复** → 交付 **11 张客户精修预览（11/11 `QC=True`）**，**节省 68.6% 修图算力**；
  - **实测耗时（M4 Max 本地纯 CPU，含移动硬盘读原图）**：Stage 1/2 质检挑图均值 **80.1 ms/张**，Stage 3 V5.1.2 修图+场景同步+水印均值 **921.6 ms/优胜张**，35 张整套端到端总耗时 **20.60 秒**（平均每张进图仅 0.59 秒）；
  - **人工盲选一致性亮点**：在 8 人合影 6 连拍（`DZW_5516..5521`）中自动选出的优胜张 `DZW_5520` 与 MWC 现场人工修图师挑出的成片完全一致；在签约连拍 Burst #2 中精准抓出同一位高管闭眼帧 `YAO_5582`（`Eyes=6`）并选出睁眼微笑帧 `YAO_5584`（`Eyes=68`），整组签约 6 个输出瞬间均实现 `synced_to_anchor` 零色温闪烁。


### 2026-12-15 (方案 A 网页接入完成：Snapflare 本地网页端正式打通 AI 自动修图 V5.1.2 + 连拍剔闭眼优选，未提交/未推送线上)
- **后端解耦架构（Next.js + 本地独立 Python AI 微服务 `http://127.0.0.1:8787`，零数据库结构迁移、零新增定时轮询）**：
  - [ai-lab/retouch_service/server.py](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/server.py)：新增 `POST /v1/cull-batch` 端点（懒加载 MediaPipe + YuNet 群像放大补扫连拍优选器），与 `POST /v1/retouch` 共用同一个轻量纯 CPU 服务；[test_service.py](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/test_service.py) 升级至 **6/6 E2E 全过**；
  - [src/lib/aiRetouch.ts](file:///Users/yuki/filmstein_album/src/lib/aiRetouch.ts)：完整服务端编排——始终读取初始原图 `v1` 送修、生成新版本 `display` / `thumb` / 水印 `client_preview` 写入 R2 与 `photo_files`（原图 100% 永不覆盖，支持一键无损还原 `revertPhotoAiRetouch`）、写入透明 `metadata.ai_retouch` 与 `metadata.ai_cull`、刷新 `invalidateProjectReadCaches`；
  - [app/api/projects/[id]/ai-retouch/route.ts](file:///Users/yuki/filmstein_album/app/api/projects/[id]/ai-retouch/route.ts)：鉴权保护的项目级管理接口（`GET` 状态统计；`POST` 支持 `save_config` / `retouch_photos` / `revert_photos` / `cull_and_retouch` / `restore_culled`）；
  - [app/api/upload/route.ts](file:///Users/yuki/filmstein_album/app/api/upload/route.ts) & [src/lib/uploadDirect.ts](file:///Users/yuki/filmstein_album/src/lib/uploadDirect.ts)：接入非阻塞 `triggerAutoRetouchOnUpload` 钩子（仅当项目显式开启 `enabled && auto_on_upload` 且非访客二维码上传时自动后台修图，绝不阻塞上传）。
- **摄影师后台 UI & 客户可见规则**：
  - [src/components/AiRetouchPanel.tsx](file:///Users/yuki/filmstein_album/src/components/AiRetouchPanel.tsx)（挂载在 [ProjectDetailView.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectDetailView.tsx) 闭眼检测按钮旁）：支持项目级开关、新上传自动修图开关、力度档位（商业标准 `1.0` / 商业强质感 `1.35`）、2A 调平 & LED 去摩尔纹开关、一键「连拍剔闭眼优选 + AI 精修」、仅批量精修、批量还原原图，以及「已隐藏闭眼/重复」复核抽屉（支持一键恢复发布或单张补修）；
  - [src/components/PhotoCard.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoCard.tsx)：仅摄影师后台显示 `AI 精修` / `连拍优选` / `剔除·闭眼` / `剔除·重复` 徽章，被剔除图自动设为未发布（客户相册不可见，摄影师 100% 保留原图）；
  - [src/components/PhotoPreviewModal.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoPreviewModal.tsx)：大图预览新增「对比原图 / 看精修图」一键切换与单张「AI 修图 / 还原原图」快捷操作。
- **验证通过**：`npx tsc --noEmit` 0 报错，`npm test` **46/46 全过**（含新增 [tests/aiRetouch.test.mts](file:///Users/yuki/filmstein_album/tests/aiRetouch.test.mts)），Python 微服务 `test_service.py` **6/6 全过**。

### 2026-12-15 (正式推送上线准备完成：Linux Python 裸机部署包 + iOS 端对接接口与文档 + 生产构建验证通过)
- **可独立部署的 Python 引擎包（零第三方付费 API，纯自托管 CPU）**：
  - 将 MIT 商用许可的 `yunet.onnx`（227 KB）纳入仓库追踪：[ai-lab/retouch_service/models/yunet.onnx](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/models/yunet.onnx)，与现有 Apache-2.0 `scripts/blink/face_landmarker.task`（3.6 MB）一起实现开箱即用；
  - 新增自托管 Linux 一键部署脚本与守护进程模板：[ai-lab/retouch_service/deploy/install_linux.sh](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/deploy/install_linux.sh)（将 Python venv 安装在仓库外部 `/opt/snapflare-retouch-venv`，避免 Next.js 16 打包扫描符号链接）与 [ai-lab/retouch_service/deploy/snapflare-retouch.service](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/deploy/snapflare-retouch.service)（仅监听 `127.0.0.1:8787`，内存上限 `1500M`）。
- **iOS App 端原生无缝对接**：
  - 复用 `requireAdminApiAuth`（天然兼容 iOS 180 天长效 `Authorization: Bearer <token>`），iOS 端只走正式站 HTTPS 域名，绝不直连 `8787` 端口；
  - 新增直出单图预览代理 [app/api/ai/retouch/preview/route.ts](file:///Users/yuki/filmstein_album/app/api/ai/retouch/preview/route.ts)（不写库、不改 R2）与可直接发给 iOS 开发同学的接口交付文档 [docs/ios-ai-retouch-api.md](file:///Users/yuki/filmstein_album/docs/ios-ai-retouch-api.md)。
- **打包安全与构建验证**：
  - 更新 [.gitignore](file:///Users/yuki/filmstein_album/.gitignore)（隔离 `/Preset_Collaction/` 与 `/supabase/.temp/`）与 [next.config.ts](file:///Users/yuki/filmstein_album/next.config.ts)（`outputFileTracingExcludes` 排除 `ai-lab` 与 `storage`）；
  - 修复历史遗留的 Next.js 16 路由导出校验报错（移除 [app/api/internal/ftp-ingest-sync/route.ts](file:///Users/yuki/filmstein_album/app/api/internal/ftp-ingest-sync/route.ts) 中未被引用的 `export`）；
  - 全量验证通过：`npx tsc --noEmit` 0 报错、`npm test` 46/46、`npx next build --webpack` 37/37 路由全过、Python E2E `test_service.py` 6/6，隐私文件防泄漏审计清零，按用户确认推送 `origin/main` 触发线上自动部署。

### 2026-12-15 工作台手动批量修图与筛选

- 去掉手动修图 30 张、筛选 40 张的单次上限。提交全部选片或项目待处理照片后，服务端分批处理，单张大图预览仍同步返回。
- 手动批次记录提交时的参数、文件版本和任务进度，与自动上传共用单实例队列。进度保存在 `storage/photo-jobs`，依赖常驻 Node 进程与持久化磁盘。服务离线时等待恢复，其他处理错误最多重试三次。
- 工作台中、英、德三语面板显示已处理数量与跳过、失败计数。接口说明见 `docs/ios-ai-retouch-api.md`。
- 按用户要求，本次未运行验证。

### 2026-12-15 (确定 Mac M4 Max 本地跑引擎 + 线上跨机远程密钥校验)
- 用户明确架构分工：**AI 修图与连拍优选引擎留在 Mac M4 Max 本地运行**，线上只部署与 Git 同步的网页改动（已按要求清理本地未提交的 `ops/` 与 Linux 独立 worker 部署限制脚本）。
- **跨机安全调用支持（`SNAPFLARE_RETOUCH_SECRET`）**：
  - [ai-lab/retouch_service/server.py](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/server.py)：支持环境变量 `SNAPFLARE_RETOUCH_SECRET`（使用 `hmac.compare_digest` 校验 `X-Snapflare-Retouch-Secret` 或 `Authorization: Bearer`；未设置时仅本地开发免鉴权）；
  - [src/lib/aiRetouch.ts](file:///Users/yuki/filmstein_album/src/lib/aiRetouch.ts)、[src/lib/aiRetouchConfig.ts](file:///Users/yuki/filmstein_album/src/lib/aiRetouchConfig.ts) 与 [app/api/ai/retouch/preview/route.ts](file:///Users/yuki/filmstein_album/app/api/ai/retouch/preview/route.ts)：所有上游 `/health`、`/v1/retouch`、`/v1/cull-batch` 请求自动附带 `X-Snapflare-Retouch-Secret`，健康检查超时放宽至 `3.5s` 以适配跨区加密隧道；
  - 新增 Mac 双击一键启动脚本 [ai-lab/retouch_service/start_mac_engine.command](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/start_mac_engine.command)（自动加载仓库外的 `~/.snapflare-retouch.env`，确保密钥永不入库）。
- **验证通过**：`npx tsc --noEmit` 0 报错、`npm test` **65/65 全过**、Python E2E `test_service.py` **7/7 全过**（含 `401` 拦截与密钥放行测试）、`npx next build --webpack` 通过。

### 2026-12-15 (方案 B 落地：零隧道「云端派单 + Mac 终端主动出站拉活」+ 网页端一键生成/重置密钥)
- **彻底去除公网 IP / 内网穿透需求**：改为 Mac Terminal 仅发起出站 HTTPS 请求拉取云端队列、经 R2 5 分钟短效签名直链下载原图（不经 1 GB 源站流量/内存）、Mac 本地跑 V5.1.2 修图与连拍优选后回传 1920px 精修图与筛选结果。
- **服务端密钥管理与派单 API（零数据库迁移、空闲 0 次 Supabase 查询）**：
  - [src/lib/retouchWorkerStore.ts](file:///Users/yuki/filmstein_album/src/lib/retouchWorkerStore.ts)：仅落盘密钥 SHA-256 哈希于持久目录 `storage/photo-jobs/worker-auth.json`（权限 `0600`），内存维护 35s 在线心跳与 4 分钟批次租约防重复领活；
  - [app/api/admin/retouch-worker-key/route.ts](file:///Users/yuki/filmstein_album/app/api/admin/retouch-worker-key/route.ts)：管理员一键查看状态 / 生成或重置 `sfwk_...` 密钥 / 吊销密钥；
  - [app/api/retouch-worker/claim/route.ts](file:///Users/yuki/filmstein_album/app/api/retouch-worker/claim/route.ts)、[app/api/retouch-worker/complete/route.ts](file:///Users/yuki/filmstein_album/app/api/retouch-worker/complete/route.ts)、[app/api/retouch-worker/file/route.ts](file:///Users/yuki/filmstein_album/app/api/retouch-worker/file/route.ts)：安全派单、R2 直链签发、精修结果回传入库（自动生成 `thumb` + 水印 `client_preview` 并 100% 保留 `v1` 原图）。
- **网页后台与 Mac 终端脚本**：
  - [src/components/AiRetouchPanel.tsx](file:///Users/yuki/filmstein_album/src/components/AiRetouchPanel.tsx) 新增「连接 Mac 引擎」页签（实时在线状态、一键复制访问地址、一键生成/重置/吊销密钥、一键复制 Mac 终端启动命令）；
  - [ai-lab/retouch_service/worker.py](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/worker.py) & [start_mac_worker.command](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/start_mac_worker.command)：支持 `--server` / `--key` 传参或交互式输入（可选保存至仓库外 `~/.snapflare-worker.env` 权限 `600`），断网自动退避重连。
- **全量验证通过**：`npx tsc --noEmit` 0 报错、`npm test` **67/67 全过**（含 [tests/retouchWorkerStore.test.mts](file:///Users/yuki/filmstein_album/tests/retouchWorkerStore.test.mts)）、Python Pull Worker E2E [test_worker.py](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/test_worker.py) 通过、`npx next build --webpack` 通过。已推送至 `origin/main`（`c578736` + 队列残留状态修复 `a0e1398`）。

### 2026-12-16 (封面图自动压缩为 500 × 500 px + 支持自定义相册内部照片为封面)
- **统一封面压缩管线（[src/lib/projectCover.ts](file:///Users/yuki/filmstein_album/src/lib/projectCover.ts)）**：
  - 无论本地上传原图（放宽至 25 MB）还是选取相册内部照片，均经 `sharp` 自动按 EXIF 旋转校正、智能聚焦（`attention`）居中裁切为标准 `500 × 500 px` 高质量 JPEG（确保 `≤ 1 MB`）。
- **后端接口升级（[app/api/projects/[id]/assets/route.ts](file:///Users/yuki/filmstein_album/app/api/projects/[id]/assets/route.ts)）**：
  - 补全项目级管理权限校验与 `invalidateProjectReadCaches`；
  - 新增 JSON 模式 `{ assetType: "cover", photoId }`，直接读取相册内对应照片的最新展示/原图版本压缩并写入 `projects/{id}/assets/cover.jpg`，同步更新 `project_assets.cover`（记录 `source_photo_id`）与 `cover_url`。
- **双入口前端交互（支持中/英/德三语）**：
  - [ProjectEditDialog.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectEditDialog.tsx)：封面设置区新增「从相册选择」按钮，展开相册缩略图网格与文件名搜索，一键选中压缩为封面；
  - [PhotoPreviewModal.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoPreviewModal.tsx)：摄影师大图预览顶部新增「设为封面」快捷按钮，看图时一键设为相册封面。
- **验证通过**：`npx tsc --noEmit` 0 报错、`npm test` **68/68 全过**（含 [tests/projectCover.test.mts](file:///Users/yuki/filmstein_album/tests/projectCover.test.mts)）、`npx next build --webpack` 通过。未擅自提交/推送。


### 2026-12-16（UX/UI 交互体系全面重设计 — `ui-ux-pro-max`）
- **设计规范沉淀**：建立 [design-system/snapflare/MASTER.md](file:///Users/yuki/filmstein_album/design-system/snapflare/MASTER.md)，确立「摄影师明亮中性工作台 + 纯黑暗房看图器 + 内容优先客户画廊」双场景交互体系。
- **全局交互底座**：
  - 新增 [ToastProvider.tsx](file:///Users/yuki/filmstein_album/src/components/ui/ToastProvider.tsx) 并接入 [app/layout.tsx](file:///Users/yuki/filmstein_album/app/layout.tsx)，支持成功/提示/报错轻提示与可逆操作 **「撤销 Undo」**；
  - 新增 [ConfirmDialog.tsx](file:///Users/yuki/filmstein_album/src/components/ui/ConfirmDialog.tsx)（原生 `<dialog>` + ESC 关闭 + 焦点管理），彻底替代 [ProjectDetailView.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectDetailView.tsx)、[ProjectsHomePage.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectsHomePage.tsx)、[PhotoPreviewModal.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoPreviewModal.tsx)、[ClientGallery.tsx](file:///Users/yuki/filmstein_album/src/components/ClientGallery.tsx) 中的全部 `alert()` / `window.confirm()`；
  - 在 [app/globals.css](file:///Users/yuki/filmstein_album/app/globals.css) 中新增 GPU 合成微动效（入场 180ms / 退场 130ms，完整遵守 `prefers-reduced-motion`）与骨架屏 `.sf-skeleton`。
- **摄影师工作台重设计**（[ProjectDetailView.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectDetailView.tsx)、[AiRetouchPanel.tsx](file:///Users/yuki/filmstein_album/src/components/AiRetouchPanel.tsx)、[ProjectsHomePage.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectsHomePage.tsx)）：
  - **可逆操作 Undo**：批量/单张发布、取消发布、移动相册均提供即时 Toast + 一键 **Undo** 撤销；
  - **AI 入口收敛 + 批量直达**：工具栏统一为单一主入口 `Retouch & cull`（显示当前选中张数徽标），旧版 `BlinkPanel` 收纳进筛选工具区；底部浮动批量操作栏重构为紧凑 Dock，新增 **「AI 修选中照片」** 直达按钮与「更多」折叠菜单（下载 / 导出 XMP / 删除）；
  - **Active Filter Chips**：搜索、色标、客户标记、星级、版本筛选收起后仍以可点击 × 的胶囊显示；
  - **侧边栏语义分组**（工作区 / 运营工具 / 相册）与**骨架屏加载**。
- **摄影师看图器升级**（[PhotoPreviewModal.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoPreviewModal.tsx)）：
  - 支持 Lightroom 风格 **按住 `\` 瞬时对比原图**、**`S` 左右拖拽卷帘分屏对比**（鼠标 + 触屏指针拖拽）、**双击 / `Z` 100% 细节查焦**、**`P` 发布/撤回**、**`I` 照片详情**、**`?` 快捷键速查浮层**；移除管理模式无功能空心按钮，补全中/英/德 i18n。
- **项目设置面板重构**（[ProjectEditDialog.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectEditDialog.tsx)）：
  - 将 1600+ 行单页长滚动弹窗拆分为**左侧分栏导航（移动端顶部横滑标签）**：基本信息 / 访问与发布 / 封面与品牌 / 水印 / FTP 即拍即传 / 存储维护；明确标注「上传即刻生效」与「需点击保存」区别，支持 ESC 与点击遮罩关闭。
- **客户交付画廊精修**（[ClientGallery.tsx](file:///Users/yuki/filmstein_album/src/components/ClientGallery.tsx)）：
  - 移动端 44px 触控热区、毛玻璃粘性工具栏、新图到达悬浮胶囊动效、加载骨架屏与收藏轻提示。
- **多语言与验证**：补全 [i18n/zh.json](file:///Users/yuki/filmstein_album/i18n/zh.json) 与 [i18n/de.json](file:///Users/yuki/filmstein_album/i18n/de.json)（+65 条翻译），新增 [tests/uxHelpers.test.mts](file:///Users/yuki/filmstein_album/tests/uxHelpers.test.mts)；`npx tsc --noEmit` 0 报错、`npm test` **73/73 全过**、`npx next build --webpack` **46/46 页面通过**，零新增 npm 依赖、零新增后台轮询。


### 2026-12-16（修复 Mac Worker 拉取 `local` 原图 404 + `/api/upload` 原图全面直传 R2）
- **404 根因与修复**（[aiRetouch.ts](file:///Users/yuki/filmstein_album/src/lib/aiRetouch.ts)、[aiRetouchConfig.ts](file:///Users/yuki/filmstein_album/src/lib/aiRetouchConfig.ts)、[automaticRetouch.ts](file:///Users/yuki/filmstein_album/src/lib/automaticRetouch.ts)）：
  - `resolveOriginalDownloadForWorker` 不再把 `storage_provider === 'local'` 的本地文件路径误交给 `resolvePhotoPublicUrl`（避免拼出 `https://photo.filmstein.com/opt/...` 导致 404）；
  - 对已有历史 `local` 原图支持多目录候选映射 + `/api/retouch-worker/file` 鉴权读取，若本地文件不存在则无缝回退拉取同版本 R2 `display` 高清图；
  - 新增 `getCandidateLocalPaths` 单元测试（[tests/aiRetouch.test.mts](file:///Users/yuki/filmstein_album/tests/aiRetouch.test.mts)）。
- **上传接口去本地盘、全量直传 R2**（[app/api/upload/route.ts](file:///Users/yuki/filmstein_album/app/api/upload/route.ts)）：
  - 与网页直传（[uploadDirect.ts](file:///Users/yuki/filmstein_album/src/lib/uploadDirect.ts)）保持完全一致：`original`、`thumb`、`display` 全部直接上传 Cloudflare R2（`${projectId}/${photoId}/original/...`），不再写入 VPS 本地磁盘，避免 1 GB VPS 占盘或发版切 release 目录丢原图，iOS / PC Remote / FTP 均无需改动即可生效。


### 2026-12-16（Mac Worker 精修图直传 R2 暂存，彻底消除 Nginx 413 限制）
- **根因**：线上 Nginx 默认 `client_max_body_size = 1m`，多张 1920px 精修图转 Base64 放进 `/api/retouch-worker/complete` JSON 时会超过 1 MB 触发 HTTP 413。
- **架构升级**（[aiRetouch.ts](file:///Users/yuki/filmstein_album/src/lib/aiRetouch.ts)、[automaticRetouch.ts](file:///Users/yuki/filmstein_album/src/lib/automaticRetouch.ts)、[worker.py](file:///Users/yuki/filmstein_album/ai-lab/retouch_service/worker.py)）：
  - `/claim` 下发任务时为每张待修照片签发 10 分钟有效的 R2 预签名 `PUT` 地址（`_retouch-worker-staging/{projectId}/{photoId}/{leaseId}.jpg`）；
  - Mac Worker 修完图后直接 `PUT` 原始 JPEG 到 Cloudflare R2，随后仅向 `/complete` 回传 < 2 KB 的 JSON 元数据（`staged_object_key` + 质检指标 + 筛选结果），彻底绕开 Nginx 1 MB 限制与 1 GB VPS 上传带宽；
  - 服务端入库校验 `staged_object_key` 严格归属当前 `projectId/photoId` 前缀，落库后自动清理 R2 暂存对象；同时修复 `persistRetouchedPhotoResult` 查询 `projects` 字段为 `id, project_assets, visual_settings` 以确保水印配置正确生效。


### 2026-12-16（Web 测试报告 P0 下载修复 + P1-A 选片体验升级）
- **P0 严格按版本无水印下载修复**（[download/route.ts](file:///Users/yuki/filmstein_album/app/api/photos/[id]/download/route.ts)、[photoDownloadVariant.ts](file:///Users/yuki/filmstein_album/src/lib/photoDownloadVariant.ts)、[PhotoPreviewModal.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoPreviewModal.tsx)、[PhotoCard.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoCard.tsx)）：
  - 管理员后台下载改为 `requireAdminApiAuth` + 项目权限校验后直读 R2/存储，彻底绕开强制要求已发布且打水印的 `client-render`（修复 `variant=current` 403 与 `variant=original` 502）；
  - 严格按请求版本返回（`original` → 仅 `v1 original`；`current` → 仅最新版 `display`；`retouched-original` → 仅 `v2+ original`），缺失直接明确 404，绝不悄悄回退另一版本；响应头携带 `X-Download-Resolved-Version / Branch / File-Id / Watermarked`，文件名带版本区分避免互相覆盖；
  - 前端下载菜单仅在 `retouchedOriginalUrl` 真实存在时才显示「下载精修原图」，AI 精修图清晰展示「下载 AI 精修图」与「下载初始原图」，消除必 404 按钮；客户端 `clientSafe=true` 水印下载保持不变。
- **P1-A 选片体验升级**（[aiCullDisplay.ts](file:///Users/yuki/filmstein_album/src/lib/aiCullDisplay.ts)、[PhotoPreviewModal.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoPreviewModal.tsx)、[PhotoCard.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoCard.tsx)、[ProjectDetailView.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectDetailView.tsx)）：
  - **大图 AI 标签同步**：大图左上角与信息抽屉实时展示「闭眼 / 模糊 / 重复 / 本组推荐（含同组张数）」及综合分/睁眼度/清晰度，切图同步更新；
  - **连拍标记去歧义（P1-A）**：区分单张正常拍摄（`single_clean_shot`，不误标连拍优选）与真正连拍胜出（明确标「本组推荐 · N」），不做虚假叠图；
  - **非破坏性 AI 识别筛选**：相册新增「全部 / 连拍优选 / 闭眼 / 重复（+模糊）」胶囊筛选，点闭眼/重复自动切出仅已发布视图、从大图返回完整保留筛选状态，并接入 Active Filter Chips。
- **验证**：补全 `zh.json` / `de.json`，新增 [tests/photoDownloadAndCull.test.mts](file:///Users/yuki/filmstein_album/tests/photoDownloadAndCull.test.mts)。


### 2026-12-16（根治直传上传收尾 401 跳过 AI 入队队列）
- **根因**：`upload_sessions` 上的触发器函数 `public.log_completed_upload()` 使用了 `SECURITY INVOKER`，而 `project_events` / `admin_users` 开启了 RLS 并收回了 `anon/authenticated` 权限。导致任何走 R2 直传（网页/iOS/PC Remote 新接口）的照片在落盘提交后，执行 `status = 'completed'` 时被触发器报 401 打断并跳入 `catch`，直接跳过 `enqueuePhoto(...)` 未进入 AI 挑图与修图队列。
- **修复**：
  - 已在线上 Supabase 应用迁移 [20261216230000_fix_log_completed_upload_security_definer.sql](file:///Users/yuki/filmstein_album/supabase/migrations/20261216230000_fix_log_completed_upload_security_definer.sql)，将 `public.log_completed_upload()` 升级为 `SECURITY DEFINER SET search_path = ''`（立刻生效）；
  - 在 [src/lib/uploadDirect.ts](file:///Users/yuki/filmstein_album/src/lib/uploadDirect.ts#L987-L1005) 对落盘后的 `setUploadSessionStatus` 增加异常兜底，确保已提交照片永远不会因会话日志异常而跳过 AI 入队。


### 2026-12-17（Snapflare Studio 视觉与人机交互全面重构 — 已推送至 GitHub `main`）
- **统一设计系统与原子组件**（[tailwind.config.ts](file:///Users/yuki/filmstein_album/tailwind.config.ts)、[app/globals.css](file:///Users/yuki/filmstein_album/app/globals.css)、[Navbar.tsx](file:///Users/yuki/filmstein_album/src/components/Navbar.tsx)、[ConfirmDialog.tsx](file:///Users/yuki/filmstein_album/src/components/ui/ConfirmDialog.tsx)、[ToastProvider.tsx](file:///Users/yuki/filmstein_album/src/components/ui/ToastProvider.tsx)）：
  - 借鉴 Lovable `snapflare-studio` 干净工程画廊美学，以 OKLCH 通道变量（支持 Tailwind v3 透明度修饰）建立 `gallery-paper` / `gallery-surface` / `gallery-ink` / `gallery-stone` / `gallery-line` / `gallery-night` / `tech-blue` 令牌体系；补全 `shadow-xs`、`shadow-float`、触感按压态、`prefers-reduced-motion` 及 `16px` 移动端表单字号防 iOS 自动缩放；
  - 全面移除后台及弹窗中的原生浏览器 `alert()`（改用深蓝工作室 Toast 与 `ConfirmDialog`），统一全局粘性毛玻璃导航、面包屑、角色标签、Short ID 一键复制与 ESC 关闭。
- **首页与登录/注册对齐**（[app/page.tsx](file:///Users/yuki/filmstein_album/app/page.tsx)、[app/Solutions.tsx](file:///Users/yuki/filmstein_album/app/Solutions.tsx)、[LoginForm.tsx](file:///Users/yuki/filmstein_album/src/components/LoginForm.tsx)）：
  - 重建首页（毛玻璃吸顶顶栏 + Solutions 分组浮层与移动端抽屉、Hero + 3 栏重叠亮点条、14 场景交互式 Showcase、深色 `night-panel` 三步工作流、双栏原生 `<details>` FAQ、Closing CTA），导入 15 张画廊展示图至 `public/landing/gallery/`，完整保留中/英/德三语及真实登录态切换；
  - 重构分屏式 Studio 登录/邀请注册页，保留全部真实校验、隐私同意政策与 `data-testid`。
- **摄影师工作台体验重构**（[ProjectsHomePage.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectsHomePage.tsx)、[ProjectListRow.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectListRow.tsx)、[ProjectDetailView.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectDetailView.tsx)、[PhotoCard.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoCard.tsx)、[PhotoGrid.tsx](file:///Users/yuki/filmstein_album/src/components/PhotoGrid.tsx)、[ProjectOperations.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectOperations.tsx)）：
  - **项目首页**：顶栏实时搜索 + `/` 快捷键、动态汇总数字（`tabular-nums`）、下划线状态标签、网格/列表分段切换、骨架屏、失败 Retry 与可操作空状态；项目卡片升级为 3:2 画廊封面、左上角 Live/Paused/Draft 状态徽标、收藏切换与无阻塞删除确认。
  - **项目相册工作台**：新增桌面端可折叠侧边栏 + 移动端抽屉与遮罩、顶部状态胶囊、`Escape` 快速清空多选、单行工具栏与方向排序图标、深蓝悬浮 `BatchDock`、更宽敞的相册树与管理区；**移除未发布照片卡片上遮挡曝光判断的 `brightness-50` 压暗蒙版**，改为非破坏性角标 + 细边轮廓，让摄影师准确评判曝光与色彩；突出 AI 修图入口及 Mac Worker 在线绿点。
  - **运维页 & 弹窗**：[ProjectOperations.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectOperations.tsx) 接入统一面包屑导航与 KPI 卡片；升级 [ProjectStorageManagementPanel.tsx](file:///Users/yuki/filmstein_album/src/components/ProjectStorageManagementPanel.tsx)（新增「全选三分支」快捷按钮、取消卡住任务二次确认、Toast 反馈）、[ShareModal.tsx](file:///Users/yuki/filmstein_album/src/components/ShareModal.tsx)、[UploadPanel.tsx](file:///Users/yuki/filmstein_album/src/components/UploadPanel.tsx)、[PrintQueuePanel.tsx](file:///Users/yuki/filmstein_album/src/components/PrintQueuePanel.tsx) 与 [PrintClient.tsx](file:///Users/yuki/filmstein_album/app/projects/[id]/print/[photoId]/PrintClient.tsx)。
- **管理员工作台体验重构**（[AdminUsersPage.tsx](file:///Users/yuki/filmstein_album/src/components/AdminUsersPage.tsx)、[AccountDeletionRequestPanel.tsx](file:///Users/yuki/filmstein_album/src/components/AccountDeletionRequestPanel.tsx)）：
  - 新增面包屑导航、4 卡 KPI 概览（`tabular-nums`）、邀请码状态筛选（All/Open/Disabled/Used up）与新生成邀请码高亮横幅（一键复制邀请码与注册链接）；用户表新增实时搜索与状态/角色筛选、Short ID 一键复制，为**停用账号 / 修改角色增加防误触 `ConfirmDialog`**；账户设置页补全完整三语与 Danger Zone 样式。
- **验证（本地生产构建 + 3 轮真实浏览器巡检）**：
  - 补全 [i18n/zh.json](file:///Users/yuki/filmstein_album/i18n/zh.json) 与 [i18n/de.json](file:///Users/yuki/filmstein_album/i18n/de.json)（各 1,162 条）；
  - `npx tsc --noEmit` 0 错误、`npx eslint` 核心重构文件 0 错误、`npm test` **89/89 通过**、`npx next build --webpack` **46/46 路由构建成功**；
  - 在 `http://localhost:3099` 完成 3 轮桌面（`1440×900`）与移动端（`390×844`）浏览器视觉与交互验收，定位并根治了 Tailwind v3 自定义颜色透明度通道及非 5 倍数透明度（`/92` 等）失效问题，最终 `/`、`/login`、`/solutions/global` 全部 PASS（0 控制台错误、0 断图、0 横向溢出）。
- **晨间验收后精修（已合并推送）**：
  - 重构 [app/solutions/global/page.tsx](file:///Users/yuki/filmstein_album/app/solutions/global/page.tsx) 与 [app/design-review/Preview.tsx](file:///Users/yuki/filmstein_album/app/design-review/Preview.tsx)，全面替换为 Lovable `public/landing/gallery/` 原版实拍图并统一为浅色画廊风格；
  - 项目列表改为正方形（`aspect-square`）封面 + 网页端 5 列并排（`lg:grid-cols-5`，移动端 2 列自适应、每页 15 条）；
  - 工作台网格/列表视图支持单击缩略图直接放大预览（保留勾选、`Shift/Cmd` 多选与拖拽防误触）；
  - 相册装修封面（1:1）/ 横幅（16:9）/ 开屏海报（9:16）全部支持**从相册选图**与**中性灰构图弹窗拖动/缩放裁剪**（[AssetCropDialog.tsx](file:///Users/yuki/filmstein_album/src/components/AssetCropDialog.tsx)、[projectCover.ts](file:///Users/yuki/filmstein_album/src/lib/projectCover.ts)、[assets/route.ts](file:///Users/yuki/filmstein_album/app/api/projects/[id]/assets/route.ts)），补齐卡片内绿色更新反馈、弹窗内报错与顶部居中 Toast，新增像素级裁剪单测（`npm test` **91/91 通过**，i18n 各 1,183 条）。
