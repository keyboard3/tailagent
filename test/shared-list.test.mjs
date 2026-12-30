import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../web/src/sharedList.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022
} }).outputText;
const { fetchSharedList, invalidateSharedList, recentSharedHead, resetSharedHeads, resolveUnread, extendSharedPages } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));

test('background snapshots have isolated JSON, fixed lifetimes and never serve a foreground reload', async t => {
  let now = 100, calls = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ indexedPaging: true, threads: [{ id: ++calls }] }));
  const get = async (path = '/threads', background = true, scope = 's', generation = 'g', root = '/cache') =>
    (await fetchSharedList(root, scope, generation, path, new AbortController().signal, background)).json();
  const first = await get();
  first.threads[0].id = 99;
  now += 3000;
  assert.equal(recentSharedHead('/cache', 's', 'g', 100), true);
  now += 2000;
  // A foreground poll can refresh pins while background readers still share a snapshot.
  assert.equal(recentSharedHead('/cache', 's', 'g', 100), false);
  assert.equal((await get()).threads[0].id, 1);
  now += 1000;
  assert.equal((await get()).threads[0].id, 2);
  assert.equal((await get('/threads', false)).threads[0].id, 3);
  await get('/threads', true, 'other');
  await get('/threads', true, 's', 'new');
  await get('/threads', true, 's', 'g', '/peer');
  assert.equal(calls, 6);
  await get('/threads?fast=1');
  now += 800;
  await get('/threads?fast=1');
  assert.equal(calls, 7);
  now += 701;
  await get('/threads?fast=1');
  assert.equal(calls, 8);
  for (const path of ['/unread?ticket=t', '/threads?cursor=more']) {
    await get(path);
    await get(path);
  }
  assert.equal(calls, 12);
  resetSharedHeads();
});

test('invalidated background requests cannot replace a later snapshot, even if the old response arrives last', async t => {
  const requests = setup(t);
  const get = () => fetchSharedList('/race', 's', 'g', '/threads', new AbortController().signal, true);
  const old = get();
  invalidateSharedList('/race', 's', 'g');
  const fresh = get();
  requests[1].resolve(Response.json({ indexedPaging: true, threads: [{ id: 'new' }] }));
  await fresh;
  requests[0].resolve(Response.json({ indexedPaging: true, threads: [] }));
  await assert.rejects(old, { name: 'AbortError' });
  assert.equal((await (await get()).json()).threads[0].id, 'new');
  resetSharedHeads();
  const retry = get();
  requests[2].resolve(new Response(null, { status: 403 }));
  assert.equal((await retry).status, 403);
  const recovered = get();
  requests[3].resolve(Response.json({ threads: [] }));
  await recovered;
  assert.equal(recentSharedHead('/race', 's', 'g', 0), false);
});

test('extension validates every boundary and restarts discovery if an older row moved', async () => {
  const head = { indexedPaging: true, threads: [{ id: 'a' }], nextCursor: 'normal' };
  const tail = { indexedPage: true, threads: [{ id: 'b' }], nextCursor: 'index:private' };
  const calls = [];
  let mismatch = false;
  const get = async path => {
    calls.push(path);
    if (path === '/threads?indexDepth=2') return { indexedPage: true, prefix: [['a'], [mismatch ? 'c' : 'b']], threads: [{ id: 'd' }] };
    if (path === '/threads') return head;
    if (path === '/threads?cursor=normal') return { threads: [{ id: 'c' }] };
    assert.fail(path);
  };
  const read = () => extendSharedPages([head, tail], get, () => true);
  assert.deepEqual((await read()).flatMap(p => p.threads.map(t => t.id)), ['a', 'b', 'd']);
  assert.deepEqual(calls.splice(0), ['/threads?indexDepth=2']);
  mismatch = true;
  assert.deepEqual((await read()).flatMap(p => p.threads.map(t => t.id)), ['a', 'c']);
  assert.deepEqual(calls, ['/threads?indexDepth=2', '/threads', '/threads?cursor=normal']);
  assert.equal(await extendSharedPages([head, tail], get, () => false), undefined);
});

