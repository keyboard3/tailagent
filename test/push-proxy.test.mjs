import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Agent } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sendNotification } from 'web-push';
import { createPushAgent } from '../src/push-proxy.mjs';

async function proxyFile(t) {
  const root = await mkdtemp(join(tmpdir(), 'tailagent-push-proxy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'proxy.txt');
}

async function mockProxy(t) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { server, origin: `127.0.0.1:${server.address().port}` };
}

test('missing proxy configuration gives web-push a direct HTTPS agent', async t => {
  const agent = createPushAgent({ proxyFile: await proxyFile(t), env: {} });
  t.after(() => agent.destroy());
  assert.equal(agent.constructor, Agent);
  assert.equal(agent.options.rejectUnauthorized, true);
});

test('web-push uses the configured CONNECT proxy and rejects proxy status as a transport failure', { timeout: 5000 }, async t => {
  const { server, origin } = await mockProxy(t);
  const file = await proxyFile(t);
  await writeFile(file, `\ufeffhttp://${origin}\r\n`);
  server.on('connect', (_request, socket) => {
    socket.end('HTTP/1.1 410 Gone\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  const endpoint = 'https://push.example.test/path';
  const options = [
    { env: {}, authorization: undefined },
    { env: { TAILAGENT_PUSH_PROXY: `http://user:p%40ss@${origin}` }, authorization: 'Basic dXNlcjpwQHNz' },
  ];
  for (const { env, authorization } of options) {
    const agent = createPushAgent({ proxyFile: file, env });
    assert.ok(agent instanceof Agent);
    try {
      const connected = once(server, 'connect');
      const sent = sendNotification({ endpoint }, null, { agent });
      await assert.rejects(sent, error => error.statusCode === undefined && /CONNECT failed \(410\)/.test(error.message));
      const [request] = await connected;
      assert.equal(request.url, 'push.example.test:443');
      assert.equal(request.headers['proxy-authorization'], authorization);
    } finally {
      agent.destroy();
    }
  }
});

test('destroying the HTTPS agent closes a stalled proxy tunnel', { timeout: 5000 }, async t => {
  const { server, origin } = await mockProxy(t);
  const agent = createPushAgent({ env: { TAILAGENT_PUSH_PROXY: `http://${origin}` } });
  const connected = once(server, 'connect');
  const sent = sendNotification({ endpoint: 'https://push.example.test/path' }, null, { agent });
  const rejected = assert.rejects(sent);
  const [, socket] = await connected;
  const ended = once(socket, 'end');
  socket.resume();
  agent.destroy();
  await rejected;
  await ended;
  socket.end();
});

test('invalid proxy values produce a configuration error without echoing credentials', async t => {
  const file = await proxyFile(t);
  await writeFile(file, 'http://127.0.0.1:8080');
  assert.throws(
    () => createPushAgent({ proxyFile: file, env: { TAILAGENT_PUSH_PROXY: 'socks5://user:secret@127.0.0.1:8080' } }),
    { message: 'Invalid Web Push proxy URL. Expected an HTTP or HTTPS proxy origin' },
  );
});
