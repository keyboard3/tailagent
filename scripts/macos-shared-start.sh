#!/bin/sh
set -eu
[ "$(/bin/launchctl managername)" = Aqua ] || exit 75
export CODEX_APP_SERVER_WS_URL="ws+unix://localhost$HOME/.codex/app-server-control/app-server-control.sock:/rpc"
/bin/launchctl setenv CODEX_APP_SERVER_WS_URL "$CODEX_APP_SERVER_WS_URL"
"$1" scripts/macos-shared-ready.mjs
exec "$1" src/main.mjs
