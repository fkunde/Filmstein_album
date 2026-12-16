#!/usr/bin/env bash
# Build-only. No production config, runtime credentials, deployment or write tokens.
set -euo pipefail
[[ "$(uname -s):$(uname -m)" == Linux:x86_64 && "$(node --version)" == v20.20.2 ]]
test "$(git rev-parse HEAD)" = "${GITHUB_SHA:?Expected exact CI source SHA}"
test -z "$(find . -maxdepth 1 -name '.env*' -type f ! -name '.env.example' -print -quit)"
test -z "${SUPABASE_SERVICE_ROLE_KEY:-}${SUPABASE_DB_PASSWORD:-}${DATABASE_URL:-}${NEXT_PUBLIC_SUPABASE_URL:-}${NEXT_PUBLIC_SUPABASE_ANON_KEY:-}"
grep -q register_admin_user_with_consent app/api/auth/register/route.ts
grep -q requireSuperAdminApiAuth app/api/admin/retouch-worker-key/route.ts
export NEXT_TELEMETRY_DISABLED=1
SNAPFLARE_BUILD_SUPABASE_URL="http://127.0.0.1:35991" SNAPFLARE_BUILD_SUPABASE_ANON_KEY="snapflare-ci-build-marker-only" npm run build
# Smoke uses distinct runtime values: the build must not capture any credentials.
if grep -RasqF 'snapflare-ci-build-marker-only' .next/server .next/static; then echo 'Build marker unexpectedly embedded' >&2; exit 64; fi
export NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:35991" NEXT_PUBLIC_SUPABASE_ANON_KEY="snapflare-ci-runtime-only"
export SNAPFLARE_TERMS_VERSION=terms-ci-fixture SNAPFLARE_PRIVACY_VERSION=privacy-ci-fixture SNAPFLARE_REGISTRATION_LEGACY_ALLOWED=1
node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 35992 > /tmp/snapflare-ci-start-$$.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
policy=
for wait in {1..15}; do
  policy=$(curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:35992/api/auth/register 2>/dev/null) && break
  sleep 1
done
printf '%s' "$policy" | node -e 'let s=""; process.stdin.on("data",x=>s+=x).on("end",()=>{const r=JSON.parse(s),p=r.data;if(!r.success||p.termsVersion!==process.env.SNAPFLARE_TERMS_VERSION||p.privacyVersion!==process.env.SNAPFLARE_PRIVACY_VERSION||!p.published||!p.legacyRegistrationAllowed)process.exit(1);});'
curl --noproxy '*' -fsS --max-time 4 -o /dev/null http://127.0.0.1:35992/login
test -z "$(find .next -path .next/cache -prune -o -type f -name '*.node' -print -quit)"
mkdir -p out
tar --exclude=.next/cache --exclude=.next/dev --exclude=.next/trace --exclude=.next/trace-build -czf out/release.tar.gz .next
(cd out && sha256sum release.tar.gz > release.tar.gz.sha256)
node -e 'const fs=require("node:fs"), c=require("node:crypto"); fs.writeFileSync("out/manifest.json",JSON.stringify({schema:1,sourceSha:process.env.GITHUB_SHA,packageLockSha256:c.createHash("sha256").update(fs.readFileSync("package-lock.json")).digest("hex"),artifactSha256:fs.readFileSync("out/release.tar.gz.sha256","utf8").split(" ")[0],nodeVersion:process.version},null,2)+"\n");'
