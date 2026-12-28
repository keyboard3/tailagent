import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { inspectDesktop, verifyManagedListener } from './desktop.mjs';
import { createOwnerHost } from './owner-host.mjs';
import { createOwnerClient } from './owner-client.mjs';
import { checkDesktopIdle, recheckMacIdle } from './owner-idle.mjs';
import { identity } from './windows-browser.mjs';
import { createTransport } from './transport.mjs';

const exec = promisify(execFile);
const marker = 'TAILAGENT_SHARED_LOGIN_STARTED';

async function run(file, ...args) {
  return (await exec(file, args, { encoding: 'utf8', timeout: 8000 })).stdout.trim();
}

export async function serverPid(socket) {
  const job = await run('/bin/launchctl', 'print', 'gui/' + process.getuid() + '/local.tailagent.codex-server');
  const pid = job.match(/^\s*pid = (\d+)$/m)?.[1];
  if (!pid) throw Error('服务未启动');
  const files = await run('/usr/sbin/lsof', '-nP', '-a', '-p', pid, '-U', '-Fn');
  if (!files.split('\n').includes('n' + await realpath(socket))) throw Error('服务连接归属不明');
  if (!await verifyManagedListener(socket, Number(pid))) throw Error('无法确认官方服务监听进程。');
  return Number(pid);
}

async function probe(socket) {
  const pid = await serverPid(socket);
  const client = createTransport(socket, { timeoutMs: 3500 });
  try { await client.request('thread/list', { limit: 1 }); }
  finally { client.close(); }
  if (await serverPid(socket) !== pid) throw Error('服务已变化。');
  return pid;
}

async function checkIdle(host, info) {
  // The idle verifier reads Codex's databases through the built-in SQLite module.
  try { await import('node:sqlite'); }
  catch { throw Error('核对桌面任务需要支持 SQLite 的 Node.js，请更新本机运行环境。'); }
  const home = homedir();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(HOME|PATH|TMPDIR|LANG|LC_ALL|USER|SHELL)$/.test(key)));
  const client = createOwnerClient({ executable: info.executable, cwd: home, env });
  try {
    await client.start();
    const account = await identity(client);
    return await checkDesktopIdle({ host, client, account, instance: info.instance, home, diagnose: true });
  } finally { await client.close(); }
}

export async function claimLogin(command = run) {
  const launch = (...args) => command('/bin/launchctl', ...args);
  if (await launch('managername') !== 'Aqua') throw Error('无法确认当前图形登录会话。');
  let previous;
  try { previous = await launch('getenv', marker); }
  catch (error) {
    if (error.code !== 1 || error.stdout?.trim() || error.stderr?.trim()) throw error;
  }
  // launchd's GUI environment survives Relay restarts and expires at logout.
  if (/^quit:[0-9]+:[0-9]+:[0-9.]+$/.test(previous)) return previous;
  if (previous) return false;
  await launch('setenv', marker, '1');
  return (await launch('getenv', marker)) === '1';
}

async function openDesktop(socket) {
  const url = 'ws+unix://localhost' + socket + ':/rpc';
  await run('/usr/bin/open', '-g', '--env', 'CODEX_APP_SERVER_WS_URL=' + url, '/Applications/ChatGPT.app');
}

