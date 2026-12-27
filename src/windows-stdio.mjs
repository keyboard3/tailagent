import { normalizeThreadName } from './thread-name.mjs';
import { spawn } from 'node:child_process';

const environment = new Set([
  'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PROGRAMDATA', 'USERNAME', 'USERDOMAIN'
]);

function failure(code, rpcCode) {
  const error = new Error('Windows 官方服务通信失败。');
  error.code = code;
  if (Number.isSafeInteger(rpcCode)) error.rpcCode = rpcCode;
  return error;
}

function allowed(method, params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return false;
  switch (method) {
    case 'accountSession/list': return params.refreshWorkspaceMetadata === false;
    case 'project/list':
    case 'model/list':
    case 'thread/loaded/list': return true;
    case 'thread/goal/get': return Object.keys(params).length===1 && typeof params.threadId==='string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(params.threadId);
    case 'thread/items/read': return typeof params.threadId === 'string' && params.itemIds?.length === 1;
    case 'thread/queue/list': return typeof params.threadId === 'string' && params.limit > 0 && params.limit <= 12;
    case 'thread/list': return params.useStateDbOnly === true;
    case 'thread/read': return params.includeTurns === false;
    case 'thread/turns/list': return params.itemsView === 'notLoaded' ||
      (['full','summary'].includes(params.itemsView) && typeof params.threadId === 'string' &&
       Number.isInteger(params.limit) && params.limit >= 1 && params.limit <= 12);
    default: return false;
  }
}

