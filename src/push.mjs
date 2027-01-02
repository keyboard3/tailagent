import { createHash, createECDH, ECDH, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { createPushAgent } from './push-proxy.mjs';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { protectPushState, unprotectPushState } from './windows-push-state.mjs';

const windows = process.platform === 'win32';
const scopePattern = /^[\w-]{43}$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

const providers = new Set(['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com']);
const deviceLimit = 8;
const recentLimit = 256;
const tiedLimit = 8;
const day = 86_400_000;
const storageError = '无法读取或保存 Web Push 本地状态。';
const invalidInput = '无效的 Web Push 订阅或同步参数。';

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function objectWith(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function decodeKey(value, size) {
  if (typeof value !== 'string' || value.length !== Math.ceil(size * 4 / 3) || !/^[\w-]+$/.test(value)) return;
  const key = Buffer.from(value, 'base64url');
  if (key.length === size && key.toString('base64url') === value) return key;
}

function validPublicKey(value) {
  const key = decodeKey(value, 65);
  if (key?.[0] !== 4) return false;
  try { return ECDH.convertKey(key, 'prime256v1').equals(key); }
  catch { return false; }
}

function validVapid(keys) {
  if (!objectWith(keys, ['privateKey', 'publicKey'])) return false;
  const privateKey = decodeKey(keys.privateKey, 32);
  if (!privateKey) return false;
  try {
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(privateKey);
    return pair.getPublicKey('base64url') === keys.publicKey;
  } catch { return false; }
}

function timestamp(at) {
  return Number.isSafeInteger(at) && at > 0;
}

function subscriptionFrom(value) {
  if (!objectWith(value, ['endpoint', 'expirationTime', 'keys'])) return;
  const { endpoint, expirationTime, keys } = value;
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || !/^[!-~]+$/.test(endpoint) || /[\\#]/.test(endpoint)) return;
  const host = /^https:\/\/([^/]+)\//.exec(endpoint)?.[1];
  if (!host) return;
  if (!providers.has(host)) throw Object.assign(failure(400, invalidInput), { reason: 'provider' });
  const url = new URL(endpoint);
  if (url.pathname === '/' || url.href !== endpoint) return;
  if (expirationTime != null && !timestamp(expirationTime)) return;
  if (!objectWith(keys, ['p256dh', 'auth']) || !decodeKey(keys.auth, 16) || !validPublicKey(keys.p256dh)) return;
  return { endpoint, expirationTime: expirationTime ?? null, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

// Keep request IDs out of links. A digest only selects a card after a fresh authorized read.
function destination(scope, threadId, kind, ...parts) {
  if (!uuid.test(threadId) || parts.some(part => typeof part !== 'string' || !/^[\w.:-]{1,128}$/.test(part))) return {};
  return { destination: [scope, threadId, kind, ...parts].join('/') };
}

function notificationDetails(threadId, title, text) {
  const clip = (value, limit) => {
    if (typeof value !== 'string') return '';
    const chars = Array.from(value.slice(0, 512).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\s]+/gu, ' ').trim());
    return chars.slice(0, limit).join('') + (chars.length > limit ? '…' : '');
  };
  const name = clip(title, 36);
  return { details: { title: name && name !== '未命名会话' ? name : '会话 ' + String(threadId || '').slice(-6),
    text: clip(text, 140) } };
}

function replyFrom(value, now) {
  if (!value || typeof value !== 'object') return;
  const { threadId, turnId, itemId, at } = value;
  if (![threadId, turnId, itemId].every(id => typeof id === 'string' && /^[\w.:-]{1,128}$/.test(id)) ||
      !timestamp(at) || at > now + 60_000) return;
  return { threadId, turnId, itemId, at };
}

function seenFrom(value, now) {
  if (!objectWith(value, ['threadId', 'turnId', 'itemId', 'at', 'unread'])) return;
  const reply = replyFrom(value, now);
  if (reply && typeof value.unread === 'boolean') return { ...reply, unread: value.unread };
}

function replyKey(reply) {
  return JSON.stringify([reply.turnId, reply.itemId]);
}

function shouldSend(device, reply) {
  if (reply.at <= device.subscribedAt) return false;
  const previous = device.recent.get(reply.threadId);
  if (!previous) return true;
  const key = replyKey(reply);
  return key !== replyKey(previous) && (reply.at > previous.at ||
    (reply.at === previous.at && !previous.ties.includes(key)));
}

function remember(recent, reply) {
  const previous = recent.get(reply.threadId);
  if (previous && reply.at < previous.at) return false;
  const key = replyKey(reply);
  const same = previous && key === replyKey(previous);
  const unread = same ? previous.unread && reply.unread : reply.unread;
  if (previous && reply.at === previous.at) {
    if (same && unread === previous.unread) return false;
    if (!same && previous.ties.includes(key)) return false;
  }
  // The reply feed can return different IDs with the same whole-second timestamp.
  const ties = previous?.at === reply.at
    ? previous.ties.concat(same ? [] : replyKey(previous)).slice(-tiedLimit)
    : [];
  recent.set(reply.threadId, { ...reply, unread, ties });
  return true;
}

function trimRecent(recent, now) {
  for (const [id, reply] of recent) if (reply.at < now - day) recent.delete(id);
  if (recent.size <= recentLimit) return;
  const sorted = [...recent.values()].sort((a, b) => b.at - a.at);
  for (const reply of sorted.slice(recentLimit)) recent.delete(reply.threadId);
}

function privateEntry(entry) {
  // Windows mode bits cannot express per-user protection. Only accept a
  // DPAPI CurrentUser envelope on that platform, including the first read.
  return windows || ((entry.mode & 0o077) === 0 && (!process.getuid || entry.uid === process.getuid()));
}

async function readState(path) {
  let file;
  try {
    if (windows && !(await lstat(path)).isFile()) throw new Error(storageError);
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !privateEntry(stat) || stat.nlink !== 1 || stat.size > (windows ? 12 : 8) * 1024 ** 2) throw new Error(storageError);
    const contents = await file.readFile('utf8');
    return JSON.parse(windows ? await unprotectPushState(contents) : contents);
  } finally { await file.close(); }
}

async function saveState(path, vapid, devices) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const contents = JSON.stringify({ vapid, devices: [...devices.values()].map(device => ({
    ...device, recent: [...device.recent.values()]
  })) });
  try {
    await writeFile(temporary, windows ? await protectPushState(contents) : contents, { flag: 'wx', mode: 0o600, flush: true });
    // A reader on Windows can briefly prevent replacement. Retry only the
    // atomic rename, never the network delivery that produced this state.
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, path); break; }
      catch (error) {
        if (!windows || attempt >= 4 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        await delay(25 * 2 ** attempt);
      }
    }
  } catch {
    await unlink(temporary).catch(() => {});
    throw failure(503, storageError);
  }
}

