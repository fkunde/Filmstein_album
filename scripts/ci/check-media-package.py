"""Smoke an isolated standalone tree. No workspace dependency fallback or live service."""
import argparse
import http.client
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time

parser = argparse.ArgumentParser()
parser.add_argument("--local", action="store_true", help="native standalone tree, not Linux archive validation")
args = parser.parse_args()
with tempfile.TemporaryDirectory(prefix="sf-package-") as private:
    root = Path(private) / ".next/standalone"
    if args.local:
        source = Path(".next/standalone")
        root.mkdir(parents=True)
        for name in (".next", "node_modules"):
            shutil.copytree(source / name, root / name, symlinks=True)
        for name in ("server.js", "package.json", "package-lock.json"):
            shutil.copyfile(source / name, root / name)
        shutil.copyfile("dist/media-worker.cjs", root / ".next/media-worker.cjs")
    else:
        subprocess.run([sys.executable, "scripts/ci/verify-standalone-artifact.py",
                        "out/release.tar.gz", "out/manifest.json", private], check=True)

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = dict(PATH=os.environ["PATH"], HOME=private, NODE_ENV="production",
               PORT=str(port), HOSTNAME="127.0.0.1", NEXT_TELEMETRY_DISABLED="1",
               SNAPFLARE_DATABASE_MODE="postgres", SNAPFLARE_POSTGREST_SOCKET=private + "/none.sock",
               SNAPFLARE_ACTION_DB_SOCKET_DIR=private, SNAPFLARE_BLINK_DB_SOCKET_DIR=private,
               SNAPFLARE_WORKER_KEY="fixture-only", WEBHOOK_SECRET="fixture-hook",
               SNAPFLARE_MEDIA_WORKER="paused", SNAPFLARE_RETOUCH_DISABLED="1")
    spec = importlib.util.spec_from_file_location("deploy", "ops/deploy/fetch-and-deploy.py")
    deploy = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(deploy)
    runtime = deploy.isolate_media(Path(private))
    if {p.name for p in runtime.iterdir()} != {"node_modules", "media-worker.cjs"}:
        raise RuntimeError("unexpected worker files")
    paused = subprocess.check_output(["node", "media-worker.cjs", "--once"], cwd=runtime, env=env, timeout=10)
    if paused.strip() != b"media worker: paused":
        raise RuntimeError("worker pause not honored")
    proc = subprocess.Popen(["node", "server.js"], cwd=root, env=env)

    def check(path, status, headers=None, method="POST"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request(method, "/api/" + path, "{}" if method == "POST" else None, headers or {})
            response = conn.getresponse()
            if response.status != status:
                raise RuntimeError(f"{path}: expected {status}, got {response.status}")
            return json.loads(response.read())
        finally:
            conn.close()

    try:
        for attempt in range(100):
            if proc.poll() is not None:
                raise RuntimeError("standalone exited")
            try:
                check("retouch-worker/claim", 401)
                break
            except ConnectionRefusedError:
                time.sleep(0.1)
        else:
            raise TimeoutError("standalone unavailable")
        check("retouch-worker/prepare", 401)
        check("retouch-worker/complete", 401)
        auth = {"X-Snapflare-Worker-Key": "fixture-only"}
        check("retouch-worker/claim", 426, auth)
        check("retouch-worker/file", 410, auth, "GET")
        data = check("retouch-worker/claim", 200, {**auth, "X-Snapflare-Protocol": "r2-v2"})
        if not data["success"] or data["job"] is not None:
            raise RuntimeError("paused AI queue issued work")
        check("internal/upload-sessions/process", 401)
        result = check("internal/upload-sessions/process", 202, {"x-webhook-secret": "fixture-hook"})
        if result["data"]["mode"] != "external" or result["data"]["claimed"]:
            raise RuntimeError("HTTP handler attempted inline processing")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    print("PASS isolated worker entry, postgres-mode HTTP auth, paused claim, retired proxy and external queue")
