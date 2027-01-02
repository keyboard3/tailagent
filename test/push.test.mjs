import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { generateVAPIDKeys } from 'web-push';
import { createPush } from '../src/push.mjs';
import { unprotectPushState } from '../src/windows-push-state.mjs';

const subject = 'mailto:notices@example.test';
const windows = process.platform === 'win32';

function subscription(id, host = 'fcm.googleapis.com') {
  return {
    endpoint: `https://${host}/test/${id}`,
    expirationTime: null,
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') }
  };
}

function reply(id, at, threadId = id) {
  return { thread: { id: String(threadId), title: 'PRIVATE_TITLE' }, turnId: `turn-${id}`, itemId: `item-${id}`, at, text: 'PRIVATE_BODY' };
}

function seen(reply, unread) {
  return { threadId: reply.thread.id, turnId: reply.turnId, itemId: reply.itemId, at: reply.at, unread };
}

async function until(condition) {
  const deadline = performance.now() + (windows ? 30_000 : 1_000);
  while (performance.now() < deadline) {
    if (await condition()) return;
    await wait(windows ? 75 : 5);
  }
  assert.fail('the expected push state did not arrive');
}

async function fixture(t, send) {
  const temporary = join(import.meta.dirname, '../.tmp');
  await mkdir(temporary, { recursive: true });
  const parent = await mkdtemp(join(temporary, 'push-test-'));
  const root = join(parent, 'state');
  const state = { now: 1_800_000_000_500, polls: 0, replies: [] };
  t.mock.method(Date, 'now', () => state.now);
  const sent = [];
  const gateway = { async replies() { state.polls++; return { now: state.now, replies: state.replies }; } };
  const services = [];
  const start = async () => {
    const service = await createPush({ gateway, root, subject, interval: 8, async send(device, payload, options) {
      sent.push({ endpoint: device.endpoint, payload: JSON.parse(payload), options });
      return send?.(device, JSON.parse(payload), options);
    } });
    services.push(service);
    return service;
  };
  t.after(async () => {
    for (const service of services) service.close();
    await rm(parent, { recursive: true, force: true });
  });
  const readState = () => readFile(join(root, 'state.json'), 'utf8');
  let previousVersion;
  let previousContents;
  let previousState;
  const persisted = async () => {
    const { ino, mtimeNs, size } = await stat(join(root, 'state.json'), { bigint: true });
    const version = `${ino}:${mtimeNs}:${size}`;
    if (version === previousVersion) return previousState;
    const contents = await readState();
    if (contents !== previousContents) {
      previousState = JSON.parse(windows ? await unprotectPushState(contents) : contents);
      previousContents = contents;
    }
    previousVersion = version;
    return previousState;
  };
  return { parent, root, state, sent, start, persisted, readState, gateway };
}

test('test push requires a bound subscription and reports provider outcomes', async t => {
  let code = 201;
  const { start, state, sent } = await fixture(t, () => ({statusCode: code}));
  const service = await start();
  const device = subscription('test');
  const send = () => service.handle({action:'test', subscription:device});
  await assert.rejects(send(), {pushReason:'unbound'});
  await service.handle({action:'subscribe', subscription:device});
  assert.equal((await send()).sent, true);
  assert.deepEqual(sent[0].payload, {kind:'test'});
  await assert.rejects(send(), {pushReason:'limited'});
  for (const [status, pushReason] of [[undefined,'network'], [403,'rejected'], [410,'expired']]) {
    state.now += 11000;
    code = status;
    await assert.rejects(send(), {pushReason});
  }
  await assert.rejects(send(), {pushReason:'unbound'});
});

test('new and restored subscriptions receive previews without saving reply text', async t => {
  const { start, state, sent, persisted } = await fixture(t);
  const service = await start();
  await service.handle({action:'subscribe',subscription:subscription('existing')});
  service.close();
  const restored = await start();
  await restored.handle({action:'subscribe',subscription:subscription('new')});
  state.now += 1000;
  state.replies = [{ ...reply(1,state.now), preview:'第一行\n第二行' }];
  await until(() => sent.length === 2);
  for (const { payload } of sent) assert.deepEqual(payload.details,{title:'PRIVATE_TITLE',text:'第一行 第二行'});
  await until(async () => (await persisted()).devices.every(d => d.recent.length === 1));
  assert.doesNotMatch(JSON.stringify(await persisted()), /PRIVATE_TITLE|第一行/);
});

