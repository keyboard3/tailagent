#!/bin/bash
set -euo pipefail
if [[ $# != 1 || -z $1 || -d $1 ]]; then
  echo "Usage: $0 path/to/TailAgentLandscape" >&2
  exit 2
fi
mkdir -p "$(dirname "$1")"
swiftc -target "$(uname -m)-apple-macosx14.0" "$(dirname "$0")/remote-landscape.swift" -o "$1"
codesign --force --sign - "$1"
codesign --verify --strict "$1"
