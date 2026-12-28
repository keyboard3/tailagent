import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inspectDesktop } from './desktop.mjs';

const exec = promisify(execFile);
const desktopApp = '/Applications/ChatGPT.app';
const desktopExecutable = desktopApp + '/Contents/MacOS/ChatGPT';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeThreadId(id) {
  if (typeof id !== 'string' || id.length !== 36 || !uuidPattern.test(id)) {
    throw new Error('会话 ID 无效。');
  }
  return id.toLowerCase();
}

function runCommand(file, args) {
  return exec(file, args, { encoding: 'utf8', timeout: 3_000, maxBuffer: 4 * 1024 * 1024 });
}

async function lockOwners(file, run) {
  let result;
  try {
    result = await run('/usr/sbin/lsof', ['-nP', '-Fpf', '--', file]);
  } catch (error) {
    if (error.code === 1 && !error.signal && !error.killed && error.stdout === '' && error.stderr === '') {
      return [];
    }
    throw error;
  }

  // On macOS, lsof can omit flock status even for an exclusive lock.
  // Treat every open descriptor as a potential holder.
  const { stdout, stderr } = result;
  if (stderr || !/^(?:p[1-9][0-9]*\n(?:f[0-9]+\n)+)+$/.test(stdout)) {
    throw new Error('Unrecognized lsof output');
  }
  return [...stdout.matchAll(/^p([1-9][0-9]*)$/gm)].map(([, pid]) => pid);
}

export function createGuard(socket, {
  inspect = inspectDesktop,
  stat = lstat,
  run = runCommand,
  sharedOnly = false, home = homedir()
} = {}) {
  return async function guard(id) {
    let threadId;
    try {
      threadId = normalizeThreadId(id);
    } catch (error) {
      return { ok: false, reason: error.message };
    }

    try {
      const desktop = await inspect(socket);
      const service = sharedOnly ? '共享服务' : 'Desktop 内嵌服务';
      if (desktop.mode !== (sharedOnly ? 'shared' : 'independent')) return { ok: false, reason: desktop.reason };
      if (!Number.isSafeInteger(desktop.serverPid) || desktop.serverPid < 1) {
        return { ok: false, reason: '无法确认' + service + '的进程 ID。' };
      }

      const file = join(home, '.codex', 'thread-writer-locks', threadId + '.lock');
      try {
        if (!(await stat(file)).isFile()) {
          return { ok: false, reason: '会话写锁文件类型异常。' };
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return { ok: true, reason: '未发现会话写锁文件。' };
      }

      const owners = await lockOwners(file, run);
      if (owners.some((pid) => pid !== String(desktop.serverPid))) {
        return { ok: false, reason: '发现其他进程打开了会话写锁文件。' };
      }
      return {
        ok: true,
        reason: owners.length ? '仅' + service + '打开了会话写锁文件。' : '未发现打开会话写锁文件的进程。'
      };
    } catch {
      return { ok: false, reason: '无法核对 Desktop 或会话写锁状态。' };
    }
  };
}

export async function wake(id, { platform = process.platform, run = runCommand } = {}) {
  const threadId = normalizeThreadId(id);
  if (platform !== 'darwin') throw new Error('当前系统不支持唤醒 Desktop。');

  const { stdout, stderr } = await run('/bin/ps', ['-ww', '-axo', 'comm=']);
  const desktops = stdout.split('\n').filter((line) => line.trim() === desktopExecutable);
  if (stderr || desktops.length !== 1) throw new Error('无法确认 Desktop 正在运行。');

  await run('/usr/bin/open', ['-g', '-a', desktopApp, 'codex://threads/wake/' + threadId]);
}
