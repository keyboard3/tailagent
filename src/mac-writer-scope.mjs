import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { inspectDesktop } from './desktop.mjs';
import { validMacInstance } from './owner-quit.mjs';

const exec = promisify(execFile);
const daemonSignature = '=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" and identifier "codex"';

async function runCommand(file, args) {
  const { stdout, stderr } = await exec(file, args, {
    encoding: 'utf8', timeout: 3_000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C' }
  });
  if (stderr) throw new Error('无法确认 macOS 进程信息。');
  return stdout;
}

async function startTime(run, processInfo, uid) {
  const output = await run('/bin/ps', ['-ww', '-p', processInfo.pid, '-o', 'uid=,ppid=,lstart=,comm=']);
  const row = output.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
  if (processInfo.uid !== uid || !row || Number(row[1]) !== uid || row[2] !== processInfo.parent ||
      !row[3].startsWith(processInfo.start + ' ') ||
      row[3].slice(processInfo.start.length).trimStart() !== processInfo.executable) {
    throw new Error('macOS 写入进程身份已变化。');
  }
  return processInfo.start;
}

async function managedDaemon(listener, root, uid, { run, resolvePath, stat, read }) {
  if (!listener || listener.parent !== '1') return null;
  const pid = Number(listener.pid);
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const controlPath = join(root, 'app-server-control/app-server-control.sock');
  const privateSocket = new RegExp(`^/private/tmp/codex-daemon-${uid}/[0-9a-fA-F]{64}$`);
  if (listener.path !== controlPath && !privateSocket.test(listener.path)) return null;

  const releases = join(root, 'packages/app-server-daemon/releases') + '/';
  const executable = normalize(listener.executable);
  if (!listener.executable.startsWith(releases) ||
      !/^[\w.-]+-apple-darwin\/(?:bin\/\.\.\/)?CodexCLI\.app\/Contents\/MacOS\/codex$/.test(listener.executable.slice(releases.length)) ||
      await resolvePath(listener.executable) !== executable) return null;

  const started = listener.start;
  const file = join(root, 'app-server-daemon/daemon.pid');
  const info = await stat(file);
  if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || info.size > 64 * 1024 ||
      await resolvePath(file) !== file) return null;
  const record = JSON.parse(await read(file, 'utf8'));
  if (record.pid !== pid || record.processStartTime !== started) return null;

  const command = (await run('/bin/ps', ['-ww', '-p', listener.pid, '-o', 'command='])).trim();
  const prefix = [listener.executable, executable].find(path => command.startsWith(path + ' app-server '));
  if (!prefix || !command.endsWith(' --managed-daemon') || /\s--\s/.test(command)) return null;
  await run('/usr/bin/codesign', ['--verify', '--strict', '-R', daemonSignature, executable]);
  await startTime(run, listener, uid);
  return { pid, started, socket: listener.socket };
}

export async function macWriterScope({ home, instance }, {
  platform = process.platform, getUser = userInfo, run = runCommand,
  resolvePath = realpath, stat = lstat, read = readFile
} = {}) {
  const { uid, homedir } = getUser();
  if (platform !== 'darwin' || !validMacInstance(instance) || !instance.startsWith(uid + ':') ||
      home !== homedir || await resolvePath(home) !== home) {
    throw new Error('无法确认 macOS Desktop 用户及实例。');
  }
  const desktopPid = Number(instance.split(':')[1]);
  const root = join(home, '.codex');
  const socket = join(root, 'app-server-control/app-server-control.sock');
  const result = await inspectDesktop(socket, { platform, run, resolvePath, writerDesktopPid: desktopPid });
  if (result.mode !== 'independent' || !Number.isSafeInteger(result.serverPid) || result.serverPid <= 1) {
    throw new Error('无法唯一确认 Desktop 的独立 app-server。');
  }
  const { desktop, helper, server, peers, daemon } = result.writer;
  // A failed optional daemon check must never authorize its writer locks.
  const managed = await managedDaemon(daemon, root, uid, { run, resolvePath, stat, read }).catch(() => null);
  await startTime(run, desktop, uid);
  const helperStart = await startTime(run, helper, uid);
  const serverStart = await startTime(run, server, uid);
  return {
    serverPid: result.serverPid,
    daemonPid: managed?.pid ?? null,
    serverStart, helperPid: Number(helper.pid), helperStart, peers,
    daemonStart: managed?.started ?? null, daemonSocket: managed?.socket ?? null
  };
}