function restoreDevices(saved) {
  if (!Array.isArray(saved) || saved.length > deviceLimit) throw new Error(storageError);
  const devices = new Map();
  for (const device of saved) {
    const subscription = subscriptionFrom(device.subscription);
    if (!subscription || devices.has(subscription.endpoint) || !timestamp(device.subscribedAt) ||
      !Array.isArray(device.recent) || device.recent.length > recentLimit) throw new Error(storageError);
    const recent = new Map();
    for (const { ties, ...record } of device.recent) {
      const reply = seenFrom(record, Infinity);
      if (!reply || !Array.isArray(ties) || ties.length > tiedLimit ||
        !ties.every(key => typeof key === 'string' && key.length <= 265)) throw new Error(storageError);
      recent.set(reply.threadId, { ...reply, ties });
    }
    // Pre-inbox state only subscribed to the Mac desktop reply feed.
    const { ownerScope, desktopScope = ownerScope ? undefined : 'mac', ownerSeen = [], desktopSeen = [], taskSeen = [] } = device;
    if ((ownerScope != null && !scopePattern.test(ownerScope)) ||
        (desktopScope != null && desktopScope !== 'mac' && !scopePattern.test(desktopScope)) ||
        ![ownerSeen, desktopSeen, taskSeen].every(rows => Array.isArray(rows) && rows.length <= recentLimit &&
          rows.every(key => typeof key === 'string' && key.length <= 64))) throw new Error(storageError);
    devices.set(subscription.endpoint, { subscription, subscribedAt: device.subscribedAt, recent,
      ownerScope, desktopScope, ownerSeen, desktopSeen, taskSeen });
  }
  return devices;
}

