import {watch} from 'node:fs';
import {lstat, readdir, realpath} from 'node:fs/promises';
import {join} from 'node:path';

const stateFile = /^state_[0-9]+\.sqlite(?:-wal)?$/;
const maxWatchers = 16;
const minInterval = 500;
const pollInterval = 30_000;

async function identity(path) {
  const stat = await lstat(path, {bigint:true});
  if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid())) return;
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

function stateWatch(root, wake) {
  const handles = new Map();
  let closed = false;

  function release(path) {
    handles.get(path)?.handle.close();
    handles.delete(path);
  }

  async function sync() {
    try {
      if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) throw new Error();
      const names = (await readdir(root)).filter(name => stateFile.test(name));
      const paths = new Set(names.slice(0,maxWatchers).map(name => join(root,name)));
      for (const path of handles.keys()) {
        if (!paths.has(path)) release(path);
      }
      for (const path of paths) {
        try {
          const before = await identity(path);
          if (closed) return;
          if (before && handles.get(path)?.identity === before) continue;
          release(path);
          if (!before) continue;
          const handle = watch(path,{persistent:false}, event => {
            if (handles.get(path)?.handle !== handle) return;
            if (event !== 'change') release(path);
            wake();
          });
          handles.set(path,{handle,identity:before});
          handle.on('error', () => {
            if (handles.get(path)?.handle === handle) release(path);
          });
          if (await identity(path) !== before || await realpath(path) !== path) release(path);
        } catch {
          release(path);
        }
      }
    } catch {
      for (const path of handles.keys()) release(path);
    }
  }

  return {
    sync,
    close() {
      closed = true;
      for (const path of handles.keys()) release(path);
    }
  };
}

export function createListStream(gateway, root) {
  const clients = new Set();
  const pending = new Set();
  let watcher, heartbeat, timer, snapshot;
  let reading = false;
  let dirty = false;
  let nextRead = 0;

  function send(client, frame) {
    if (client.writableLength > 2**20) client.destroy();
    else client.write(frame);
  }

  function schedule() {
    if (reading || !clients.size) return;
    clearTimeout(timer);
    const delay = dirty ? Math.max(0,nextRead-performance.now()) : pollInterval;
    timer = setTimeout(refresh,delay);
  }

  function wake() {
    if (dirty) return;
    dirty = true;
    schedule();
  }

  async function refresh() {
    reading = true;
    dirty = false;
    let batch = [];
    try {
      await watcher?.sync();
      if (!clients.size) return;
      batch = [...clients];
      nextRead = performance.now() + minInterval;
      const page = JSON.stringify(await gateway.list(undefined,{stateOnly:true}));
      const changed = page !== snapshot;
      for (const client of batch) {
        if (!clients.has(client)) continue;
        if (pending.delete(client) || changed) send(client,'data: '+page+'\n\n');
      }
      if (clients.size) snapshot = page;
    } catch {
      for (const client of batch) {
        if (clients.has(client)) client.end();
      }
    } finally {
      reading = false;
      schedule();
    }
  }

  return res => {
    if (clients.size >= 6) return false;
    clients.add(res);
    pending.add(res);
    res.once('close', () => {
      clients.delete(res);
      pending.delete(res);
      if (clients.size) return;
      clearInterval(heartbeat);
      clearTimeout(timer);
      watcher?.close();
      watcher = undefined;
      snapshot = undefined;
      dirty = false;
    });
    res.writeHead(200, {'Content-Type':'text/event-stream', 'X-Accel-Buffering':'no'});
    res.write('retry: 2500\n\n');
    if (clients.size === 1) {
      if (root) watcher = stateWatch(root,wake);
      heartbeat = setInterval(() => {
        for (const client of clients) send(client,': ping\n\n');
      },12_000);
    }
    if (!reading && clients.size === 1) nextRead = performance.now() + 25;
    wake();
    return true;
  };
}