export function createWindowsStdio({
  executable, home, spawnProcess = spawn, timeoutMs = 4000, maxFrameBytes = 36 * 1024 * 1024
}) {
  const pending = new Map();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let child, ready, terminal, shutdown, nextId = 0;
  let exited = false;
  let frame = Buffer.alloc(0), length = 0;

  function stop(error) {
    if (terminal) return;
    terminal = error;
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pending.clear();
    frame = Buffer.alloc(0);
    if (!child) return;

    shutdown = new Promise((resolve, reject) => {
      let timer;
      function finish(error) {
        clearTimeout(timer);
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        if (error) reject(error);
        else resolve();
      }
      if (!child.pid || child.exitCode != null || child.signalCode != null) {
        finish();
        return;
      }
      child.once('exit', () => finish());
      timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* Wait for exit confirmation. */ }
        timer = setTimeout(() => finish(failure('shutdown')), 1000);
      }, 500);
      child.stdin.end();
    });
    // A fault can start cleanup before the caller awaits close().
    shutdown.catch(() => {});
  }

  function send(method, params, notification = false) {
    if (terminal) throw terminal;
    if (pending.size >= 32) throw failure('busy');
    const id = ++nextId;
    const payload = JSON.stringify({ id: notification ? undefined : id, method, params });
    if (Buffer.byteLength(payload) > maxFrameBytes) throw failure('too_large');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(failure('timeout')), timeoutMs);
      pending.set(id, { resolve, reject, timer, notification });
      try {
        child.stdin.write(payload + '\n', error => {
          if (error) stop(failure('io'));
          else if (notification && pending.delete(id)) {
            clearTimeout(timer);
            resolve();
          }
        });
      } catch {
        stop(failure('io'));
      }
    });
  }

  function receive(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
    const result = Object.hasOwn(message, 'result');
    const error = Object.hasOwn(message, 'error');
    if (Object.hasOwn(message, 'method')) {
      return typeof message.method === 'string' && message.method.length > 0 &&
        !Object.hasOwn(message, 'id') && !result && !error;
    }
    const call = pending.get(message.id);
    if (!call || call.notification || result === error) return false;
    if (error && !Number.isSafeInteger(message.error?.code)) return false;
    pending.delete(message.id);
    clearTimeout(call.timer);
    if (error) call.reject(failure('rpc', message.error.code));
    else call.resolve(message.result);
    return true;
  }

  function onData(chunk) {
    let start = 0;
    while (!terminal && start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const size = length + end - start;
      if (size > maxFrameBytes) return stop(failure('too_large'));
      if (size > frame.length) {
        const larger = Buffer.allocUnsafe(Math.min(maxFrameBytes, Math.max(size, frame.length * 2)));
        frame.copy(larger, 0, 0, length);
        frame = larger;
      }
      chunk.copy(frame, length, start, end);
      length = size;
      if (newline === -1) return;
      try {
        const message = JSON.parse(decoder.decode(frame.subarray(0, length)));
        if (!receive(message)) return stop(failure('protocol'));
      } catch {
        return stop(failure('protocol'));
      }
      length = 0;
      start = newline + 1;
    }
  }

  async function start() {
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => environment.has(key.toUpperCase())));
    try {
      child = spawnProcess(executable, [
        '--disable', 'multi_agent', '--disable', 'apps', '--disable', 'plugins',
        'app-server', '--listen', 'stdio://'
      ], { cwd: home, env, stdio: 'pipe', shell: false, windowsHide: true });
    } catch {
      stop(failure('spawn'));
      throw terminal;
    }
    child.on('error', () => stop(failure(child.pid ? 'io' : 'spawn')));
    child.once('exit', () => {
      exited = true;
      stop(failure('exit'));
    });
    child.stdout.on('data', onData);
    child.stdout.once('end', () => stop(failure(length ? 'protocol' : 'exit')));
    child.stderr.resume();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on('error', () => stop(failure('io')));
    }
    try {
      const result = await send('initialize', {
        clientInfo: { name: 'codex_web_mobile', version: '0.0.1' },
        capabilities: { experimentalApi: true }
      });
      await send('initialized', {}, true);
      if (terminal) throw terminal;
      return result;
    } catch (error) {
      stop(error);
      throw terminal;
    }
  }

  async function initialize() {
    if (terminal) throw terminal;
    ready ??= start();
    return ready;
  }

  return {
    initialize,
    // This transport is private to one serialized request. Do not add these
    // operations to request() or dispatch(): neither accepts arbitrary RPC.
    get writerPid() { return !terminal && ready && child?.pid; },
    async resumeForSettings(threadId) {
      if (!ready || terminal || typeof threadId!=='string' ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(threadId)) throw failure('forbidden');
      return send('thread/resume',{threadId,excludeTurns:true});
    },
    async setThreadModel(threadId,model,effort) {
      if (!ready || terminal || typeof threadId!=='string' ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(threadId) ||
          typeof model!=='string' || !/^[\w./:-]{1,160}$/.test(model) ||
          typeof effort!=='string' || !/^[\w-]{1,32}$/.test(effort)) throw failure('forbidden');
      return send('thread/settings/update',{threadId,model,effort});
    },
    async request(method, params = {}) {
      // Check the serialized snapshot so later mutations and toJSON cannot bypass the read policy.
      let snapshot;
      try { snapshot = JSON.parse(JSON.stringify(params)); }
      catch { throw failure('forbidden'); }
      if (!allowed(method, snapshot)) throw failure('forbidden');
      await initialize();
      return send(method, snapshot);
    },
    // Separate from request(): no general-purpose write RPC or automatic replay.
    async dispatch(method, params) {
      const value = JSON.parse(JSON.stringify(params));
      const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
      const keys = Object.keys(value).sort().join(',');
      const pin = method === 'thread/section/move' && keys === 'sectionId,threadId' &&
        (value.sectionId === null || value.sectionId === '01984de2-8f74-7c91-a3b2-5c5e937cf318');
      const add = method === 'thread/queue/add' && keys === 'clientUserMessageId,input,threadId' &&
        uuid.test(value.clientUserMessageId) && Array.isArray(value.input) && value.input.length &&
        value.input.every(item => item?.type === 'text' ? typeof item.text === 'string' :
          item?.type === 'localImage' && typeof item.path === 'string');
      const rename = method === 'thread/name/set' && keys === 'name,threadId' &&
        typeof value.name === 'string' && normalizeThreadName(value.name) === value.name;
      if (typeof value.threadId !== 'string' || !uuid.test(value.threadId) || !(pin || add || rename) || !ready || terminal) {
        throw Object.assign(failure('forbidden'), {dispatched:false});
      }
      return send(method, value);
    },
    async close() {
      stop(failure('closed'));
      // A late exit can confirm cleanup after an earlier close timed out.
      if (!exited) await shutdown;
    }
  };
}