test('late badges cannot overwrite a replaced page or resurrect an acknowledged reply', async () => {
  const reply = { turnId: 't', itemId: 'a' };
  const previous = ['a', 'b'].map(id => ({ id, unreadReply: reply }));
  for (const current of [false, true]) {
    const page = { threads: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], unreadTicket: 'key', unreadPending: ['a', 'c'] };
    const lookup = Promise.withResolvers();
    let published = 0, read = false;
    const pending = resolveUnread(page, previous, path => {
      assert.equal(path, '/unread?ticket=key');
      return lookup.promise;
    }, () => current, () => published++, row => {
      if (read && row.id === 'a' && row.unreadReply === reply) delete row.unreadReply;
    });
    assert.equal(page.threads[0].unreadReply, reply);
    assert.equal(page.threads[1].unreadReply, undefined);
    read = true;
    delete page.threads[0].unreadReply;
    lookup.resolve({ threads: [...previous, { id: 'c', unreadReply: reply }] });
    await pending;
    assert.equal(page.threads[0].unreadReply, undefined);
    assert.equal(page.threads[1].unreadReply, undefined);
    assert.equal(page.threads[2].unreadReply, current ? reply : undefined);
    assert.equal(published, Number(current));
  }
});

test('only shared discovery requests opt into deferred badges', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => { urls.push(url); return Response.json({}); });
  for (const path of ['/threads', '/threads?cursor=a%2Fb', '/threads?fast=1', '/unread?ticket=t']) {
    await fetchSharedList('/api', 's', 'g', path, new AbortController().signal);
  }
  assert.deepEqual(urls, ['/api/threads?deferUnread=1', '/api/threads?cursor=a%2Fb&deferUnread=1',
    '/api/threads?fast=1', '/api/unread?ticket=t']);
});

function setup(t) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', (_, { signal }) => {
    const pending = Promise.withResolvers();
    requests.push({ ...pending, signal });
    signal.addEventListener('abort', () => pending.reject(signal.reason));
    return pending.promise;
  });
  return requests;
}
const read = (controller = new AbortController(), root = '/a', scope = 's', generation = 'g', path = '/threads') =>
  fetchSharedList(root, scope, generation, path, controller.signal);

test('only overlapping requests share work and each reader owns its JSON', async t => {
  const requests = setup(t);
  const pair = [read(), read()];
  assert.equal(requests.length, 1);
  requests[0].resolve(Response.json({ threads: [{}] }));
  const [a, b] = await Promise.all(pair.map(async p => (await p).json()));
  a.threads[0].unread = true;
  assert.deepEqual(b.threads, [{}]);
  const next = [read(), read(undefined, '/b'), read(undefined, '/a', 'other'),
    read(undefined, '/a', 's', 'new'), read(undefined, '/a', 's', 'g', '/threads?fast=1')];
  assert.equal(requests.length, 6);
  for (const req of requests.slice(1)) req.resolve(new Response(null, { status: 403 }));
  for (const res of await Promise.all(next)) assert.equal(res.status, 403);
});

test('cancellation is per reader and the last cancellation frees the request', async t => {
  const requests = setup(t);
  const a = new AbortController(), b = new AbortController();
  const first = read(a), second = read(b);
  a.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(requests[0].signal.aborted, false);
  b.abort();
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(requests[0].signal.aborted, true);
  const retry = read();
  requests[1].resolve(Response.json([]));
  assert.ok((await retry).ok);
});

test('refresh replaces pending work and a failed request can be retried', async t => {
  const requests = setup(t);
  const old = read();
  invalidateSharedList('/a', 's', 'g');
  const fresh = read();
  requests[0].resolve(Response.json([]));
  await old;
  const joined = read();
  assert.equal(requests.length, 2);
  requests[1].reject(Error('offline'));
  await Promise.all([fresh, joined].map(p => assert.rejects(p, /offline/)));
  const retry = read();
  requests[2].resolve(Response.json([]));
  await retry;
});
