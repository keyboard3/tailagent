import {createHistoryFrames} from './history-frames.mjs';

const wakeDelay = 150;
const minWakeInterval = 500;
const heartbeatInterval = 12_000;

function createGroup(gateway, id, interval, release) {
  const clients = new Set();
  const pending = new Set();
  const deltaClients = new WeakSet();
  const frames = createHistoryFrames();
  let idle = 0;
  let closed = false;
  let reading = false;
  let timer, heartbeat, watcher;
  let healthy = false;
  let watchRevision = 0;
  let lastReadStarted;
  let pollAt = Infinity;
  let wakeAt;

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(heartbeat);
    release();
    try { watcher?.close(); }
    catch { /* A failed watcher cannot interrupt stream cleanup. */ }
  }

  function armHeartbeat() {
    clearTimeout(heartbeat);
    if (!closed) heartbeat = setTimeout(() => broadcast(() => ': ping\n\n'), heartbeatInterval);
  }

  function broadcast(frameFor) {
    for (const client of clients) {
      if (client.writableLength > 2**20) client.destroy();
      else if (frameFor) {
        const frame = frameFor(client);
        if (frame) client.write(frame);
      }
    }
    if (frameFor) armHeartbeat();
  }

  function pollDelay() {
    if (healthy) return interval * 6;
    return interval * (idle > 12 ? 3 : 1);
  }

  function schedule() {
    if (closed || reading) return;
    clearTimeout(timer);
    const due = Math.min(pollAt, wakeAt ?? Infinity);
    timer = setTimeout(poll, Math.max(0, Math.ceil(due - performance.now())));
  }

  function onChange() {
    if (closed || !healthy || wakeAt !== undefined) return;
    wakeAt = Math.max(performance.now() + wakeDelay, lastReadStarted + minWakeInterval);
    schedule();
  }

  function onLost() {
    if (closed) return;
    watchRevision++;
    healthy = false;
    wakeAt = undefined;
    pollAt = Math.min(pollAt, performance.now() + pollDelay());
    schedule();
  }

  async function syncWatcher(page) {
    if (closed) return;
    try {
      watcher ??= gateway.watchHistory?.(id, onChange, onLost);
      if (!watcher) return;
      const revision = watchRevision;
      const ready = await watcher.sync(page);
      if (closed || revision !== watchRevision) return;
      // Recheck once after installing the watcher to cover the initial read-to-watch gap.
      if (ready === true && !healthy) wakeAt = performance.now() + wakeDelay;
      healthy = ready === true;
      if (!healthy) wakeAt = undefined;
    } catch {
      onLost();
    }
  }

  async function poll() {
    if (closed || reading) return;
    reading = true;
    lastReadStarted = performance.now();
    wakeAt = undefined;
    try {
      const batch = new Set(clients);
      const page = await gateway.history(id);
      if (closed) return;
      const changed = frames.update(page);
      idle = changed ? 0 : idle + 1;
      broadcast(changed || pending.size ? client => {
        if (pending.has(client)) {
          if (!batch.has(client)) return null;
          pending.delete(client);
          return frames.current(deltaClients.has(client));
        }
        return changed ? frames.next(deltaClients.has(client)) : null;
      } : undefined);
      await syncWatcher(page);
    } catch {
      close();
      for (const client of clients) client.end();
    } finally {
      reading = false;
      pollAt = performance.now() + pollDelay();
      schedule();
    }
  }

  return {
    get size() { return clients.size; },
    add(res, delta) {
      clients.add(res);
      if (delta) deltaClients.add(res);
      res.once('close', () => {
        clients.delete(res);
        pending.delete(res);
        if (!clients.size) close();
      });
      res.writeHead(200, {'Content-Type':'text/event-stream', 'X-Accel-Buffering':'no'});
      res.write('retry: 2500\n\n');
      // A new subscriber must not see a cached frame after the pin has been removed.
      if (gateway.recheckSubscriptions && clients.size > 1) {
        pending.add(res);
        wakeAt = performance.now();
        schedule();
      } else {
        const current = frames.current(delta);
        if (current) res.write(current);
      }
      if (clients.size === 1) {
        armHeartbeat();
        void poll();
      }
    }
  };
}

export function createHistoryStreams(gateway, interval) {
  const groups = new Map();
  return (id, res, delta = false) => {
    let group = groups.get(id);
    if ((!group && groups.size >= 6) || group?.size >= 6) return false;
    if (!group) {
      group = createGroup(gateway, id, interval, () => groups.delete(id));
      groups.set(id, group);
    }
    group.add(res, delta);
    return true;
  };
}
