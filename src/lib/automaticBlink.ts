import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { r2 } from "./r2/client";
import { supabase, hasSupabaseServiceRoleKey } from "./supabase/server";
import { configured, displayKey, readBatch, type Claim } from "./blink";
import { blinkDb } from "./blinkDb";
import { rememberBlink } from "./enqueueBlink";

type Service = { ready: boolean; prefix: string; wake: () => void };
const runtime = globalThis as typeof globalThis & { snapflareBlink?: Service };
const cdn = "https://photo.filmstein.com";

async function imageUrl(job: Claim) {
  const bucket = configured() ? process.env.R2_BUCKET_NAME! : "filmstein";
  const key = displayKey(job, bucket, [
    cdn,
    process.env.R2_PUBLIC_BASE_URL || "",
    process.env.NEXT_PUBLIC_PHOTO_PUBLIC_BASE_URL || "",
  ]);
  if (!key) return null;
  if (configured())
    return getSignedUrl(
      r2,
      new GetObjectCommand({ Bucket: bucket, Key: key }),
      { expiresIn: 90 },
    );
  return cdn + "/" + key.split("/").map(encodeURIComponent).join("/");
}

function serverPrefix() {
  const dir = join(process.cwd(), "storage");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "auto-blink-id");
  try {
    writeFileSync(path, randomUUID(), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const id = readFileSync(path, "utf8").trim();
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid server id");
  return "auto:" + id + ":";
}

// Hosts without a service role use the same signed commands as the project API.
// Keep the private job references outside public/ so they survive a restart.
const registry = join(process.cwd(), "storage", "auto-blink");
const projectPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export async function enableAutomatic(id: string, hash: string) {
  if (!projectPattern.test(id)) return false;
  if (hasSupabaseServiceRoleKey) return blinkDb({ action: "pair", id, hash });
  mkdirSync(registry, { recursive: true, mode: 0o700 });
  const file = join(registry, id + "." + hash.split(":").at(-1));
  const pending = join(registry, "pending-" + randomUUID());
  writeFileSync(pending, hash, { mode: 0o600, flag: "wx" });
  try {
    const paired = await blinkDb({ action: "pair", id, hash });
    renameSync(pending, file);
    return paired;
  } catch (error) {
    unlinkSync(pending);
    throw error;
  }
}

async function projects(prefix: string) {
  if (hasSupabaseServiceRoleKey) {
    const { data, error } = await supabase
      .from("blink_projects")
      .select("project_id,token_hash")
      .like("token_hash", prefix + "%");
    if (error) throw error;
    return (data ?? []).map((row) => ({ ...row, reference: "" }));
  }
  if (!existsSync(registry)) return [];
  return readdirSync(registry).flatMap((name) => {
    const [project_id, suffix] = name.split(".");
    if (!projectPattern.test(project_id) || !/^[a-f0-9]{64}$/.test(suffix))
      return [];
    const reference = join(registry, name);
    const token_hash = readFileSync(reference, "utf8");
    return token_hash === prefix + suffix
      ? [{ project_id, token_hash, reference }]
      : [];
  });
}

export function startBlink() {
  if (runtime.snapflareBlink) return runtime.snapflareBlink;
  const root = join(process.cwd(), "scripts", "blink");
  const python = join(root, ".venv", "bin", "python");
  if (!existsSync(python) || !existsSync(join(root, "face_landmarker.task")))
    return;
  let prefix: string;
  try {
    prefix = serverPrefix();
  } catch {
    return;
  }
  const service: Service = { ready: false, prefix, wake: () => {} };
  runtime.snapflareBlink = service;

  function launch() {
    const child = spawn(python, ["background.py"], {
      cwd: root,
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        OMP_NUM_THREADS: "1",
      },
    });
    let timer: NodeJS.Timeout;
    let timeout = setTimeout(() => child.kill(), 45000);
    let stopped = false,
      busy = false,
      again = false;
    let receive: ((line: string) => void) | undefined;
    const lines = createInterface({ input: child.stdout });
    const close = () => {
      if (stopped) return;
      stopped = true;
      service.ready = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      receive?.("");
      child.kill();
      setTimeout(launch, 30000).unref();
    };
    child.once("error", close);
    child.once("close", close);
    child.stdin.on("error", close);
    lines.on("line", (line) => {
      clearTimeout(timeout);
      if (line === "ready") {
        service.ready = true;
        service.wake();
        return;
      }
      receive?.(line);
      receive = undefined;
    });
    async function detect(job: Claim) {
      const url = await imageUrl(job);
      if (stopped) throw Error();
      const line = url
        ? await new Promise<string>((resolve) => {
            receive = resolve;
            timeout = setTimeout(close, 45000);
            child.stdin.write(
              JSON.stringify({ url, sha: job.display_sha }) + "\n",
            );
          })
        : "";
      const result = line ? JSON.parse(line) : { state: "failed", boxes: [] };
      return { ...result, file: job.file_id, lease: job.lease, source: "r2" };
    }
    async function poll() {
      if (stopped || busy) return;
      busy = true;
      let delay = 20000;
      try {
        for (const row of await projects(prefix)) {
          if (stopped) return;
          rememberBlink(row.project_id, true);
          delay = Math.min(delay, 7000);
          const hash = row.token_hash;
          const jobs = await blinkDb({ action: "claim", hash, limit: 3 });
          if (jobs === null && row.reference) unlinkSync(row.reference);
          for (const job of (jobs ?? []) as Claim[]) {
            if (stopped || job.project_id !== row.project_id) return;
            const items = readBatch([await detect(job)]);
            if (!items) throw Error();
            const accepted = await blinkDb({ action: "finish", hash, items });
            if (!accepted) break;
            delay = 100;
          }
        }
      } catch {
        delay = 15000;
        console.warn("[blink] background check delayed");
      } finally {
        busy = false;
        if (!stopped) timer = setTimeout(poll, again ? 0 : delay);
        again = false;
      }
    }
    service.wake = () => {
      if (!service.ready) return;
      clearTimeout(timer);
      if (busy) again = true;
      else void poll();
    };
  }
  launch();
  return service;
}
