#!/bin/bash
set -euo pipefail
if [[ $# != 1 || $1 != ?*.app ]]; then
  echo "Usage: $0 path/to/TailAgentTakeover.app" >&2
  exit 2
fi
app=$1
mkdir -p "$app/Contents/MacOS"
swiftc -target arm64-apple-macosx14.0 "$(dirname "$0")/remote-takeover.swift" -o "$app/Contents/MacOS/TailAgentTakeover"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.tailagent.TailAgentTakeover</string>
<key>CFBundleExecutable</key><string>TailAgentTakeover</string>
<key>CFBundleName</key><string>TailAgentTakeover</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"
codesign --verify --strict "$app"
