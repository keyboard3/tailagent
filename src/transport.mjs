import { realpath, stat } from 'node:fs/promises';
import WebSocket from 'ws';

const historyMethods = new Set(['thread/items/read', 'thread/turns/list']);
const allowedMethods = new Set([
  'thread/name/set',
  ...historyMethods,
  'model/list',
  'project/list',
  'thread/list',
  'thread/section/move',
  'thread/read',
  'thread/queue/list',
  'thread/queue/add'
]);
const unavailable = () => new RpcError('官方服务暂不可用。');

class RpcError extends Error {
  constructor(message, { dispatched = false, rpcCode, responseTooLarge = false } = {}) {
    super(message);
    this.dispatched = dispatched;
    this.rpcCode = rpcCode;
    this.responseTooLarge = responseTooLarge;
  }
}

async function socketUrl(socketPath) {
  if (process.platform === 'win32' && typeof socketPath === 'object') {
    const {bridgeConnection} = await import('./windows-shared-bridge.mjs');
    return bridgeConnection(socketPath);
  }
  if (typeof socketPath !== 'string' || !socketPath.startsWith('/')) throw unavailable();
  const path = await realpath(socketPath);
  const info = await stat(path);
  if (!info.isSocket() || info.uid !== process.getuid?.() || /[:?#%\\\x00-\x20\x7f]/.test(path)) {
    throw unavailable();
  }
  return {url:`ws+unix://localhost${path}:/rpc`};
}

export function createTransport(socketPath, { timeoutMs = 4_000, historyOnly = false, sharedOnly = false, sharedEvents } = {}) {
  const methods = historyOnly ? historyMethods : sharedOnly
    ? new Set(['thread/start', 'thread/settings/update', 'accountSession/list', 'mcpServerStatus/list', 'account/read', 'account/rateLimits/read',
      'project/list', 'project/create', 'project/delete',
      'thread/name/set', 'thread/section/move', 'thread/resume', 'thread/revert', 'turn/start', 'turn/steer', 'turn/interrupt']) : allowedMethods;
  let current;
  let closed = false;

  function disconnect(connection, responseTooLarge = false) {
    if (current === connection) {
      current = undefined;
      sharedEvents?.reset();
    }
    for (const call of connection.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new RpcError('官方服务连接中断。', { dispatched: true, responseTooLarge }));
    }
    connection.pending.clear();
    connection.ws?.terminate();
  }

  function requestOn(connection, method, params) {
    if (current !== connection || connection.ws.readyState !== WebSocket.OPEN ||
        connection.pending.size >= 32) return Promise.reject(unavailable());
    const id = ++connection.id;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => disconnect(connection), timeoutMs);
      connection.pending.set(id, { resolve, reject, timer });
      try {
        connection.ws.send(payload, error => {
          if (error && connection.pending.has(id)) disconnect(connection);
        });
      } catch {
        // Treat a failure once send is invoked as potentially delivered.
        disconnect(connection);
      }
    });
  }

  function receive(connection, raw) {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      disconnect(connection);
      return;
    }
    if (!message || current !== connection) return;
    if (Object.hasOwn(message, 'method')) {
      if (sharedOnly && sharedEvents) {
        sharedEvents.receive(message, result => new Promise((resolve, reject) => {
          if (current !== connection || connection.ws.readyState !== WebSocket.OPEN) return reject(unavailable());
          connection.ws.send(JSON.stringify({ id: message.id, result }), error => error ? reject(unavailable()) : resolve());
        }));
      }
      return;
    }
    const call = connection.pending.get(message.id);
    if (!call) return;
    connection.pending.delete(message.id);
    clearTimeout(call.timer);
    if (Object.hasOwn(message, 'error') || !Object.hasOwn(message, 'result')) {
      call.reject(new RpcError('官方服务未确认请求。', {
        dispatched: true,
        rpcCode: message.error?.code
      }));
    } else {
      call.resolve(message.result);
    }
  }

  async function initialize(connection) {
    try {
      const {url,createConnection} = await socketUrl(socketPath);
      if (current !== connection) throw unavailable();
      const ws = new WebSocket(url, {
        createConnection,
        handshakeTimeout: timeoutMs,
        // History can carry Base64-encoded inline copies of uploaded images.
        maxPayload: (historyOnly ? 36 : 8) * 1024 * 1024,
        perMessageDeflate: false,
        followRedirects: false
      });
      connection.ws = ws;
      ws.on('message', raw => receive(connection, raw));
      await new Promise((resolve, reject) => {
        function fail(error) {
          reject(unavailable());
          disconnect(connection, historyOnly && error?.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH');
        }
        ws.once('open', resolve);
        ws.on('error', fail);
        ws.once('close', fail);
      });
      const result = await requestOn(connection, 'initialize', {
        clientInfo: { name: 'codex_web_mobile', version: '0.0.1' },
        capabilities: { experimentalApi: true }
      });
      if (typeof result?.userAgent !== 'string' || !/\b\d+\.\d+\.\d+\b/.test(result.userAgent)) {
        throw unavailable();
      }
      await new Promise((resolve, reject) => {
        ws.send(JSON.stringify({ method: 'initialized', params: {} }), error => {
          if (error) reject(error);
          else resolve();
        });
      });
      return connection;
    } catch {
      disconnect(connection);
      throw unavailable();
    }
  }

  return {
    async request(method, params) {
      if (!methods.has(method) || closed) throw unavailable();
      if (!current) {
        current = { id: 0, pending: new Map() };
        current.ready = initialize(current);
      }
      return requestOn(await current.ready, method, params);
    },
    close() {
      closed = true;
      if (current) disconnect(current);
    }
  };
}
