import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { once } from 'node:events';
import { resolve } from 'node:path';
const tmpdir = () => resolve('.tmp');
await mkdir(tmpdir(), {recursive:true});
import { join } from 'node:path';
import { probeDaemon } from '../src/probe.mjs';

test('rejects invalid and missing socket paths without leaking path data', async () => {
  assert.equal((await probeDaemon('relative')).ok, false);
  const dir = await mkdtemp(join(tmpdir(), 'probe-'));
  try {
    const result = await probeDaemon(join(dir, 'missing'));
    assert.deepEqual(result, { ok: false, reason: 'socket unavailable' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('rejects regular files as sockets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'probe-'));
  try {
    const file = join(dir, 'file');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, 'x');
    assert.deepEqual(await probeDaemon(file), { ok: false, reason: 'path is not a socket' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('isolated cold start, pagination, failed connection and recovery on same socket', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'p-'));
  const path = join(dir, 's');
  const server = createServer();
  const wss = new WebSocketServer({server});
  t.after(async () => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
    await rm(dir,{recursive:true,force:true});
  });
  let mode = 'normal';
  const methods = [];
  wss.on('connection', ws => ws.on('message', raw => {
    const {id, method, params} = JSON.parse(raw);
    methods.push(method);
    if (mode === 'close') return ws.terminate();
    if (mode === 'timeout' || method === 'initialized') return;
    const result = method === 'initialize' ? {userAgent:'Codex Desktop/0.177.1 (private)'}
      : {data:['test'], nextCursor: mode === 'loop' || !params.cursor ? 'more' : null};
    ws.send(JSON.stringify({id,result}));
  }));
  async function start() { server.listen(path); await once(server,'listening'); }
  const good = {ok:true,version:'0.177.1',loadedCount:2};
  await start();
  assert.deepEqual(await probeDaemon(path),good);
  assert.deepEqual(methods,['initialize','initialized','thread/loaded/list','thread/loaded/list']);
  for (mode of ['loop','timeout','close']) assert.equal((await probeDaemon(path,{timeoutMs:200})).ok,false);
  mode = 'normal';
  await new Promise(resolve=>server.close(resolve));
  assert.equal((await probeDaemon(path)).ok,false);
  await start();
  assert.deepEqual(await probeDaemon(path),good);
});
