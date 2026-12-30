import { readFileSync } from 'node:fs';
import { Agent } from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { localPath } from './install-root.mjs';

function readProxyFile(path) {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw new Error('Unable to read Web Push proxy configuration');
  }
}

function parseProxy(value) {
  try {
    const url = new URL(value);
    if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\?#]/.test(value) || url.pathname !== '/') {
      throw new Error();
    }
    const headers = {};
    if (url.username || url.password) {
      const credentials = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`;
      url.username = '';
      url.password = '';
    }
    return { url, headers };
  } catch {
    throw new Error('Invalid Web Push proxy URL. Expected an HTTP or HTTPS proxy origin');
  }
}

class PushProxyAgent extends Agent {
  #abort = new AbortController();
  #pending = new Set();
  #proxy;

  constructor(url, headers) {
    super({ rejectUnauthorized: true });
    this.#proxy = new HttpsProxyAgent(url, {
      headers,
      rejectUnauthorized: true,
      signal: this.#abort.signal,
    });
  }

  addRequest(request, options) {
    // web-push requires an https.Agent. Delegate the connection and pool to the CONNECT agent.
    this.#pending.add(request);
    const connected = () => this.#pending.delete(request);
    request.once('socket', connected);
    request.once('close', connected);
    request.once('proxyConnect', ({ statusCode }) => {
      // A proxy's 404 or 410 must never be treated as an expired push subscription.
      if (statusCode !== 200) request.destroy(new Error(`Web Push proxy CONNECT failed (${statusCode})`));
    });
    this.#proxy.addRequest(request, { ...options, rejectUnauthorized: true });
  }

  destroy() {
    // CONNECT sockets join the delegate's pool after tunneling succeeds.
    if (this.#pending.size) this.#abort.abort();
    this.#proxy.destroy();
    super.destroy();
  }
}

export function createPushAgent({ proxyFile = localPath('push/proxy.txt'), env = process.env } = {}) {
  const value = env.TAILAGENT_PUSH_PROXY?.trim() || readProxyFile(proxyFile);
  if (!value) return new Agent({ rejectUnauthorized: true });
  const { url, headers } = parseProxy(value);
  return new PushProxyAgent(url, headers);
}
