import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { generateVAPIDKeys } from 'web-push';
import { createPush } from '../src/push.mjs';

const check = async () => {};
const connection = () => ({ epoch: randomUUID() });
const subscription = () => ({
  endpoint: 'https://fcm.googleapis.com/test/' + randomUUID(), expirationTime: null,
  keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') }
});
const event = p => ({ epoch: p.epoch, id: randomUUID(), kind: 'waiting', threadId: randomBytes(32).toString('base64url') });

async function fixture(t, send) {
  const temporary = resolve(import.meta.dirname, '../.tmp');
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(resolve(temporary, 'hermes-push-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.TAILAGENT_PUSH_PROXY = 'https://proxy.invalid';
  const sent = [];
  const push = await createPush({ gateway: {}, root, subject: 'mailto:example@example.test',
    send: async (target, payload, options) => {
      sent.push({ target, payload: JSON.parse(payload), options });
      return send?.();
    } });
  t.after(() => push.close());
  const p = connection();
  const device = subscription();
  const configure = (mode, sub = device, verify = check) =>
    push.hermes.configure(p, { mode, subscription: sub }, verify);
  return { push, p, device, configure, sent, state: () => readFile(resolve(root, 'state.json')) };
}

test('Hermes pushes only new, opaque connection events and stays independent from Codex', async t => {
  const { push, p, device, configure, sent, state } = await fixture(t);
  const old = event(p);
  const initial = await state();
  await push.hermes.notify(p, old);
  assert.equal(push.hermes.publicKey, push.publicKey);
  assert.deepEqual(await configure('enable'), { enabled: true });
  assert.deepEqual(await push.handle({ action: 'sync', subscription: device }), { subscribed: false });
  await push.hermes.notify(p, old);
  const fresh = { ...event(p), title: 'private', text: 'private' };
  await push.hermes.notify(connection(), fresh);
  await push.hermes.notify(p, { ...event(p), threadId: '../bad' });
  await Promise.all([push.hermes.notify(p, fresh), push.hermes.notify(p, fresh)]);
  assert.equal(sent.length, 1);
  const [{ target, payload, options }] = sent;
  assert.deepEqual(target, device);
  assert.deepEqual(payload, { kind: 'hermes', destination: 'hermes/' + p.epoch + '/' + fresh.threadId, eventId: payload.eventId });
  assert.match(payload.eventId, /^[a-f0-9-]{36}$/);
  assert.notEqual(payload.eventId, fresh.id);
  assert.equal(options.vapidDetails.publicKey, push.publicKey);
  assert.ok(options.agent);
  assert.deepEqual(await state(), initial);
  await push.handle({ action: 'subscribe', subscription: device });
  await configure('disable');
  assert.deepEqual(await push.handle({ action: 'sync', subscription: device }), { subscribed: true });
  assert.deepEqual(await configure('status'), { enabled: false });
  await configure('enable');
  await push.handle({ action: 'unsubscribe', subscription: device });
  assert.deepEqual(await configure('status'), { enabled: true });
});

test('Hermes rejects invalid endpoints, expired devices, missing authorization and excess grants', async t => {
  const { configure, device } = await fixture(t);
  await assert.rejects(configure('enable', { ...device, endpoint: 'https://untrusted.invalid/key' }), { reason: 'provider' });
  assert.deepEqual(await configure('enable', { ...device, expirationTime: 1 }), { enabled: false });
  await assert.rejects(configure('enable', device, async () => { throw new Error('invalid'); }), /invalid/);
  assert.deepEqual(await configure('status'), { enabled: false });
  await configure('enable');
  await assert.rejects(configure('disable', { ...device, keys: subscription().keys }), { statusCode: 409 });
  for (let i = 1; i < 8; i++) await configure('enable', subscription());
  await assert.rejects(configure('enable', subscription()), { statusCode: 429 });
});

test('Hermes rechecks authorization before delivery and cleans up expired subscriptions', async t => {
  const { push, p, device, configure, sent } = await fixture(t, () => ({ statusCode: 410 }));
  let authorized = true;
  await configure('enable', device, async () => { if (!authorized) throw new Error('invalid'); });
  authorized = false;
  await push.hermes.notify(p, event(p));
  assert.deepEqual(await configure('status'), { enabled: false });
  assert.equal(sent.length, 0);
  await configure('enable');
  await push.hermes.notify(p, { ...event(p), kind: 'completed' });
  assert.equal(sent.length, 1);
  assert.deepEqual(await configure('status'), { enabled: false });
});

test('Hermes release invalidates pending checks, queued sends and new configuration', async t => {
  const { push, p, device, configure, sent } = await fixture(t);
  let ready, resume;
  const waiting = new Promise(resolve => { ready = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  let first = true;
  await configure('enable', device, async () => {
    if (first) { first = false; return; }
    ready();
    await gate;
  });
  const pending = Promise.all(Array.from({ length: 12 }, () => push.hermes.notify(p, event(p))));
  await waiting;
  push.hermes.release(p);
  resume();
  await pending;
  assert.equal(sent.length, 0);
  await assert.rejects(configure('enable'), { statusCode: 409 });
});

test('Hermes limits bursts and serializes each device', async t => {
  let active = 0, peak = 0;
  const { push, p, configure, sent } = await fixture(t, async () => {
    peak = Math.max(++active, peak);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  });
  await configure('enable');
  await Promise.all(Array.from({ length: 20 }, () => push.hermes.notify(p, { ...event(p), kind: 'failed' })));
  assert.equal(peak, 1);
  assert.equal(sent.length, 8);
});

test('Hermes does not resurrect a disabled subscription after slow authorization', async t => {
  const { configure, device } = await fixture(t);
  let resume;
  const pending = configure('enable', device, () => new Promise(resolve => { resume = resolve; }));
  await configure('disable');
  resume();
  await assert.rejects(pending, { statusCode: 409 });
  assert.deepEqual(await configure('status'), { enabled: false });
});

test('a new control generation must explicitly enable Hermes again', async t => {
  const { push, p, device, configure, sent } = await fixture(t);
  let revoked = false;
  await configure('enable', device, async () => { if (revoked) throw Error('stale'); });
  revoked = true;
  assert.deepEqual(await configure('status'), { enabled: false });
  await push.hermes.notify(p, event(p));
  assert.equal(sent.length, 0);
  assert.deepEqual(await configure('enable'), { enabled: true });
  await push.hermes.notify(p, event(p));
  assert.equal(sent.length, 1);
});
