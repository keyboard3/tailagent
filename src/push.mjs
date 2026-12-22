import { createECDH, ECDH, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { Agent } from 'node:https';
import { isAbsolute, join, resolve } from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';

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
  return (entry.mode & 0o077) === 0 && (!process.getuid || entry.uid === process.getuid());
}

async function readState(path) {
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !privateEntry(stat) || stat.nlink !== 1 || stat.size > 8 * 1024 ** 2) throw new Error(storageError);
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}

async function saveState(path, vapid, devices) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const contents = JSON.stringify({ vapid, devices: [...devices.values()].map(device => ({
    ...device, recent: [...device.recent.values()]
  })) });
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600, flush: true });
    await rename(temporary, path);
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
    devices.set(subscription.endpoint, { subscription, subscribedAt: device.subscribedAt, recent });
  }
  return devices;
}

async function requestPush(send, subscription, payload, options) {
  const agent = new Agent();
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

export async function createPush({ gateway, root, subject, send = sendNotification, interval = 10_000 }) {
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
  let queued = Promise.resolve();
  let timer;
  let polling = false;
  let closed = false;

  function serialize(change) {
    const operation = queued.then(change);
    queued = operation.catch(() => {});
    return operation;
  }

  async function commit(endpoint, device) {
    const next = new Map(devices);
    if (device) next.set(endpoint, device);
    else next.delete(endpoint);
    await saveState(path, vapid, next);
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

  async function handle(body) {
    const now = Date.now();
    if (!objectWith(body, ['action', 'subscription', 'seen']) ||
        !['subscribe', 'sync', 'unsubscribe'].includes(body.action)) throw failure(400, invalidInput);
    const { action, seen = [] } = body;
    const subscription = subscriptionFrom(body.subscription);
    if (!subscription || !Array.isArray(seen) || seen.length > recentLimit) throw failure(400, invalidInput);
    const received = Array.from(seen, value => seenFrom(value, now));
    if (received.some(reply => !reply)) throw failure(400, invalidInput);
    const { endpoint, keys } = subscription;
    return serialize(async () => {
      if (closed) throw failure(503, 'Web Push 已停止。');
      const current = devices.get(endpoint);
      if (current && (current.subscription.keys.auth !== keys.auth || current.subscription.keys.p256dh !== keys.p256dh))
        throw failure(409, 'Web Push 订阅密钥不匹配。');
      if (action === 'unsubscribe') {
        if (current) await commit(endpoint);
        return { subscribed: false };
      }
      if (!current && action === 'sync') return { subscribed: false };
      if (!current && devices.size >= deviceLimit) throw failure(429, 'Web Push 订阅设备已达上限。');
      if (subscription.expirationTime !== null && subscription.expirationTime <= now) {
        if (current) await commit(endpoint);
        return { subscribed: false };
      }
      const device = current ?? { subscription, subscribedAt: now, recent: new Map() };
      const recent = new Map(device.recent);
      let changed = !current;
      for (const reply of received) if (reply.at >= now - day && remember(recent, reply)) changed = true;
      const size = recent.size;
      trimRecent(recent, now);
      if (changed || recent.size !== size) await commit(endpoint, { ...device, recent });
      return { subscribed: true };
    });
  }

  async function deliver(subscription, latest, now) {
    const { endpoint } = subscription;
    const delayed = retries.get(subscription) ?? new Map();
    retries.set(subscription, delayed);
    for (const id of delayed.keys()) if (!latest.has(id)) delayed.delete(id);
    for (const reply of latest.values()) {
      // Hand off the send immediately after checking the current state, then release
      // the state queue so foreground sync and unsubscribe can proceed during I/O.
      const task = await serialize(async () => {
        const device = devices.get(endpoint);
        if (closed || device?.subscription !== subscription || !shouldSend(device, reply)) return;
        const retry = delayed.get(reply.threadId);
        const attempts = retry?.key === replyKey(reply) ? retry.attempts : 0;
        if (attempts && retry.after > now) return;
        const unread = new Set([...device.recent.values()]
          .filter(previous => previous.unread && previous.at >= now - day).map(previous => previous.threadId));
        for (const candidate of latest.values()) if (shouldSend(device, candidate)) unread.add(candidate.threadId);
        const payload = JSON.stringify({ ...reply, count: unread.size });
        const result = requestPush(send, subscription, payload, options);
        return { result, attempts };
      });
      if (!task) continue;
      const { statusCode, headers } = await task.result;
      await serialize(async () => {
        const device = devices.get(endpoint);
        if (device?.subscription !== subscription) return;
        if (statusCode === 404 || statusCode === 410) {
          await commit(endpoint);
          return;
        }
        if (!shouldSend(device, reply)) return;
        const transient = !statusCode || statusCode === 408 || statusCode === 429 || statusCode >= 500;
        if (transient && task.attempts < 4) {
          const after = Date.now();
          const retryAfter = headers?.['retry-after'];
          const supplied = retryAfter == null ? 0 : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - after;
          const delay = Math.max(Math.max(interval, 30_000) * 2 ** task.attempts, supplied || 0);
          delayed.set(reply.threadId, { key: replyKey(reply), attempts: task.attempts + 1, after: after + delay });
          return;
        }
        delayed.delete(reply.threadId);
        const recent = new Map(device.recent);
        remember(recent, { ...reply, unread: true });
        trimRecent(recent, now);
        await commit(endpoint, { ...device, recent });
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
      const { replies } = await gateway.replies();
      const now = Date.now();
      const latest = new Map();
      for (const item of replies) {
        const reply = replyFrom({ ...item, threadId: item.thread?.id }, now);
        if (reply && reply.at >= now - day && (latest.get(reply.threadId)?.at ?? 0) < reply.at) latest.set(reply.threadId, reply);
      }
      await Promise.allSettled([...devices.values()].map(device => deliver(device.subscription, latest, now)));
    } catch { /* Retry the local feed or storage on the next poll. */ }
    finally {
      polling = false;
      schedule();
    }
  }

  schedule();
  return { publicKey: vapid.publicKey, handle, close() { closed = true; schedule(); } };
}
