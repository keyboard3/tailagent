import { watch } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, relative, resolve, sep } from 'node:path';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const rolloutName = new RegExp(`^rollout-(\\d{4}-\\d{2}-\\d{2})T(?:[01]\\d|2[0-3])-[0-5]\\d-[0-5]\\d-(${uuid})(?:_${uuid})?\\.jsonl$`);
const statOptions = { bigint: true };

function matchesRollout(root, path, id) {
  if (typeof path !== 'string' || resolve(path) !== path) return false;
  const parts = relative(root, path).split(sep);
  const match = rolloutName.exec(basename(path));
  if (parts.length !== 4 || !match || match[2] !== id || parts.slice(0, 3).join('-') !== match[1]) {
    return false;
  }
  const date = new Date(`${match[1]}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(match[1]);
}

async function snapshot(root, path) {
  const day = dirname(path);
  const directories = [root, dirname(dirname(day)), dirname(day), day];
  const parents = [];
  for (const directory of directories) {
    const parent = await lstat(directory, statOptions);
    if (!parent.isDirectory() || (directory === root && await realpath(root) !== root)) return null;
    parents.push(parent);
  }
  const file = await lstat(path, statOptions);
  const uid = process.getuid?.();
  if (!file.isFile() || file.nlink !== 1n || (uid !== undefined && file.uid !== BigInt(uid))) return null;
  return [...parents, file];
}

function sameSnapshot(before, after) {
  return after !== null && before.every((file, index) => {
    const current = after[index];
    return file.dev === current.dev && file.ino === current.ino && file.birthtimeNs === current.birthtimeNs;
  });
}

export function createRolloutWatch(root, id, onChange, onLost) {
  let active;
  let closed = false;
  let revision = 0;

  function release() {
    const previous = active;
    active = undefined;
    previous?.handle.close();
  }

  function lost(entry) {
    if (active !== entry) return;
    release();
    if (entry.ready) onLost();
  }

  return {
    async sync(path) {
      if (closed) return false;
      const attempt = ++revision;
      const isCurrent = () => !closed && attempt === revision;
      if (active?.path !== path) release();
      if (!matchesRollout(root, path, id)) return false;

      try {
        const before = await snapshot(root, path);
        if (!isCurrent()) return false;
        if (active?.ready && sameSnapshot(active.identity, before)) return true;
        release();
        if (!before) return false;

        const entry = { path, identity: before, ready: false, pendingChange: false };
        entry.handle = watch(path, { persistent: false }, event => {
          if (active !== entry) return;
          if (event !== 'change') lost(entry);
          else if (entry.ready) onChange();
          else entry.pendingChange = true;
        });
        active = entry;
        entry.handle.on('error', () => lost(entry));

        const after = await snapshot(root, path);
        if (!isCurrent() || active !== entry) return false;
        if (!sameSnapshot(before, after)) {
          release();
          return false;
        }
        entry.ready = true;
        if (entry.pendingChange) onChange();
        return active === entry;
      } catch {
        if (isCurrent()) release();
        return false;
      }
    },
    close() {
      closed = true;
      release();
    }
  };
}
