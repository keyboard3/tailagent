import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { serverPid } from '../src/mac-shared-startup.mjs';
import { inspectDesktop } from '../src/desktop.mjs';
import { createTransport } from '../src/transport.mjs';
import { status } from './macos-shared.mjs';

const socket = join(homedir(), '.codex/app-server-control/tailagent.sock');

async function readyServer() {
  const pid = await serverPid(socket);
  const client = createTransport(socket, { timeoutMs: 3500 });
  try { await client.request('thread/list', { limit: 1 }); }
  finally { client.close(); }
  return Number(pid);
}

if (process.argv[2] === 'check') {
  const pid = await readyServer();
  const info = await inspectDesktop(socket);
  if (info.mode !== 'shared' || info.serverPid !== pid) throw Error(info.reason);
  console.log('Verified Desktop and app-server', pid, await status());
} else if (process.argv[2] === 'health') {
  await writeFile(process.argv[3], new Date().toISOString() + ' ' + await status() + '\n', { mode: 0o600 });
}
