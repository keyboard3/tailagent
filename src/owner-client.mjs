import { spawn } from 'node:child_process';

const maxFrameBytes = 36 * 1024 * 1024;
const maxPending = 64;
const validId = id => typeof id === 'string' || Number.isSafeInteger(id);

function failure(code, message, details) {
  return Object.assign(new Error(message), { code, dispatched: false, ...details });
}

function encode(message) {
  let frame;
  try {
    frame = JSON.stringify(message) + '\n';
  } catch {
    throw failure('protocol', 'Cannot encode the app-server request.');
  }
  if (Buffer.byteLength(frame) > maxFrameBytes) {
    throw failure('too_large', 'The app-server message is too large.');
  }
  return frame;
}

function notify(handler, ...args) {
  try {
    Promise.resolve(handler?.(...args)).catch(() => {});
  } catch {
    // A consumer cannot interrupt the transport's processing of later messages.
  }
}

export function createOwnerClient({
  executable, cwd, env, spawnProcess = spawn, onEvent, onExit, onRequest,
  experimentalSteps = false, timeoutMs = 30_000, acpArgs, immediateUnload = false
}) {
  // ACP also uses newline-delimited JSON-RPC. Only internal launchers supply argv.
  const frameFor = acpArgs ? value => encode({jsonrpc:'2.0', ...value}) : encode;
  const pending = new Map();
  const serverRequests = new Set();
  const writes = new Set();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let child, starting, closing, terminal, exitInfo;
  let nextId = 0;
  let frame = Buffer.alloc(0);
  let frameLength = 0;
  let resolveExit;
  const exited = new Promise(resolve => { resolveExit = resolve; });

  function retire(error) {
    if (terminal) return;
    terminal = error;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(failure(error.code, error.message, { dispatched: true }));
    }
    pending.clear();
    serverRequests.clear();
    for (const finish of writes) finish(error);
    frame = Buffer.alloc(0);
    if (child?.stdin?.writable) child.stdin.end();
  }

  function finishExit(code, signal, spawnError) {
    if (exitInfo) return;
    const expected = terminal?.code === 'closed';
    const clean = expected && code === 0 && signal == null;
    let error = spawnError;
    if (!error && !clean) {
      error = terminal && !expected ? terminal : failure('exit', 'The app-server exited unexpectedly.');
    }
    exitInfo = { code, signal, expected, error };
    retire(error ?? failure('closed', 'The app-server client is closed.'));
    resolveExit(exitInfo);
    notify(onExit, exitInfo);
  }

  function write(frame) {
    if (terminal) return Promise.reject(terminal);
    return new Promise((resolve, reject) => {
      const ioError = failure('io', 'Could not write to the app-server.');
      const finish = error => {
        if (!writes.delete(finish)) return;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        retire(failure('timeout', 'Writing to the app-server timed out.'));
      }, timeoutMs);
      writes.add(finish);
      try {
        child.stdin.write(frame, error => {
          if (error) retire(ioError);
          else finish();
        });
      } catch {
        retire(ioError);
      }
    });
  }

  function sendRequest(method, params) {
    if (terminal) throw terminal;
    if (pending.size >= maxPending) throw failure('busy', 'Too many pending app-server requests.');
    const id = ++nextId;
    const payload = frameFor({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(failure('timeout', `App-server request timed out: ${method}.`, { dispatched: true }));
      }, acpArgs && method === 'session/prompt' ? 3600000 : timeoutMs);
      pending.set(id, { resolve, reject, timer });
      // A failed write retires the transport and rejects all RPCs still in flight.
      write(payload).catch(() => {});
    });
  }

  async function answerRequest({ id, method, params }) {
    let payload;
    try {
      if (!onRequest) {
        payload = frameFor({ id, error: { code: -32601, message: 'This client does not handle server requests.' } });
      } else {
        const result = await onRequest(method, params);
        if (result === undefined) throw new Error();
        payload = frameFor({ id, result });
        if (!Object.hasOwn(JSON.parse(payload), 'result')) throw new Error();
      }
    } catch {
      payload = frameFor({ id, error: { code: -32000, message: 'The client declined the server request.' } });
    }
    if (serverRequests.delete(id)) await write(payload);
  }

  function receive(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
    const hasId = Object.hasOwn(message, 'id');
    const hasResult = Object.hasOwn(message, 'result');
    const hasError = Object.hasOwn(message, 'error');
    if (Object.hasOwn(message, 'method')) {
      if (typeof message.method !== 'string' || !message.method || hasResult || hasError) return false;
      if (!hasId) {
        notify(onEvent, message.method, message.params);
      } else if (!validId(message.id) || serverRequests.has(message.id)) {
        return false;
      } else if (serverRequests.size >= maxPending) {
        write(frameFor({ id: message.id, error: { code: -32000, message: 'The client is busy.' } })).catch(() => {});
      } else {
        serverRequests.add(message.id);
        void answerRequest(message).catch(() => {});
      }
      return true;
    }
    if (!hasId || !validId(message.id) || hasResult === hasError) return false;
    if (hasError && (!Number.isSafeInteger(message.error?.code) || typeof message.error.message !== 'string')) {
      return false;
    }
    const call = pending.get(message.id);
    if (!call) return true; // The response may have arrived after its request timed out.
    pending.delete(message.id);
    clearTimeout(call.timer);
    if (hasError) {
      call.reject(failure('rpc', 'The app-server rejected the request.', {
        dispatched: true, rpcCode: message.error.code,
        ...(acpArgs && typeof message.error.data?.details === 'string' &&
          message.error.data.details.endsWith('is already owned by an active write handle') && {sessionBusy:true})
      }));
    } else {
      call.resolve(message.result);
    }
    return true;
  }

  function onData(chunk) {
    let start = 0;
    while (!terminal && start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const size = frameLength + end - start;
      if (size > maxFrameBytes) return retire(failure('too_large', 'The app-server message is too large.'));
      if (size > frame.length) {
        const larger = Buffer.allocUnsafe(Math.min(maxFrameBytes, Math.max(size, frame.length * 2)));
        frame.copy(larger, 0, 0, frameLength);
        frame = larger;
      }
      chunk.copy(frame, frameLength, start, end);
      frameLength = size;
      if (newline === -1) return;
      try {
        if (!receive(JSON.parse(decoder.decode(frame.subarray(0, frameLength))))) {
          throw new Error();
        }
      } catch {
        return retire(failure('protocol', 'The app-server sent an invalid message.'));
      }
      frameLength = 0;
      start = newline + 1;
    }
  }

  async function launch() {
    const args = acpArgs ?? ['app-server', '--listen', 'stdio://'];
    // Only this Web owner process should unload idle, unsubscribed threads immediately.
    if (!acpArgs && immediateUnload === true) args.unshift('-c', 'thread_unload_delay_secs=0');
    if (experimentalSteps === true) args.unshift('--enable', 'step_model_switching');
    const spawnError = failure('spawn', 'Could not start the official app-server.');
    try {
      child = spawnProcess(executable, args, { cwd, env, stdio: 'pipe', shell: false, windowsHide: true });
    } catch {
      finishExit(null, null, spawnError);
      throw spawnError;
    }
    child.on('error', () => {
      if (!child.pid) finishExit(null, null, spawnError);
      else retire(failure('io', 'The app-server process reported an error.'));
    });
    child.once('exit', (code, signal) => finishExit(code, signal));
    child.stdout.on('data', onData);
    child.stdout.once('end', () => {
      if (frameLength) retire(failure('protocol', 'The app-server sent an incomplete message.'));
      else retire(failure('exit', 'The app-server output closed unexpectedly.'));
    });
    child.stderr.resume();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on('error', () => retire(failure('io', 'The app-server stream reported an error.')));
    }
    if (acpArgs) return sendRequest('initialize', {
      protocolVersion: 1, clientCapabilities: {},
      clientInfo: {name:'tailagent',version:'0.2.0'}
    });
    await sendRequest('initialize', {
      clientInfo: { name: 'tailagent_phone_owner', version: '0.2.0' },
      capabilities: { experimentalApi: true }
    });
    await write(frameFor({ method: 'initialized', params: {} }));
    if (terminal) throw terminal;
  }

  return {
    start() {
      if (terminal) return Promise.reject(terminal);
      starting ??= launch().catch(error => {
        retire(error);
        throw error;
      });
      return starting;
    },
    async request(method, params) {
      if (terminal) throw terminal;
      if (!starting) throw failure('not_started', 'Start the app-server client before sending requests.');
      if (typeof method !== 'string' || !method || method === 'initialize' || method === 'initialized') {
        throw failure('protocol', 'Invalid app-server request method.');
      }
      if (method === 'turn/settings/update' && experimentalSteps !== true) {
        throw failure('disabled', 'Experimental step model switching is disabled.');
      }
      await starting;
      return sendRequest(method, params);
    },
    async cancelSession(sessionId) {
      if (!acpArgs || !starting || !sessionId) throw failure('protocol','No ACP session');
      await starting;
      await write(frameFor({method:'session/cancel',params:{sessionId}}));
    },
    async close() {
      if (exitInfo) {
        if (exitInfo.error) throw exitInfo.error;
        return;
      }
      retire(failure('closed', 'The app-server client is closed.'));
      if (!child) return;
      closing ??= new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(failure('shutdown', 'The app-server has not exited after its input closed.'));
        }, timeoutMs);
        exited.then(({ error }) => {
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        });
      });
      return closing;
    },
    get pid() { return exitInfo ? undefined : child?.pid; },
    get alive() { return !exitInfo && Boolean(child?.pid); }
  };
}
