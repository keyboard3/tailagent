import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { generateVAPIDKeys } from 'web-push';
import { createPush } from '../src/push.mjs';

test('共享置顶只投递当前账号仍可见的未读回复，普通列表重复命中也不携带详情', async t => {
  const base = join(import.meta.dirname, '../.tmp');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'shared-push-'));
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/test/pin',
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') }
  };
  const thread = { id: randomUUID(), title: 'secret title', pinned: true, updatedAt: Date.now() / 1000 };
  const item = { thread, turnId: 'from-desktop', itemId: 'answer', at: 0, preview: 'secret reply' };
  const ordinary = { thread: { id: randomUUID() }, turnId: 'ordinary', itemId: 'ordinary', at: 0 };
  const sent = [];
  let checks = 0, readable = false, unread = true, own = false;
  let failures = 0, unavailable = false, revoked = false;
  const shared = {
    available: async () => true,
    identity: async () => ({ userId: 'u', accountId: 'a', sessionId: 's' }),
    replies: async () => ({ replies: own ? [ordinary, item] : [ordinary] }),
    notificationPins: async () => {
      if (unavailable) {
        failures++;
        throw Error('offline');
      }
      return revoked ? [] : [{ ...thread, notificationPin: true }];
    },
    pageReplies: async rows => rows.length ? [item] : [],
    resolveReadablePin: async id => readable && id === thread.id ? thread : null
  };
  const workspace = {
    markUnread: async (scope, rows) => {
      checks++;
      if (unread && rows.length && scope === desktopScope) rows[0].unreadReply = item;
      return shared.pageReplies(rows);
    },
    unreadTurn: async (scope, id) => {
      return unread && scope === desktopScope && id === thread.id ? item.turnId : undefined;
    }
  };
  const service = await createPush({
    root, gateway: { shared, list: async () => ({
      threads: own && unavailable ? [{ ...thread, attention: 'waitingApproval' }] : []
    }) }, workspace, interval: 10, subject: 'mailto:test@example.test',
    send: async (_, payload) => { sent.push(JSON.parse(payload)); }
  });
  t.after(async () => { service.close(); await rm(root, { recursive: true, force: true }); });
  const desktopScope = await service.sharedScope();
  await service.handle({ action: 'subscribe', subscription }, { desktopScope });
  const until = async predicate => {
    const deadline = performance.now() + 3000;
    while (!predicate() && performance.now() < deadline) await wait(10);
    assert.ok(predicate());
  };
  item.at = Date.now() + 1;
  await until(() => checks >= 2);
  assert.equal(sent.length, 0);
  readable = true;
  await until(() => sent.length === 1);
  assert.equal(sent[0].destination, [desktopScope, thread.id, 'reply', item.turnId, item.itemId, item.at].join('/'));
  own = true;
  unread = false;
  item.turnId = 'from-phone';
  item.at++;
  const previous = checks;
  await until(() => checks > previous + 1);
  assert.equal(sent.length, 1);
  unread = true;
  await until(() => sent.length === 2);
  unavailable = true;
  item.turnId = 'blocked';
  item.at++;
  await until(() => failures >= 2);
  assert.equal(sent.length, 2);
  assert(!JSON.stringify(sent).includes('secret'));
  assert(sent.every(payload => !payload.details));
  unavailable = false;
  unread = false;
  ordinary.at = ++item.at;
  await until(() => sent.length === 3);
  assert.equal(sent[2].threadId, ordinary.thread.id);
  assert.equal(sent[2].count, 1);
  own = false;
  revoked = true;
  ordinary.at++;
  ordinary.turnId = 'after-revocation';
  await until(() => sent.length === 4);
  assert.equal(sent[3].count, 1);
  assert(!JSON.stringify(sent).includes('secret'));
});

test('shared notifications stay scoped, deduplicate both clients and stop on unsubscribe', async t => {
  const base = join(import.meta.dirname, '../.tmp');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'shared-push-'));
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/test/shared',
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') }
  };
  const sent = [];
  const account = { userId: 'u', accountId: 'a', sessionId: 'session' };
  const id = randomUUID();
  const item = { thread: { id }, turnId: 'desktop', itemId: 'first', at: 0 };
  let attention;
  let reads = 0;
  let switchDuringRead = false;
  const gateway = {
    shared: {
      available: async () => true,
      identity: async () => ({ ...account }),
      replies: async () => {
        reads++;
        if (switchDuringRead) account.accountId = 'b';
        return { replies: [item] };
      }
    },
    list: async () => ({ threads: [{ id, attention, running: Boolean(attention) }] })
  };
  const start = () => createPush({
    root, gateway, interval: 10, subject: 'mailto:test@example.test',
    send: async (_, payload) => { sent.push(JSON.parse(payload)); }
  });
  let service = await start();
  t.after(async () => { service.close(); await rm(root, { recursive: true, force: true }); });
  const desktopScope = await service.sharedScope();
  assert.equal(desktopScope, createHash('sha256').update(JSON.stringify(['u', 'a'])).digest('base64url'));
  const handle = action => service.handle({ action, subscription }, { desktopScope });
  const until = async condition => {
    const deadline = performance.now() + 3000;
    while (!condition() && performance.now() < deadline) await wait(10);
    assert.ok(condition());
  };
  await handle('subscribe');
  // Windows may spend more than a second protecting the initial state.
  item.at = Date.now() + 1;
  await until(() => sent.length === 1 && reads >= 3);
  service.close();
  service = await start();
  item.itemId = 'replayed';
  item.at++;
  attention = 'waitingApproval';
  await until(() => sent.length >= 2 && reads >= 6);
  assert.equal(sent[1].kind, 'waitingApproval');
  assert.equal(sent.length, 2);
  item.turnId = 'phone';
  item.at++;
  await until(() => sent.length === 3);
  assert.equal(sent[2].turnId, 'phone');
  switchDuringRead = true;
  item.turnId = 'other-account';
  item.at++;
  await until(() => account.accountId === 'b');
  await wait(50);
  assert.equal(sent.length, 3);
  await assert.rejects(handle('sync'), { statusCode: 403 });
  switchDuringRead = false;
  account.accountId = 'a';
  await handle('unsubscribe');
  await wait(50);
  assert.equal(sent.length, 3);
});
