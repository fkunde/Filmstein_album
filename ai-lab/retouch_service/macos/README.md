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

## Throughput and resource panel

- **下批领取** (1–12, default 3) is the pure-retouch server lease size. First
  claim uses the legacy 3-item format; subsequent claims negotiate with
  `capabilities.retouchBatchSizeMax`. An unsupported or rejecting backend
  stays at the legacy size for this session.
- **本机精修并发** (1–6, default 4) caps parallel full-resolution originals,
  also bounded by installed RAM (8 GiB per slot). Decode/analyze/render/upload
  can overlap, but scene-sync always runs in original claim order. Burst,
  cull, and mixed work remain serial. OpenCV native threads are bounded when
  parallel. Actual batch size/concurrency is displayed.
- Both dropdowns write an atomic local file with only numeric
  `retouchBatchSize` and `retouchConcurrency`; worker reloads before every
  claim, so adjustment applies to the next batch without interrupting
  active photos. No credential is stored with throughput settings.
- Engine CPU is **100%=one logical core**; RAM is process-tree RSS (shared
  pages may count more than once). Host CPU is **0–100% across all cores**;
  host available memory is an approximate free + inactive/reclaimable
  count. Samples are lightweight Darwin counters every 2 seconds.
- Advertised lease deadlines guard starting new work and R2/control I/O.
  If active rendering exceeds it, the normal backend lease recovery wins.
  Increase local concurrency one step at a time; large images consume RAM.

### Incremental results and prefetch

When the server advertises top-level `capabilities.partialRetouchComplete:true` AND individual `job.partialRetouchComplete:true`, the engine submits pure-retouch results every two seconds or four completed images (whichever is earlier). The remaining tail is flushed immediately. The legacy backend receives the existing complete lease only; culling and mixed bursts remain serial and atomic. At low water the engine may claim one additional bounded batch while the current tail finishes; it does not process a new lease until current scene synchronization completes. Actual concurrency is memory-limited: one slot below 2 GiB free, two below 4 GiB, four below 10 GiB, and at most six when free pages and installed RAM permit. Retries are bounded by the lease; an uncertain partial result halts further claims.
