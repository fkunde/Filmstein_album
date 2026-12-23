#!/usr/bin/env bash
# CI only: all runtime dependencies are traced into the Linux standalone artifact.
set -euo pipefail
[[ "$(uname -s):$(uname -m)" == Linux:x86_64 && "$(node --version)" == v20.20.2 ]]
test "$(git rev-parse HEAD)" = "${GITHUB_SHA:?Expected exact CI source SHA}"
test -z "$(find . -maxdepth 1 -name '.env*' -type f ! -name '.env.example' -print -quit)"
test -z "${SUPABASE_SERVICE_ROLE_KEY:-}${SUPABASE_DB_PASSWORD:-}${DATABASE_URL:-}${NEXT_PUBLIC_SUPABASE_URL:-}${NEXT_PUBLIC_SUPABASE_ANON_KEY:-}"
grep -q register_admin_user_with_consent app/api/auth/register/route.ts
grep -q requireSuperAdminApiAuth app/api/admin/retouch-worker-key/route.ts
export NEXT_TELEMETRY_DISABLED=1
SNAPFLARE_BUILD_ARTIFACT=1 SNAPFLARE_BUILD_SUPABASE_URL="http://127.0.0.1:35991" SNAPFLARE_BUILD_SUPABASE_ANON_KEY="snapflare-ci-build-marker-only" npm run build
if grep -RasqF 'snapflare-ci-build-marker-only' .next/server .next/static .next/standalone/.next .next/standalone/node_modules .next/standalone/server.js; then echo 'Build marker unexpectedly embedded' >&2; exit 64; fi
# Keep the worker inside the verified standalone tree, never in public/.
node scripts/build-media-worker.mjs
install -m 0644 dist/media-worker.cjs .next/standalone/.next/media-worker.cjs
mkdir -p .next/standalone/.next/static .next/standalone/public
cp -R .next/static/. .next/standalone/.next/static/
cp -R public/. .next/standalone/public/
test -f .next/standalone/server.js && test -f .next/standalone/package-lock.json && test -f .next/BUILD_ID
cmp package-lock.json .next/standalone/package-lock.json
# Only the intended CI Linux sharp native module may enter the runtime artifact.
while IFS= read -r -d '' f; do
  case "$f" in .next/standalone/node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node) ;; *) printf 'Unexpected native module path: %s\n' "$f" >&2; exit 65;; esac
done < <(find .next/standalone/.next .next/standalone/node_modules -type f -name '*.node' ! -path '.next/standalone/node_modules/@img/sharp-linuxmusl-x64/*' -print0)
test -f .next/standalone/node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node
# Package only runtime-traced data, never source, test fixtures or local env files.
mkdir -p out
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner \
  --exclude='.next/standalone/node_modules/@img/sharp-linuxmusl-x64' \
  --exclude='.next/standalone/node_modules/@img/sharp-libvips-linuxmusl-x64' -cf - \
  .next/BUILD_ID .next/standalone/server.js .next/standalone/package.json \
  .next/standalone/package-lock.json .next/standalone/.next \
  .next/standalone/node_modules .next/standalone/public | gzip -n > out/release.tar.gz
(cd out && sha256sum release.tar.gz > release.tar.gz.sha256)
node -e 'const fs=require("node:fs"),c=require("node:crypto"); fs.writeFileSync("out/manifest.json",JSON.stringify({schema:2,runtime:"standalone-v1",platform:"linux-x64",sourceSha:process.env.GITHUB_SHA,packageLockSha256:c.createHash("sha256").update(fs.readFileSync("package-lock.json")).digest("hex"),artifactSha256:fs.readFileSync("out/release.tar.gz.sha256","utf8").split(" ")[0],nodeVersion:process.version},null,2)+"\n");'
# Smoke the packaged files with no original node_modules on the lookup path.
T=$(mktemp -d); pid=; mockpid=
cleanup(){ if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; if [ -n "$mockpid" ]; then kill "$mockpid" 2>/dev/null || true; wait "$mockpid" 2>/dev/null || true; fi; rm -rf "$T"; }
trap cleanup EXIT
python3 scripts/ci/verify-standalone-artifact.py out/release.tar.gz out/manifest.json "$T"
(cd "$T" && SNAPFLARE_MEDIA_WORKER=paused node .next/standalone/.next/media-worker.cjs --once | grep -Fx 'media worker: paused')
mkdir -p "$T/scripts" ; cp scripts/serve-release.cjs "$T/scripts/serve-release.cjs"
node scripts/ci/mock-supabase.mjs > "$T/mock.log" 2>&1 & mockpid=$!
(cd "$T" && exec env NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:35991" NEXT_PUBLIC_SUPABASE_ANON_KEY="snapflare-ci-runtime-only" SNAPFLARE_TERMS_VERSION=terms-ci-fixture SNAPFLARE_PRIVACY_VERSION=privacy-ci-fixture SNAPFLARE_REGISTRATION_LEGACY_ALLOWED=1 node scripts/serve-release.cjs --hostname 127.0.0.1 --port 35992 > "$T/start.log" 2>&1) & pid=$!
policy=
for wait in {1..30}; do policy=$(curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:35992/api/auth/register 2>/dev/null) && break; sleep 1; done
printf '%s' "$policy" | node -e 'let s="";process.stdin.on("data",x=>s+=x).on("end",()=>{const r=JSON.parse(s),p=r.data;if(!r.success||p.termsVersion!=="terms-ci-fixture"||p.privacyVersion!=="privacy-ci-fixture"||!p.published||!p.legacyRegistrationAllowed)process.exit(1)})'
curl --noproxy '*' -fsS --max-time 4 -o /dev/null http://127.0.0.1:35992/login

node scripts/ci/check-legacy-auth.mjs
