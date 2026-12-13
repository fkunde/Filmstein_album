# Snapflare 闭眼检测

项目默认关闭。项目所有者或超级管理员在项目详情的「闭眼检测」面板中选择「启用并配对」。复制当前站点地址和一次性显示的设备密钥。设备密钥只适用于该项目，请勿贴进聊天、日志或命令行参数。

## 运行

在已安装本地检测原型的 Mac 双击 scripts/blink/启动云相册检测.command。其他机器先在 scripts/blink 下准备环境，使用 Python 3.13。

```sh
python3.13 -m venv .venv
.venv/bin/python -m pip install -r requirements-blink.txt
curl -fsSL https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task -o face_landmarker.task
echo "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff  face_landmarker.task" | shasum -a 256 -c -
.venv/bin/python worker.py
```

1. 确认 HTTPS 站点，粘贴配对密钥。每次启动都要输入。
2. 选择一个专用的上传原片目录，或者直接回车仅使用 R2。可把本机文件夹拖进终端，包含子目录。保持设备唤醒和终端打开。
3. 正常在后台上传。相册生成展示图后，工作程序按原始文件名查找本机候选，逐个核对 SHA-256。文件内容一致时直接读取本机照片，无需重新下载。文件缺失、校验不符或解码失败时，使用短时签名从 R2 读取该版本展示图。处理异地上传时无需另外操作。
4. 展开检测面板查看两种来源的数量、疑似闭眼和待复核项。点击照片复核人脸框。小脸、遮挡、眯眼可能漏检或误报。未发现闭眼不代表所有人都睁眼。
5. Ctrl+C 暂停。更换密钥会撤销旧密钥。关闭检测会清除本项目检测记录并撤销配对，保留照片。已签发的单图链接最多仍有效 165 秒。

## 数据流和运行条件

- 只处理启用项目中的管理员或 FTP 上传，覆盖存量和新图，排除扫码上传、回收站、上传占位和无 R2 展示图的版本。每台工作程序一次配对一个项目。
- 工作程序不监听端口，不写照片缓存、缩略图或备份。仅在内存处理，单文件上限 100 MiB。只回传当前文件 ID、任务租约、分类、来源和需复核的归一化矩形。浏览器中原有相册预览和原有存储策略不变。
- 每批最多 20 张，最多 4 路同时读图，检测时预取后续图片。每批完成或约一秒后回传已完成项。空闲时每 2 秒领取，持续空闲后每 8 秒领取。设备每 3 分钟核对一次存量。处理超时 3 分钟可重领，最多 3 次，失败可在面板重试。
- 检测不会改变发布、下载、星级、颜色、打印。项目权限沿用现有管理员体系。服务端需要 SUPABASE_SERVICE_ROLE_KEY 和既有 R2_ACCOUNT_ID、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY、R2_BUCKET_NAME、R2_PUBLIC_BASE_URL 或 NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL。项目密钥仅保存 SHA-256 摘要。设备不需要数据库或 R2 密钥。