async function requestPush(send, subscription, payload, options) {
  let agent;
  try { agent = createPushAgent(); }
  catch { return { reason: 'proxy' }; }
  let deadline;
  try {
    const timeout = new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Push request timed out')), options.timeout);
      deadline.unref();
    });
    return await Promise.race([send(subscription, payload, { ...options, agent }), timeout]) ?? { statusCode: 201 };
  } catch (error) {
    return { statusCode: error?.statusCode, headers: error?.headers };
  } finally {
    clearTimeout(deadline);
    agent.destroy();
  }
}

// Hermes grants live only for the platform connection that authorized them.
// A shared browser endpoint does not imply a grant for either assistant.
function createHermesPush(send, options) {
  const grants = new Map();
  const configuring = new Map();
  const released = new WeakSet();
  const recent = new WeakMap();
  const queueLimit = 8;
  let active = 0;
  let closed = false;

  function prune() {
    for (const [endpoint, grant] of grants) {
      const { expirationTime } = grant.subscription;
      if (grant.connection.dead || (expirationTime != null && expirationTime <= Date.now())) grants.delete(endpoint);
    }
  }

  async function configure(connection, body, check) {
    if (!objectWith(body, ['mode', 'subscription']) || !['enable', 'disable', 'status'].includes(body.mode))
      throw failure(400, invalidInput);
    const subscription = subscriptionFrom(body.subscription);
    if (!subscription) throw failure(400, invalidInput);
    const { endpoint, keys, expirationTime } = subscription;
    // A slow authorization must not re-enable an endpoint after a later disable.
    const change = body.mode !== 'status' && Symbol();
    if (change) configuring.set(endpoint, change);
    try {
      await check();
      if (change && configuring.get(endpoint) !== change) throw failure(409, '通知设置已变化。');
    } finally {
      if (change && configuring.get(endpoint) === change) configuring.delete(endpoint);
    }
    if (closed || connection.dead || released.has(connection)) throw failure(409, 'Hermes 连接已失效。');
    prune();
    const current = grants.get(endpoint);
    if (current && (current.subscription.keys.auth !== keys.auth || current.subscription.keys.p256dh !== keys.p256dh))
      throw failure(409, 'Web Push 订阅密钥不匹配。');
    if (body.mode === 'disable') {
      if (current?.connection === connection) grants.delete(endpoint);
      return { enabled: false };
    }
    if (body.mode === 'status') {
      if (current?.connection !== connection) return { enabled: false };
      // A fresh request cannot renew a previous control generation's grant.
      try { await current.check(); }
      catch { if (grants.get(endpoint) === current) grants.delete(endpoint); return { enabled: false }; }
      prune();
      return { enabled: grants.get(endpoint) === current };
    }
    if (expirationTime != null && expirationTime <= Date.now()) return { enabled: false };
    if (!current && grants.size >= deviceLimit) throw failure(429, 'Web Push 订阅设备已达上限。');
    grants.set(endpoint, { connection, subscription, check, pending: 0, tail: Promise.resolve() });
    return { enabled: true };
  }

  async function deliver(grant, payload) {
    const { subscription, connection } = grant;
    const { endpoint } = subscription;
    const current = () => grants.get(endpoint) === grant;
    if (!current()) return;
    try { await grant.check(); }
    catch {
      if (current()) grants.delete(endpoint);
      return;
    }
    prune();
    if (!current() || connection.dead || active >= deviceLimit) return;
    active++;
    try {
      const { statusCode } = await requestPush(send, subscription, payload, options);
      if (current() && (statusCode === 404 || statusCode === 410)) grants.delete(endpoint);
    } finally { active--; }
  }

  async function notify(connection, { id, kind, epoch, threadId }) {
    if (closed || released.has(connection) || connection.dead || epoch !== connection.epoch ||
        !uuid.test(epoch) || typeof threadId !== 'string' || !scopePattern.test(threadId) ||
        !['waiting', 'completed', 'failed'].includes(kind) || typeof id !== 'string' || !id || id.length > 1024) return;
    const seen = recent.get(connection) ?? new Set();
    if (seen.has(id)) return;
    seen.add(id);
    if (seen.size > recentLimit) seen.delete(seen.values().next().value);
    recent.set(connection, seen);
    prune();
    const payload = JSON.stringify({ kind: 'hermes', destination: `hermes/${epoch}/${threadId}`, eventId: randomUUID() });
    const tasks = [];
    for (const grant of grants.values()) {
      if (grant.connection !== connection || grant.pending >= queueLimit) continue;
      grant.pending++;
      grant.tail = grant.tail.then(() => deliver(grant, payload)).finally(() => grant.pending--);
      tasks.push(grant.tail);
    }
    await Promise.allSettled(tasks);
  }

  return {
    publicKey: options.vapidDetails.publicKey, configure, notify,
    release(connection) {
      released.add(connection);
      recent.delete(connection);
      for (const [endpoint, grant] of grants) if (grant.connection === connection) grants.delete(endpoint);
    },
    close() { closed = true; grants.clear(); }
  };
}

