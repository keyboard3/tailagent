import { realpath, stat } from 'node:fs/promises';
import WebSocket from 'ws';

const safeReason = (reason) => ({ ok: false, reason });

export async function probeDaemon(socketPath, { timeoutMs = 4000 } = {}) {
  if (typeof socketPath !== 'string' || !socketPath.startsWith('/')) return safeReason('invalid socket path');
  let path;
  try {
    path = await realpath(socketPath);
    const info = await stat(path);
    if (!info.isSocket()) return safeReason('path is not a socket');
    if (process.getuid && info.uid !== process.getuid()) return safeReason('socket owner mismatch');
  } catch {
    return safeReason('socket unavailable');
  }

  if (/[:?#%]/.test(path)) return safeReason('unsupported socket path');
  return new Promise(resolve => {
    const ws = new WebSocket(`ws+unix://localhost${path}:/rpc`, { maxPayload: 1024 * 1024 });
    const timer = setTimeout(() => finish(safeReason('probe timed out')), timeoutMs);
    let done = false, id = 0, version, loadedCount = 0;
    const seen = new Set();
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.terminate();
      resolve(result);
    }
    function list(cursor) {
      ws.send(JSON.stringify({id: ++id, method:'thread/loaded/list', params:{cursor, limit:100}}));
    }
    ws.on('error', () => finish(safeReason('daemon connection failed')));
    ws.on('close', () => finish(safeReason('daemon disconnected')));
    ws.on('open', () => {
      const clientInfo = { name:'codex_web_mobile_probe', version:'0.0.1' };
      ws.send(JSON.stringify({id: ++id, method:'initialize', params:{clientInfo, capabilities:{experimentalApi:true}}}));
    });
    ws.on('message', raw => {
      if (done) return;
      let msg;
      try { msg = JSON.parse(raw.toString()); }
      catch { return finish(safeReason('invalid daemon response')); }
      if (msg?.method || msg?.id !== id) return;
      const r = msg.result;
      if (msg.error || !r) return finish(safeReason('daemon rejected request'));
      if (id === 1) {
        version = typeof r.userAgent === 'string' && r.userAgent.match(/\b\d+\.\d+\.\d+[\w.-]*/)?.[0];
        if (!version) return finish(safeReason('unknown daemon version'));
        ws.send(JSON.stringify({method:'initialized',params:{}}));
        return list(null);
      }
      if (!Array.isArray(r.data) || !r.data.every(x => typeof x === 'string'))
        return finish(safeReason('invalid thread list'));
      loadedCount += r.data.length;
      const next = r.nextCursor;
      if (next == null) return finish({ok:true, version, loadedCount});
      if (!next || typeof next !== 'string' || seen.has(next)) return finish(safeReason('invalid cursor'));
      seen.add(next);
      list(next);
    });
  });
}