test('task notices link to their turn and deduplicate by slot independently of replies', async t => {
  const { start, state, gateway, sent, persisted } = await fixture(t);
  const threadId = '12345678-aaaa-bbbb-cccc-123456789012';
  const events = [];
  gateway.taskNotifications = async () => ({events});
  const service = await start();
  await service.handle({action:'subscribe', subscription:subscription('task')});
  events.push({threadId,turnId:'old',kind:'failed',at:state.now});
  state.now += 1000;
  for (const [slot,kind] of ['longRunning','longRunning','interrupted','failed'].entries()) {
    events.push({threadId,turnId:'private',kind,at:state.now,slot});
    await until(async () => (await persisted()).devices[0].taskSeen?.length === slot+1);
    assert.deepEqual(sent[slot].payload,{kind,threadId,destination:`mac/${threadId}/${kind}/private`,details:{title:"会话 789012",text:""}});
  }
  assert.equal(sent.length,4);
  assert.deepEqual((await persisted()).devices[0].recent,[]);
});

test('validates requests, bounds devices, and keeps push state private', async t => {
  const { parent, root, state, start, persisted, readState } = await fixture(t);
  const service = await start();
  const device = subscription(0);
  await wait(25);
  assert.equal(state.polls, 0);
  if (!windows) {
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    assert.equal((await stat(join(root, 'state.json'))).mode & 0o777, 0o600);
  }
  assert.deepEqual(Object.keys(service).sort(), ['close', 'handle', 'hermes', 'publicKey']);
  assert.equal(service.publicKey.length, 87);
  const request = { action: 'subscribe', subscription: device };
  for (const endpoint of [
    'http://fcm.googleapis.com/test', 'https://localhost/test', 'https://fcm.googleapis.com.bad.test/test',
    'https://fcm.googleapis.com:444/test', 'https://fcm.googleapis.com:443/test',
    'https://user@fcm.googleapis.com/test', 'https://@fcm.googleapis.com/test',
    'https://fcm.googleapis.com/test#token', 'https://fcm.googleapis.com/test\\token'
  ]) {
    await assert.rejects(service.handle({ ...request, subscription: { ...device, endpoint } }), { statusCode: 400 });
  }
  const invalidPoint = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url');
  for (const value of [null, { ...request, action: 'unknown' }, { ...request, seen: [null] },
    { ...request, seen: [{ ...seen(reply(0, state.now), true), unread: 1 }] },
    { ...request, seen: [seen(reply(0, state.now + 61_000), true)] },
    { ...request, subscription: { ...device, keys: { ...device.keys, p256dh: invalidPoint } } },
    { ...request, subscription: { ...device, keys: { ...device.keys, auth: `${device.keys.auth}==` } } }
  ]) {
    await assert.rejects(service.handle(value), { statusCode: 400 });
  }
  assert.deepEqual(await service.handle({ ...request, action: 'sync' }), { subscribed: false });
  assert.deepEqual(await service.handle(request), { subscribed: true });
  if (windows) {
    const protectedState = await readState();
    assert.match(protectedState, /^dpapi-v1:/);
    assert.throws(() => JSON.parse(protectedState), SyntaxError);
    assert.equal(protectedState.includes(device.endpoint), false);
    const { vapid, devices } = await persisted();
    assert.equal(vapid.publicKey, service.publicKey);
    assert.equal(protectedState.includes(vapid.privateKey), false);
    assert.deepEqual(devices[0].subscription, device);
  }
  await assert.rejects(service.handle({ ...request, subscription: { ...device, keys: subscription(9).keys } }), { statusCode: 409 });
  const other = ['web.push.apple.com', 'updates.push.services.mozilla.com', ...Array(5).fill('fcm.googleapis.com')];
  await Promise.all(other.map((host, index) => service.handle({ action: 'subscribe', subscription: subscription(index + 1, host) })));
  await assert.rejects(service.handle({ action: 'subscribe', subscription: subscription(10) }), { statusCode: 429 });
  assert.deepEqual(await service.handle({ ...request, action: 'unsubscribe' }), { subscribed: false });
  assert.deepEqual(await service.handle({ ...request, action: 'sync' }), { subscribed: false });

  if (!windows) {
    const insecure = join(parent, 'insecure');
    await mkdir(insecure, { mode: 0o755 });
    // A restrictive process umask would otherwise make the empty fixture private.
    await chmod(insecure, 0o755);
    await assert.rejects(createPush({ gateway: {}, root: insecure, subject }), /本地状态/);
  }
  const linked = join(parent, 'linked');
  await symlink(root, linked, windows ? 'junction' : 'dir');
  await assert.rejects(createPush({ gateway: {}, root: `${linked}/`, subject }), /本地状态/);
});

