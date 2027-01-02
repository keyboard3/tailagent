import assert from 'node:assert/strict';
import test from 'node:test';
import { windowsSharedDesktopEnv } from '../src/windows-shared-session.mjs';

test('shared desktop requests per-session browser configuration while keeping the bridge URL', () => {
  const bridgeUrl = 'ws://127.0.0.1:12345';
  const parent = Object.freeze({ USERPROFILE: 'C:\\Users\\test' });
  assert.deepEqual(windowsSharedDesktopEnv(parent, bridgeUrl), {
    USERPROFILE: parent.USERPROFILE,
    CODEX_APP_SERVER_WS_URL: bridgeUrl,
    CODEX_APP_SERVER_USE_LOCAL_DAEMON: '1',
  });
});
