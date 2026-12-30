import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { generateVAPIDKeys } from 'web-push';
import { createPush } from '../src/push.mjs';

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
