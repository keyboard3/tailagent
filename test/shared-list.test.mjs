import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../web/src/sharedList.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022
} }).outputText;
const { fetchSharedList, invalidateSharedList, resolveUnread } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));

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