test('delivers post-subscription replies per device and includes foreground unread state in the count', async t => {
  const { state, sent, start, persisted } = await fixture(t);
  const service = await start();
  const foreground = subscription(0);
  const background = subscription(1);
  const old = reply(0, state.now - 1000);
  const sameMillisecond = reply(1, state.now);
  state.replies = [old, sameMillisecond];
  await service.handle({ action: 'subscribe', subscription: foreground });
  await service.handle({ action: 'subscribe', subscription: background });
  assert.equal(sent.length, 0);
  const delivered = reply(2, ++state.now);
  const syncUnread = reply(3, state.now);
  const syncRead = reply(4, state.now);
  await service.handle({ action: 'sync', subscription: foreground,
    seen: [seen(syncUnread, true), seen(syncRead, false), seen(syncRead, true)] });
  state.replies = [old, sameMillisecond, delivered, syncUnread, syncRead];
  await until(async () => (await persisted()).devices[1].recent.length === 3);
  assert.equal(sent.length, 4);
  const phone = sent.filter(event => event.endpoint === foreground.endpoint);
  assert.equal(phone.length, 1);
  assert.deepEqual(phone[0].payload, { threadId: '2', turnId: 'turn-2', itemId: 'item-2', at: state.now, count: 2, details: { title: 'PRIVATE_TITLE', text: '' } });
  assert.equal(phone[0].options.TTL, 120);
  assert.equal(phone[0].options.timeout, 5000);
  assert.equal(phone[0].options.vapidDetails.subject, subject);
  assert.equal(phone[0].options.vapidDetails.publicKey, service.publicKey);
  assert.equal(sent.filter(event => event.endpoint === background.endpoint).every(event => event.payload.count === 3), true);
});

test('keeps the VAPID key and deduplicates across restart, including distinct replies in the same second', async t => {
  const { state, sent, start, persisted } = await fixture(t);
  const device = subscription(0);
  const initial = await start();
  await initial.handle({ action: 'subscribe', subscription: device });
  const older = reply('older', ++state.now, 'thread');
  const newer = reply('newer', state.now, 'thread');
  state.replies = [older];
  await until(async () => (await persisted()).devices[0].recent[0]?.itemId === older.itemId);
  state.replies = [newer];
  await until(async () => (await persisted()).devices[0].recent[0]?.itemId === newer.itemId);
  await initial.handle({ action: 'sync', subscription: device, seen: [seen(older, false),
    seen(reply('past', newer.at - 1, 'thread'), false)] });
  assert.equal((await persisted()).devices[0].recent[0].unread, true);
  initial.close();
  const restarted = await start();
  assert.equal(restarted.publicKey, initial.publicKey);
  state.replies = [older];
  const polls = state.polls;
  await until(() => state.polls > polls + 1);
  assert.deepEqual(sent.map(event => event.payload.itemId), [older.itemId, newer.itemId]);
});

test('cleans up gone devices, backs off transient failures, and treats redirects as terminal responses', async t => {
  let attempts = 0;
  const { state, sent, start, persisted } = await fixture(t, device => {
    const token = new URL(device.endpoint).pathname;
    if (token.endsWith('/404')) throw { statusCode: 404 };
    if (token.endsWith('/410')) throw { statusCode: 410 };
    if (token.endsWith('/redirect')) throw { statusCode: 302, headers: { location: 'https://private.example.test/' } };
    if (!attempts++) throw { statusCode: 429, headers: { 'retry-after': '60' } };
    return { statusCode: 201 };
  });
  const service = await start();
  const gone = [subscription(404), subscription(410)];
  const throttled = subscription('throttled');
  const redirect = subscription('redirect');
  for (const subscription of [...gone, throttled, redirect]) await service.handle({ action: 'subscribe', subscription });
  state.replies = [reply(0, ++state.now)];
  await until(async () => {
    const { devices } = await persisted();
    return devices.length === 2 && devices.some(device => device.subscription.endpoint === redirect.endpoint && device.recent.length);
  });
  for (const subscription of gone) assert.deepEqual(await service.handle({ action: 'sync', subscription }), { subscribed: false });
  const polls = state.polls;
  state.now += 59_000;
  await until(() => state.polls > polls + 1);
  assert.equal(attempts, 1);
  assert.equal(sent.length, 4);
  state.now += 2000;
  await until(async () => (await persisted()).devices.every(device => device.recent.length === 1));
  assert.equal(attempts, 2);
  assert.equal(sent.length, 5);
});
