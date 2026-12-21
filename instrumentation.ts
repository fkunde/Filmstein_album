export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    if (process.env.NODE_ENV === "production") {
      const { startDirectUploadRecovery } = await import("./src/lib/uploadDirect");
      startDirectUploadRecovery();
    }
    const { startBlink } = await import("./src/lib/automaticBlink");
    startBlink();
    const { startPhotoQueue } = await import("./src/lib/automaticRetouch");
    startPhotoQueue();
    if (process.env.NODE_ENV === "production" && process.env.FTP_INGEST_INTERNAL_TOKEN && !process.env.VERCEL) {
      const { ensureFtpIngestAutoSync } = await import("./src/lib/ftpIngestScheduler");
      const port = process.env.PORT || process.env.NEXT_PORT || "3000";
      ensureFtpIngestAutoSync(`http://127.0.0.1:${port}`);
    }
  }
}
