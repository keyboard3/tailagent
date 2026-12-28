import { execFileSync } from 'node:child_process';
import { realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspectDesktop } from '../src/desktop.mjs';
import { createTransport } from '../src/transport.mjs';
import { server, status } from './macos-shared.mjs';

const run = (cmd, ...args) => execFileSync(cmd, args, {
  encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'pipe']
}).trim();
const socket = join(homedir(), '.codex/app-server-control/app-server-control.sock');

async function readyServer() {
  const job = run('/bin/launchctl', 'print', 'gui/' + process.getuid() + '/' + server);
  const pid = job.match(/^\s*pid = (\d+)$/m)?.[1];
  if (!pid) throw Error('Waiting for launchd server');
  const files = run('/usr/sbin/lsof', '-nP', '-a', '-p', pid, '-U', '-Fn').split('\n');
  if (!files.includes('n' + await realpath(socket))) throw Error('Waiting for server socket');
  const client = createTransport(socket, { timeoutMs: 3500 });
  try { await client.request('thread/list', { limit: 1 }); }
  finally { client.close(); }
  return Number(pid);
}

async function waitForDesktop() {
  let opened = 0, previous;
  for (let i = 0; i < 60; i++) {
    try {
      const pid = await readyServer();
      const info = await inspectDesktop(socket);
      if (info.mode === 'shared' && info.serverPid === pid) {
        console.log(new Date().toISOString(), 'Verified Desktop and app-server', pid);
        return;
      }
      // Never terminate a Desktop instance that beat launchd to login.
      if (info.mode === 'not-running' && Date.now() - opened > 30000) {
        run('/usr/bin/open', '-g', '--env', 'CODEX_APP_SERVER_WS_URL=' + process.env.CODEX_APP_SERVER_WS_URL,
          '/Applications/ChatGPT.app');
        opened = Date.now();
      }
      throw Error(info.reason);
    } catch (error) {
      const message = error.message.split('\n')[0];
      if (previous !== message) console.error(new Date().toISOString(), message);
      previous = message;
    }
    await sleep(2000);
  }
  process.exitCode = 75; // launchd retries after the throttle interval
}

if (process.argv[2] === 'check') {
  const pid = await readyServer();
  const info = await inspectDesktop(socket);
  if (info.mode !== 'shared' || info.serverPid !== pid) throw Error(info.reason);
  console.log('Verified Desktop and app-server', pid, await status());
} else if (process.argv[2] === 'health') {
  await writeFile(process.argv[3], new Date().toISOString() + ' ' + await status() + '\n', { mode: 0o600 });
} else {
  await waitForDesktop();
}
