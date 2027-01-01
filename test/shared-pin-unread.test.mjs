import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createGateway } from '../src/gateway.mjs';
import { pinnedSection } from '../src/owner-pins.mjs';
import { createSharedWorkspace } from '../src/shared-workspace.mjs';

async function fixture(t, full) {
  const records = await mkdtemp(join(tmpdir(), 'pin-unread-'));
  t.after(() => rm(records, { recursive: true, force: true }));
  const id = randomUUID(), path = '/threads/' + id;
  const since = Math.floor(Date.now() / 1000) - 30;
  const marker = join(records, 'pin-unread-since');
  await writeFile(marker, '');
  await utimes(marker, since, since);
  const state = { viewer: 'guest', pinned: true, completedAt: since + 10, reads: 0, revision: 1 };
  const thread = () => ({
    id, source: 'vscode', parentThreadId: null, ephemeral: false, name: 'test',
    section: state.pinned ? { id: pinnedSection } : null, updatedAt: state.completedAt,
    status: { type: 'idle' }, canAcceptDirectInput: true
  });
  const page = data => ({ data, nextCursor: null });
  const gateway = createGateway({
    windows: false, sharedAvailable: async () => true, sharedGuard: async () => ({ ok: true }),
    identity: async () => ({ userId: state.viewer, accountId: 'team', sessionId: 'session-' + state.viewer }),
    allowedPins: async (ids, viewer) => new Set(['guest', 'owner'].includes(viewer.userId) && state.pinned ? ids : []),
    allowSharedPinWrites: full, allowSharedPinSession: full,
    transport: {
      close() {},
      async request(method, params) {
        if (method === 'thread/list') {
          const visible = (!params.currentAccountOnly || state.viewer === 'owner') && (!params.sectionId || state.pinned);
          return { ...page(visible ? [thread()] : []), readStates: { [id]: { revision: state.revision } } };
        }
        if (method === 'thread/turns/list') {
          state.reads++;
          state.onRead?.();
          return page([{ id: 'turn', status: state.status ?? 'completed', completedAt: state.completedAt,
            items: state.items ?? [{ id: 'reply', type: 'agentMessage', text: 'done' }] }]);
        }
        if (method === 'thread/read') return { thread: thread() };
        if (['project/list', 'thread/queue/list', 'model/list'].includes(method)) return page([]);
        throw Error(method);
      }
    }
  });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records, platform: 'darwin' });
  async function call(route, body) {
    const { generation } = await request.notificationStatus();
    return request(route, body, { generation, method: body ? 'POST' : 'GET' });
  }
  return { state, since, id, path, call, request, shared: gateway.shared };
}

const reply = { turnId: 'turn', itemId: 'reply' };
for (const full of [false, true]) {
  test('authorized pin uses per-account receipts without a native unread cursor, full session ' + full, async t => {
    const { state, call, request, shared, path, id } = await fixture(t, full);
    const list = async () => (await call('/threads?deferUnread=1')).threads[0];
    const unread = async () => request.unreadTurn((await request.notificationStatus()).scope, id);
    assert.equal((await call('/threads?fast=1')).threads[0].unreadReply, undefined);
    assert.equal(state.reads, 0);
    assert.deepEqual((await list()).unreadReply, reply);
    assert.equal((await list()).sharedPin, true);
    assert.equal(state.reads, 1);
    assert.deepEqual((await call(path)).unreadReply, reply);
    assert.equal(await unread(), reply.turnId);
    const pins = await shared.notificationPins();
    assert.equal((await shared.notificationThreads()).threads[0].sharedPin, true);
    assert.deepEqual(await shared.pageReplies(pins), [{ thread: { id }, ...reply, at: state.completedAt * 1000 }]);
    assert.deepEqual(await call(path + '/read', { ...reply, itemId: 'older' }), { cleared: false });
    assert.deepEqual(await call(path + '/read', reply), { cleared: true });
    assert.equal((await list()).unreadReply, undefined);
    assert.equal((await call(path)).unreadReply, undefined);
    assert.equal(await unread(), undefined);
    await request.markUnread((await request.notificationStatus()).scope, pins);
    assert.equal(pins[0].unreadReply, undefined);
    state.viewer = 'outsider';
    assert.equal(await list(), undefined);
    await assert.rejects(call(path + '/read', reply), { statusCode: 404 });
    state.viewer = 'owner';
    const own = await list();
    assert.equal(own.sharedPin, undefined);
    assert.deepEqual(own.unreadReply, reply);
    assert.deepEqual((await call(path)).unreadReply, reply);
    assert.equal(await unread(), reply.turnId);
    const { threads } = await shared.notificationThreads();
    assert.equal(threads.length, 1);
    assert.equal(threads[0].notificationPin, true);
    assert.equal(threads[0].sharedPin, undefined);
    await request.markUnread((await request.notificationStatus()).scope, threads);
    assert.deepEqual(threads[0].unreadReply, reply);
    assert.deepEqual(await call(path + '/read', reply), { cleared: true });
    state.viewer = 'guest';
    state.revision++;
    state.items = [{ type: 'agentMessage', id: 'second', text: 'new' }];
    assert.equal((await list()).unreadReply.itemId, 'second');
    assert.deepEqual(await call(path + '/read', reply), { cleared: false });
    state.pinned = false;
    assert.equal(await list(), undefined);
    assert.equal(await shared.resolveReadablePin(id), null);
    assert.deepEqual(await shared.pageReplies(threads), []);
    await assert.rejects(call(path + '/read', reply), { statusCode: 404 });
    await assert.rejects(call(path), { statusCode: 404 });
  });
}

test('pin cutover excludes old replies, hidden media and revocation during lookup', async t => {
  const { state, call, since, path, shared, id } = await fixture(t, false);
  state.completedAt = since - 1;
  assert.equal((await call('/threads')).threads[0].unreadReply, undefined);
  assert.equal(state.reads, 0);
  assert.equal((await call(path)).unreadReply, undefined);
  assert.equal(await shared.notificationReply(id), undefined);
  state.completedAt = since + 2;
  state.items = [{ type: 'imageGeneration', id: 'image', result: 'hidden' }];
  assert.equal((await call('/threads')).threads[0].unreadReply, undefined);
  assert.equal((await call(path)).unreadReply, undefined);
  state.items = undefined;
  state.onRead = () => { state.pinned = false; };
  assert.deepEqual((await call('/threads')).threads, []);
});
