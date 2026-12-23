# Snapflare Engine for macOS (local standalone launcher)

Apple Silicon Mac, macOS 15+ and existing Homebrew Python 3.11. Build from the
same verified source revision as the r2-v2 backend:

```bash
bash ai-lab/retouch_service/macos/install_runtime.sh
bash ai-lab/retouch_service/macos/build_app.sh
```

The installer creates an isolated Python environment and verifies the known
SHA-256 of Face Landmarker before installing it; neither installation nor
offline self-check connects to the album server. The tested exact dependency
versions are in `requirements-mac.lock.txt` (the MediaPipe distribution has
its own OpenCV contrib dependency). No cloud keys, private photographs,
models beyond the checked public YuNet and Landmarker, or runtime are put in
Git. The native app is locally ad-hoc signed; it is not an Apple Store or
notarized distribution. For this Mac the installed paths are:

* `~/Applications/Snapflare Engine.app` — GUI and versioned engine source.
* `~/Library/Application Support/Snapflare Engine/runtime` — isolated Python.
* `~/Library/Application Support/Snapflare Engine/models` — Landmarker.

Build refuses overwrite of an existing app; supply a different destination
as argv 1, for example an adjacent versioned app. Runtime and models remain
independent from source checkout changes. The app is for this local Mac,
not yet a fully portable distribution to another Mac.

## Operator usage

1. Open the app; opening alone never runs a job or sends network requests.
2. Run **离线自检** to smoke-test models and real synthetic-image processing.
3. In the Snapflare web admin generate a **Worker Key** (not an R2/DB login).
   Enter the HTTPS origin and paste the key using **粘贴密钥** or Command-V in the secure field. Optional macOS Keychain saving
   is scoped to the entered server, and the key is never on command-line
   arguments or in the on-screen log. A saved key can be reused with the
   field empty. **忘记已保存的密钥** clears only the local Keychain entry.
4. Click **启动引擎** to begin consuming queued tasks. The server may immediately
   assign previously queued tasks; inspect the queue first. The worker uses
   the authenticated outbound control API and direct signed R2 GET/PUT.
5. The stop button and window-close action request SIGTERM. A currently claimed
   batch is permitted to complete before exiting, with no further claims.
   No force-quit is necessary in routine operation. Unexpected disconnects
   still use the server's lease expiry and recovery. Connection, errors,
   task progress and completion counts appear as bounded local session logs.

No installer invokes `--once` (which can claim a real job); the offline
self-check contains no API call. GUI functionality and claim behavior use the
same committed worker; live credentials and a synthetic authorized cloud
album are a separate end-to-end test requiring explicit Start.
