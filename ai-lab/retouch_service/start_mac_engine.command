#!/usr/bin/env bash
# Compatibility launcher: never start a listening image proxy.
set -euo pipefail
exec bash "$(dirname "${BASH_SOURCE[0]}")/start_mac_worker.command" "$@"