export async function createPush({ gateway, owner, workspace, root, subject, send = sendNotification, interval = 10_000 }) {
  if (!isAbsolute(root)) throw new Error(storageError);
  const directoryPath = resolve(root);
  const path = join(directoryPath, 'state.json');
  let vapid;
  let devices;
  try {
    await mkdir(directoryPath, { recursive: true, mode: 0o700 });
    const directory = await lstat(directoryPath);
    if (!directory.isDirectory() || !privateEntry(directory)) throw new Error(storageError);
    const saved = await readState(path);
    if (saved === undefined) {
      vapid = generateVAPIDKeys();
      devices = new Map();
      await saveState(path, vapid, devices);
    } else {
      if (!validVapid(saved.vapid)) throw new Error(storageError);
      vapid = saved.vapid;
      devices = restoreDevices(saved.devices);
    }
  } catch { throw new Error(storageError); }

  const options = { TTL: 120, timeout: 5000, urgency: 'normal', vapidDetails: { subject, ...vapid } };
  const retries = new WeakMap();
  const tests = new WeakMap();
  let queued = Promise.resolve();
  let timer;
  let polling = false;
  let closed = false;

  function serialize(change) {
    const operation = queued.then(change);
    queued = operation.catch(() => {});
    return operation;
  }

  async function commit(endpoint, device, delivered = false) {
    const next = new Map(devices);
    if (device) next.set(endpoint, device);
    else next.delete(endpoint);
    try { await saveState(path, vapid, next); }
    catch (error) {
      // Retain a completed delivery in this process even if persistence
      // failed. The next successful state write includes this receipt.
      if (delivered) devices = next;
      throw error;
    }
    devices = next;
    schedule();
  }

  function schedule() {
    if (closed || !devices.size) {
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    if (!timer && !polling) {
      timer = setTimeout(poll, interval);
      timer.unref();
    }
  }

  const shared = gateway.shared;
  async function sharedSession() {
    if (!await shared.available()) throw failure(503, '共享连接暂不可用。');
    const { userId, accountId, sessionId } = await shared.identity();
    if (![userId, accountId, sessionId].every(value => typeof value === 'string' && value))
      throw failure(403, '无法确认当前登录账号。');
    const scope = createHash('sha256').update(JSON.stringify([userId, accountId])).digest('base64url');
    return { scope, sessionId, epoch: shared.epoch };
  }

  async function sameSession(session) {
    const current = await sharedSession();
    return current.scope === session.scope && current.sessionId === session.sessionId && current.epoch === session.epoch;
  }

  // A short, in-memory lease per tab. A crashed tab must not mute a device indefinitely.
  const views = new WeakMap();
  function viewing(subscription, field, scope, threadId) {
    const tabs = views.get(subscription);
    if (!tabs || !threadId) return false;
    for (const view of tabs.values()) {
      if (view.until > Date.now() && view.field === field && view.scope === scope && view.threadId === threadId) return true;
    }
    return false;
  }

  async function handle(body, channel = { desktopScope: 'mac' }) {
    const web = Object.hasOwn(channel, 'ownerScope');
    const field = web ? 'ownerScope' : 'desktopScope';
    const scope = channel[field];
    if (!(scope === 'mac' && !web && !gateway.forScope) && !scopePattern.test(scope)) throw failure(403, invalidInput);
    const now = Date.now();
    if (body?.action === 'view') {
      if (!objectWith(body, ['action','subscription','tab','seq','threadId']) ||
          !uuid.test(body.tab) || !Number.isSafeInteger(body.seq) || body.seq < 0 ||
          (body.threadId !== '' && (typeof body.threadId !== 'string' || !uuid.test(body.threadId)))) throw failure(400, invalidInput);
    } else if (!objectWith(body, ['action', 'subscription', 'seen']) ||
        !['subscribe', 'sync', 'unsubscribe', 'test'].includes(body.action)) throw failure(400, invalidInput);
    const { action, seen = [] } = body;
    const subscription = subscriptionFrom(body.subscription);
    if (!subscription || !Array.isArray(seen) || seen.length > recentLimit) throw failure(400, invalidInput);
    const received = Array.from(seen, value => seenFrom(value, now));
    if (received.some(reply => !reply)) throw failure(400, invalidInput);
    const { endpoint, keys } = subscription;
    if (action === 'test') {
      const reject = (reason, statusCode = 503) => {
        throw Object.assign(failure(statusCode, '测试通知发送失败。'), { pushReason: reason });
      };
      const { result, target } = await serialize(async () => {
        if (closed || (shared && (web || (await sharedSession()).scope !== scope))) reject('unbound', 403);
        const device = devices.get(endpoint);
        const target = device?.subscription;
        if (!target || device[field] !== scope || target.keys.auth !== keys.auth ||
            target.keys.p256dh !== keys.p256dh) reject('unbound', 403);
        if (target.expirationTime !== null && target.expirationTime <= now) reject('expired', 409);
        if (tests.get(target) > now) reject('limited', 429);
        tests.set(target, now + 10000);
        return { target, result: requestPush(send, target, JSON.stringify({ kind: 'test' }), { ...options, urgency: 'high' }) };
      });
      const { statusCode, reason } = await result;
      if (statusCode >= 200 && statusCode < 300) return { subscribed: true, sent: true };
      if (statusCode === 404 || statusCode === 410) {
        await serialize(async () => {
          if (devices.get(endpoint)?.subscription === target) await commit(endpoint);
        });
        reject('expired', 409);
      }
      if (statusCode === 429) reject('limited', 429);
      reject(reason ?? (statusCode ? 'rejected' : 'network'));
    }
    return serialize(async () => {
      if (closed) throw failure(503, 'Web Push 已停止。');
      if (shared && (web || (await sharedSession()).scope !== scope))
        throw failure(403, '请刷新页面并重新核对当前账号。');
      const current = devices.get(endpoint);
      if (current && (current.subscription.keys.auth !== keys.auth || current.subscription.keys.p256dh !== keys.p256dh))
        throw failure(409, 'Web Push 订阅密钥不匹配。');
      if (action === 'view') {
        if (current?.[field] !== scope) return { subscribed: false };
        const tabs = views.get(current.subscription) ?? new Map();
        for (const [id, view] of tabs) if (view.until <= now) tabs.delete(id);
        const last = tabs.get(body.tab);
        if (last ? last.seq < body.seq : tabs.size < 32) {
          tabs.set(body.tab, { field, scope, seq: body.seq, threadId: body.threadId, until: now + 25000 });
          views.set(current.subscription, tabs);
        }
        return { subscribed: true };
      }
      if (action === 'unsubscribe') {
        if (current) await commit(endpoint);
        return { subscribed: false };
      }
      // Old Mac subscriptions identified only the machine. Only an explicit
      // subscribe can bind those endpoints to the new account.
      if (action === 'sync' && current?.[field] !== scope) return { subscribed: false };
      if (!current && devices.size >= deviceLimit) throw failure(429, 'Web Push 订阅设备已达上限。');
      if (subscription.expirationTime !== null && subscription.expirationTime <= now) {
        if (current) await commit(endpoint);
        return { subscribed: false };
      }
      const device = { ...current, subscription: current?.subscription ?? subscription,
        subscribedAt: current?.subscribedAt ?? now, recent: current?.recent ?? new Map() };
      const binding = device[field] !== scope;
      if (binding) {
        device[field] = scope;
        if (web) device.ownerSeen = [];
        else {
          device.desktopSeen = [];
          device.taskSeen = [];
          device.recent = new Map();
          device.subscribedAt = now;
        }
      }
      const recent = new Map(device.recent);
      let changed = binding;
      if (!web) for (const reply of received) if (reply.at >= now - day && remember(recent, reply)) changed = true;
      const size = recent.size;
      trimRecent(recent, now);
      if (changed || recent.size !== size) await commit(endpoint, { ...device, recent });
      return { subscribed: true };
    });
  }

  function backoff(statusCode, headers, attempts) {
    if (attempts >= 4 || (statusCode && statusCode !== 408 && statusCode !== 429 && statusCode < 500)) return;
    const after = Date.now();
    const retryAfter = headers?.['retry-after'];
    const supplied = retryAfter == null ? 0 : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - after;
    return after + Math.max(Math.max(interval, 30_000) * 2 ** attempts, supplied || 0);
  }

  const inboxRetries = new WeakMap();
  async function deliverWaiting(subscription, field, scope, waiting, observed, session, tasks = false) {
    const { endpoint } = subscription;
    const web = field === 'ownerScope';
    const seen = tasks ? 'taskSeen' : web ? 'ownerSeen' : 'desktopSeen';
    const current = () => {
      const device = devices.get(endpoint);
      if (device?.subscription === subscription && device[field] === scope) return device;
    };
    const mode = web ? 'phone' : 'desktop';
    const delays = inboxRetries.get(subscription) ?? new Map();
    inboxRetries.set(subscription, delays);
    const active = new Set(waiting.keys());
    // Desktop has no request IDs. A missing page or unknown status is not
    // evidence that a waiting interval ended. Keep it until a known change.
    const keep = key => key.startsWith('task-') !== tasks || active.has(key) ||
      (!tasks && !web && !observed.has(key.split(':')[0]));
    for (const [key, retry] of delays) if (retry.field === field && !keep(key)) delays.delete(key);
    await serialize(async () => {
      if (session && !await sameSession(session)) return;
      const device = current();
      if (!device || closed) return;
      if (tasks) return; // A partial task snapshot must not forget prior deliveries.
      const retained = device[seen].filter(keep);
      if (retained.length !== device[seen].length) await commit(endpoint, { ...device, [seen]: retained });
    });
    for (const [key, value] of waiting) {
      const task = await serialize(async () => {
        if (session && !await sameSession(session)) return;
        const device = current();
        if (!device || closed || (!session && owner && owner.mode !== mode) || device[seen].includes(key)) return;
        if (viewing(subscription, field, scope, value.threadId)) {
          delays.delete(key);
          await commit(endpoint, { ...device, [seen]: [...device[seen], key].slice(-recentLimit) }, true);
          return;
        }
        const retry = delays.get(key);
        if (retry?.after > Date.now()) return;
        const eventId = retry?.eventId ?? randomUUID();
        const payload = JSON.stringify({
          kind: value.kind, ...(tasks ? { threadId: value.threadId } : { eventId }),
          ...destination(scope, value.threadId, value.kind, ...(tasks ? [value.turnId] :
            web ? [createHash('sha256').update(key).digest('hex')] : [])),
          ...(!value.privatePin && notificationDetails(value.threadId, value.title, value.text))
        });
        const result = requestPush(send, subscription, payload, { ...options, urgency: 'high' });
        return { result, eventId, attempts: retry?.attempts ?? 0 };
      });
      if (!task) continue;
      const { statusCode, headers } = await task.result;
      await serialize(async () => {
        const device = current();
        if (!device) return;
        if (statusCode === 404 || statusCode === 410) return commit(endpoint);
        const after = backoff(statusCode, headers, task.attempts);
        if (after) {
          delays.set(key, { field, eventId: task.eventId, attempts: task.attempts + 1, after });
          return;
        }
        delays.delete(key);
        await commit(endpoint, { ...device, [seen]: [...device[seen], key].slice(-recentLimit) }, true);
      });
    }
  }

  async function deliver(subscription, latest, now, scope, session) {
    const { endpoint } = subscription;
    const delayed = retries.get(subscription) ?? new Map();
    retries.set(subscription, delayed);
    for (const id of delayed.keys()) if (!latest.has(id)) delayed.delete(id);
    for (const { preview, privatePin, ...reply } of latest.values()) {
      if (privatePin) {
        // Keep history and permission checks outside the subscription write queue.
        const device = devices.get(endpoint);
        if (!device || !shouldSend(device, reply) || device.recent.get(reply.threadId)?.turnId === reply.turnId) continue;
        let verified = false;
        try {
          verified = await workspace.unreadTurn(scope, reply.threadId) === reply.turnId &&
            !!await shared.resolveReadablePin(reply.threadId);
        } catch { /* Keep unverified replies out of subsequent badges. */ }
        if (!verified) {
          latest.delete(reply.threadId);
          continue;
        }
      }
      // Hand off the send immediately after checking the current state, then release
      // the state queue so foreground sync and unsubscribe can proceed during I/O.
      const task = await serialize(async () => {
        if (session && !await sameSession(session)) return;
        const device = devices.get(endpoint);
        if (closed || device?.subscription !== subscription || device.desktopScope !== scope ||
            (!session && owner && owner.mode !== 'desktop') || !shouldSend(device, reply)) return;
        if (session && device.recent.get(reply.threadId)?.turnId === reply.turnId) return;
        if (viewing(subscription, 'desktopScope', scope, reply.threadId)) {
          delayed.delete(reply.threadId);
          const recent = new Map(device.recent);
          remember(recent, { ...reply, unread: true });
          trimRecent(recent, now);
          await commit(endpoint, { ...device, recent }, true);
          return;
        }
        const retry = delayed.get(reply.threadId);
        const attempts = retry?.key === replyKey(reply) ? retry.attempts : 0;
        if (attempts && retry.after > now) return;
        // Historical records also include foreground syncs with no ownership flag.
        // On a shared-pin host count only rows still in the authorized feed.
        const unread = new Set([...device.recent.values()]
          .filter(previous => previous.unread && previous.at >= now - day &&
            (!shared?.notificationPins || latest.has(previous.threadId))).map(previous => previous.threadId));
        for (const candidate of latest.values()) if (shouldSend(device, candidate)) unread.add(candidate.threadId);
        const payload = JSON.stringify({ ...reply, count: unread.size,
          ...destination(scope, reply.threadId, 'reply', reply.turnId, reply.itemId, String(reply.at)),
          ...(preview && notificationDetails(reply.threadId, preview.title, preview.text)) });
        const result = requestPush(send, subscription, payload, options);
        return { result, attempts };
      });
      if (!task) continue;
      const { statusCode, headers } = await task.result;
      await serialize(async () => {
        const device = devices.get(endpoint);
        if (device?.subscription !== subscription || device.desktopScope !== scope) return;
        if (statusCode === 404 || statusCode === 410) {
          await commit(endpoint);
          return;
        }
        if (!shouldSend(device, reply)) return;
        const after = backoff(statusCode, headers, task.attempts);
        if (after) {
          delayed.set(reply.threadId, { key: replyKey(reply), attempts: task.attempts + 1, after });
          return;
        }
        delayed.delete(reply.threadId);
        const recent = new Map(device.recent);
        remember(recent, { ...reply, unread: true });
        trimRecent(recent, now);
        await commit(endpoint, { ...device, recent }, true);
      });
    }
  }

  async function poll() {
    timer = undefined;
    polling = true;
    try {
      await serialize(async () => {
        for (const [endpoint, { subscription }] of devices) {
          if (subscription.expirationTime !== null && subscription.expirationTime <= Date.now()) await commit(endpoint);
        }
      });
      if (closed || !devices.size) return;
      const subscribed = [...devices.values()];
      if (shared) {
        const session = await sharedSession();
        const targets = subscribed.filter(d => d.desktopScope === session.scope);
        if (!targets.length) return;
        // If discovery fails, retry on the next poll instead of exposing the ordinary feed.
        const pins = shared.notificationPins ? await shared.notificationPins() : [];
        const pinIds = new Set(pins.map(row => row.id));
        await Promise.allSettled([
          pollDesktop(gateway, targets, session.scope, session, pinIds),
          pollReplies(shared, targets, session.scope, session, pins, pinIds),
          pollTasks(shared, targets, session.scope, session, pinIds)
        ]);
        return;
      }
      if (owner?.mode === 'phone') {
        if (!subscribed.some(device => device.ownerScope)) return;
        const snapshot = await owner.pushRequests(true);
        if (!snapshot || !scopePattern.test(snapshot.scope)) return;
        const waiting = new Map();
        for (const request of snapshot.requests) {
          const { key, kind } = request;
          if (uuid.test(key) && ['waitingAnswer','waitingApproval'].includes(kind)) waiting.set(key, request);
          if (waiting.size >= recentLimit) break;
        }
        await Promise.allSettled(subscribed.filter(d => d.ownerScope === snapshot.scope)
          .map(d => deliverWaiting(d.subscription, 'ownerScope', snapshot.scope, waiting)));
        return;
      }
      if ((owner && owner.mode !== 'desktop') || !subscribed.some(d => d.desktopScope)) return;
      const scope = gateway.forScope ? (await gateway.scope({ background: true })).scope : 'mac';
      if (gateway.forScope && !scopePattern.test(scope)) return;
      const targets = subscribed.filter(d => d.desktopScope === scope);
      if (!targets.length) return;
      const api = gateway.forScope ? gateway.forScope(scope, { background: true }) : gateway;
      await Promise.allSettled([pollDesktop(api, targets, scope), pollReplies(api, targets, scope), pollTasks(api, targets, scope)]);
    } catch { /* Retry the local feed or storage on the next poll. */ }
    finally {
      polling = false;
      schedule();
    }
  }

  async function pollTasks(api, targets, scope, session, pinIds) {
    if (!api.taskNotifications) return;
    const page = await api.taskNotifications(true);
    if (!session && scope !== 'mac' && page.scope !== scope) return;
    const now = Date.now();
    await Promise.allSettled(targets.map(device => {
      const events = new Map();
      for (const { threadId, turnId, kind, at, slot, title } of page.events) {
        if (!uuid.test(threadId) || !turnId || !['longRunning','failed','interrupted'].includes(kind) ||
            !Number.isFinite(at) || at <= device.subscribedAt || at > now || at < now - day) continue;
        const key = 'task-' + createHash('sha256').update(JSON.stringify([threadId, turnId, kind, slot])).digest('base64url');
        events.set(key, { kind, threadId, title, turnId, privatePin: pinIds?.has(threadId) });
        if (events.size >= recentLimit) break;
      }
      return deliverWaiting(device.subscription, 'desktopScope', scope, events, null, session, true);
    }));
  }

  async function pollDesktop(api, targets, scope, session, pinIds) {
    if (!api.list) return;
    const page = await api.list(null);
    if (page.attentionUnavailable || (!session && scope !== 'mac' && page.scope !== scope)) return;
    const waiting = new Map(), observed = new Set();
    for (const { id, attention, running, sharedPin, attentionUnknown, title, pinned } of page.threads) {
      if (!uuid.test(id) || sharedPin || attentionUnknown) continue;
      if (typeof running === 'boolean' || attention) observed.add(id);
      for (const kind of ['waitingAnswer', 'waitingApproval']) {
        if (attention === kind || attention === 'waitingBoth') waiting.set(id + ':' + kind, {
          kind, threadId: id, title, privatePin: pinIds?.has(id) || (shared?.notificationPins && pinned)
        });
      }
      if (waiting.size >= recentLimit) break;
    }
    await Promise.allSettled(targets.map(d => deliverWaiting(d.subscription, 'desktopScope', scope, waiting, observed, session)));
  }

  async function pollReplies(api, targets, scope, session, pins = [], pinIds) {
    const page = await api.replies(true);
    if (!session && scope !== 'mac' && page.scope !== scope) return;
    const now = Date.now();
    const latest = new Map();
    for (const item of page.replies) {
      // The creator's ordinary feed can also contain a shared pin, including a preview.
      if (pinIds?.has(item.thread?.id)) continue;
      const reply = replyFrom({ ...item, threadId: item.thread?.id }, now);
      if (reply && reply.at >= now - day && (latest.get(reply.threadId)?.at ?? 0) < reply.at) latest.set(reply.threadId, {
        ...reply, preview: api.notificationPins && item.thread.pinned ? undefined :
          { title: item.thread.title, text: item.preview }
      });
    }
    if (pins.length) {
      const recent = pins.filter(row => row.updatedAt * 1000 >= now - day);
      // Resolve all badge candidates before sending the first ordinary reply.
      const replies = await workspace.markUnread(scope, recent).catch(() => []);
      const unread = new Map(recent.map(row => [row.id, row.unreadReply]));
      for (const item of replies) {
        const reply = replyFrom({ ...item, threadId: item.thread?.id }, now);
        const receipt = unread.get(reply?.threadId);
        if (reply && receipt && replyKey(receipt) === replyKey(reply) && reply.at >= now - day) {
          latest.set(reply.threadId, { ...reply, privatePin: true });
        }
      }
    }
    await Promise.allSettled(targets.map(d => deliver(d.subscription, pins.length ? new Map(latest) : latest, now, scope, session)));
  }

  const hermes = createHermesPush(send, options);
  schedule();
  return {
    publicKey: vapid.publicKey, handle, hermes,
    ...(shared && { sharedScope: async () => (await sharedSession()).scope }),
    close() { closed = true; hermes.close(); schedule(); }
  };
}
