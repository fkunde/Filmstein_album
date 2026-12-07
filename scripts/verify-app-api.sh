#!/usr/bin/env bash
# Verify the Snapflare iOS sub-app API chain against a running server.
# Usage:
#   SNAPFLARE_USER='photo-admin' SNAPFLARE_PASS='...' ./scripts/verify-app-api.sh
#   BASE_URL=http://localhost:3001 SNAPFLARE_PROJECT_ID=<uuid> ./scripts/verify-app-api.sh
set -euo pipefail

BASE_URL="${BASE_URL:-https://snapflare.filmstein.com}"
USERNAME="${SNAPFLARE_USER:?set SNAPFLARE_USER}"
PASSWORD="${SNAPFLARE_PASS:?set SNAPFLARE_PASS}"

step() { printf '\n== %s ==\n' "$1"; }

step "1. unauthenticated /api/projects (expect 401)"
curl -s -o /dev/null -w 'status=%{http_code}\n' "$BASE_URL/api/projects"

step "2. app-login"
LOGIN_BODY=$(curl -s -X POST "$BASE_URL/api/auth/app-login" \
  -H 'Content-Type: application/json' \
  -d "$(printf '{"username":"%s","password":"%s"}' "$USERNAME" "$PASSWORD")")
echo "$LOGIN_BODY" | sed -E 's/("token"[[:space:]]*:[[:space:]]*")[^"]+(")/\1<redacted>\2/'

TOKEN=$(printf '%s' "$LOGIN_BODY" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
if [ -z "$TOKEN" ]; then echo 'FAILED: no token returned'; exit 1; fi

step "3. app-session with token"
curl -s -w '\nstatus=%{http_code}\n' "$BASE_URL/api/auth/app-session" -H "Authorization: Bearer $TOKEN"

step "4. /api/projects with token"
curl -s -w '\nstatus=%{http_code}\n' "$BASE_URL/api/projects" -H "Authorization: Bearer $TOKEN" | head -c 600; echo

step "5. session with an invalid token (expect 401)"
curl -s -o /dev/null -w 'status=%{http_code}\n' "$BASE_URL/api/auth/app-session" -H 'Authorization: Bearer not-a-token'

if [ -n "${SNAPFLARE_PROJECT_ID:-}" ]; then
  step "6. album detail $SNAPFLARE_PROJECT_ID"
  curl -s -o /dev/null -w 'publishedOnly status=%{http_code}\n' \
    "$BASE_URL/api/projects/$SNAPFLARE_PROJECT_ID?publishedOnly=true" -H "Authorization: Bearer $TOKEN"
  curl -s -o /dev/null -w 'admin status=%{http_code}\n' \
    "$BASE_URL/api/projects/$SNAPFLARE_PROJECT_ID" -H "Authorization: Bearer $TOKEN"
fi

step "done"
