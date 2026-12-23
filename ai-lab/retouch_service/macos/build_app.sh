#!/usr/bin/env bash
# Build the native Mac launcher; no network or credentials needed.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$HERE/../../.." && pwd -P)"
DEST="${1:-$HOME/Applications/Snapflare Engine.app}"
SUPPORT="$HOME/Library/Application Support/Snapflare Engine"
[[ -x "$SUPPORT/runtime/bin/python" && -f "$SUPPORT/models/face_landmarker.task" ]] || { echo "Install the local Python/model environment first." >&2; exit 1; }
[[ ! -e "$DEST" ]] || { echo "App already exists at $DEST; choose a different destination." >&2; exit 1; }
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
APP="$STAGE/Snapflare Engine.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/ai-lab"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Snapflare Engine</string>
<key>CFBundleDisplayName</key><string>Snapflare Engine</string>
<key>CFBundleIdentifier</key><string>com.filmstein.snapflare.macengine</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleExecutable</key><string>SnapflareEngine</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
cp "$HERE/SnapflareEngine.swift" "$STAGE/main.swift"
/usr/bin/xcrun swiftc -O -framework AppKit -framework Security "$STAGE/main.swift" "$HERE/LocalMetrics.swift" -o "$APP/Contents/MacOS/SnapflareEngine"
for d in retouch_service retouch_v3 realtime_pipeline; do
  mkdir -p "$APP/Contents/Resources/ai-lab/$d"
  /usr/bin/rsync -a --exclude '__pycache__' --exclude '*.pyc' --exclude 'macos' --exclude 'deploy' --exclude 'test_*.py' "$ROOT/ai-lab/$d/" "$APP/Contents/Resources/ai-lab/$d/"
done
cp "$HERE/self_check.py" "$APP/Contents/Resources/self_check.py"
/usr/bin/plutil -lint "$APP/Contents/Info.plist"
/usr/bin/codesign --force --sign - "$APP"
/usr/bin/codesign --verify --deep --strict --verbose=2 "$APP"
mkdir -p "$(dirname "$DEST")"
mv "$APP" "$DEST"
printf 'Built: %s\n' "$DEST"
