#!/bin/bash
# Linux only, disposable fixture; no production DB/R2/user images. Prepare
# outside cap, then actual renderer + worker-overhead under a real cgroup.
# Prefer CI/sandbox runner; fixture generation alone may use ~300MiB.
set -euo pipefail
[ "$(uname -s)" = Linux ] || { echo 'Linux cgroup acceptance requires Linux'; exit 77; }
command -v systemd-run >/dev/null
test -f /sys/fs/cgroup/cgroup.controllers || { echo 'cgroup v2 required'; exit 77; }
D=$(mktemp -d /tmp/sf-large-cgroup.XXXXXX)
chmod 700 "$D"
trap 'rm -rf -- "$D"' EXIT
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types scripts/test/large-render-memory.mjs prepare "$D"
NODE=$(command -v node)
# Use an actual 256MiB hard cap and no swap; if the host cannot establish it,
# do not report acceptance. No test origin credentials are passed.
if [ "$(id -u)" -eq 0 ]; then
 systemd-run --scope --quiet -p MemoryHigh=180M -p MemoryMax=256M -p MemorySwapMax=0 \
  env -i PATH="$PATH" HOME="$HOME" VIPS_CONCURRENCY=1 MALLOC_ARENA_MAX=2 \
  "$NODE" --max-old-space-size=96 --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types scripts/test/large-render-memory.mjs render "$D"
else
 sudo -n systemd-run --scope --quiet -p MemoryHigh=180M -p MemoryMax=256M -p MemorySwapMax=0 \
  runuser -u "$(id -un)" -- env -i PATH="$PATH" HOME="$HOME" VIPS_CONCURRENCY=1 MALLOC_ARENA_MAX=2 \
  "$NODE" --max-old-space-size=96 --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types scripts/test/large-render-memory.mjs render "$D"
fi
echo 'PASS real Linux cgroup 256MiB/zero swap large render'