export function createMacSharedStartup({
  socket, managed = process.platform === 'darwin' && process.argv.includes('--mac-shared-login'),
  inspect = () => inspectDesktop(socket), host = managed ? createOwnerHost() : undefined,
  pid = () => serverPid(socket), ready = () => probe(socket), idle = info => checkIdle(host, info),
  recheck = (info, evidence) => recheckMacIdle({ home: homedir(), host, instance: info.instance, ...evidence }),
  claim = claimLogin, record = value => run('/bin/launchctl', 'setenv', marker, value), open = () => openDesktop(socket), wait = sleep, attempts = 30
}) {
  const stop = new AbortController();
  let job;
  let state;
  function report(phase, message, blockers) {
    state = { phase, message, ...(blockers?.length && { blockers }) };
  }
  const pause = () => wait(2000, undefined, { signal: stop.signal });
  async function available() {
    try {
      const info = await inspect();
      return info.mode === 'shared' && Number.isSafeInteger(info.serverPid) &&
        (!managed || info.serverPid === await pid());
    } catch { return false; }
  }

  async function migrate() {
    report('checking', '正在核对官方服务和桌面连接。');
    const firstLogin = await claim();
    let target = typeof firstLogin === 'string' ? firstLogin.slice(5) : undefined;
    let service;
    let failures = 0;
    for (;;) {
      stop.signal.throwIfAborted();
      try { service = await ready(); }
      catch {
        if (++failures >= attempts) throw Error('官方服务连接失败，请检查本机登录项和共享连接。');
        report('waiting', '正在等待官方服务连接。');
        await pause();
        continue;
      }
      if (!Number.isSafeInteger(service) || service <= 1) throw Error('无法核对官方服务进程。');
      const desktop = await inspect();
      if (desktop.mode === 'shared' && desktop.serverPid === service) {
        if (typeof firstLogin === 'string') await record('1');
        report('ready', '桌面已连接共享服务。');
        return;
      }
      if (target && typeof firstLogin === 'string') break;
      if (!firstLogin) throw Error('本次登录已尝试启动，请在本机检查桌面连接。');
      if (desktop.mode === 'not-running' && !target) break;
      if (desktop.mode !== 'independent') {
        if (target || ++failures >= attempts) throw Error('无法核对桌面连接，请检查本机应用和共享服务。');
        report('waiting', '正在核对桌面连接。');
        await pause();
        continue;
      }
      failures = 0;
      const info = await host.inspect();
      if (!info.running || !info.instance || (target && target !== info.instance))
        throw Error('桌面实例已变化或身份不明，请在本机核对。');
      target = info.instance;
      const result = await idle(info);
      if (!result.idle) {
        report('waiting', result.reason.replace(/接管/g, '切换共享连接'), result.blockers);
        await pause();
        continue;
      }
      if (!result.macEvidence || result.macEvidence.scope.serverPid !== desktop.serverPid)
        throw Error('无法确认桌面写入进程，请检查本机连接。');
      if (await ready() !== service || !await recheck(info, result)) {
        report('waiting', '任务或连接有变化，正在重新核对。');
        await pause();
        continue;
      }
      stop.signal.throwIfAborted();
      report('quitting', '任务已结束，正在请求 ChatGPT 正常退出。');
      const response = await host.requestQuit({ ...info, witnesses: result.witnesses, macEvidence: result.macEvidence });
      if (response.changed && !response.requested) {
        report('waiting', '桌面有新活动，正在重新核对。');
        await pause();
        continue;
      }
      if (!response.requested) throw Error('桌面退出未确认，请检查 ChatGPT 窗口和任务状态。');
      await record('quit:' + target);
      break;
    }

    report(target ? 'quitting' : 'checking', '正在核对桌面进程和会话写锁。');
    for (let index = 0; index < attempts; index++) {
      stop.signal.throwIfAborted();
      const current = await host.inspect();
      if (current.running && current.instance !== target) throw Error('桌面实例已变化，请检查当前连接。');
      if (!current.running && await host.writersReleased()) {
        if (await ready() !== service || (await inspect()).mode !== 'not-running')
          throw Error('服务或桌面状态已变化，请检查本机连接。');
        stop.signal.throwIfAborted();
        if (target) await record('1');
        stop.signal.throwIfAborted();
        report('starting', '正在打开 ChatGPT 并核对共享连接。');
        await open();
        for (let count = 0; count < attempts; count++) {
          stop.signal.throwIfAborted();
          if (await available()) {
            report('ready', '桌面已连接共享服务。');
            return;
          }
          await pause();
        }
        throw Error('桌面连接失败，请检查 ChatGPT 和官方服务。');
      }
      await pause();
    }
    throw Error('桌面仍在运行或会话写锁未释放，请在本机核对。');
  }

  return {
    managed, available,
    status: () => state,
    start() {
      if (managed) job ??= migrate().catch(error => {
        if (!stop.signal.aborted) report('failed', /^[\u4e00-\u9fff]/.test(error.message)
          ? error.message : '无法核对桌面或官方服务，请在本机检查共享连接。');
      });
      return job;
    },
    close() { stop.abort(); }
  };
}
