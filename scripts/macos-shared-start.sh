#!/bin/sh
set -eu
[ "$(/bin/launchctl managername)" = Aqua ] || exit 75
exec "$1" src/main.mjs --mac-shared-login
