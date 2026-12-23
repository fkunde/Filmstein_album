#!/usr/bin/env bash
# Synthetic data only. PG17 suites initialize their own private, no-TCP clusters.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(id -u)" != 0 && "$("${PG_BIN:?use isolated PG17 binaries}/postgres" -V)" == *" 17."* ]]
test -z "$(find . -maxdepth 1 -name '.env*' -type f ! -name '.env.example' -print -quit)"
unset PGUSER PGHOST PGPORT PGDATABASE PGOPTIONS PGSERVICE PGPASSWORD PGHOSTADDR PGDATA
export TMPDIR="$(cd /tmp && pwd -P)" NEXT_TELEMETRY_DISABLED=1
npm test
npm run test:ui
node_modules/.bin/tsc --noEmit --pretty false
node_modules/.bin/eslint scripts/media-worker.ts src/lib/mediaGc.ts app/api/upload/route.ts
node scripts/ci/check-env-template.mjs
for suite in deploy migration; do
  python3 -m unittest discover -s "tests/$suite" -p 'test_*.py'
done
python3 -m unittest discover -s tests/python -p 'test_worker*.py'
python3 ai-lab/retouch_service/test_service.py
for suite in upload-race media-scratch media-scratch-process watermark-queue admin-watermark-preview direct-worker; do
  echo "PG17: $suite"
  bash "scripts/test/$suite-pg17.sh"
done
