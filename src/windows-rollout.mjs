import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, normalize, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
import { contextUsage } from './context-usage.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const rolloutName = new RegExp(
  '^rollout-(\\d{4}-\\d{2}-\\d{2})T(?:[01]\\d|2[0-3])-[0-5]\\d-[0-5]\\d-(' + uuid + ')(?:_(' + uuid + '))?\\.jsonl$'
);
const maxLine = 1024 ** 2;
const chunkSize = 4096;
const statOptions = { bigint: true };
const windows = process.platform === 'win32';

function localPath(path) {
  if (windows) {
    if (path.startsWith('\\\\?\\')) path = path.slice(4);
    if (!/^[a-z]:\\/i.test(path) || /[<>:"/|?*\x00-\x1f]|[ .](?:\\|$)/.test(path.slice(2))) {
      throw new Error();
    }
    path = path[0].toUpperCase() + path.slice(1);
  } else if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error();
  }
  if (normalize(path) !== path) throw new Error();
  return path;
}

function directories(home, path, id) {
  const root = join(home, '.codex', 'sessions');
  const [year, month, day, name, ...extra] = relative(root, path).split(sep);
  const match = rolloutName.exec(name);
  if (extra.length || !match || (match[2] !== id && match[3] !== id) ||
      [year, month, day].join('-') !== match[1] || join(root, year, month, day, name) !== path) {
    throw new Error();
  }
  const date = new Date(match[1] + 'T00:00:00Z');
  if (!date.toISOString().startsWith(match[1])) throw new Error();
  return [home, join(home, '.codex'), root, join(root, year), join(root, year, month), join(root, year, month, day)];
}

function identity(stat) {
  if (!stat.ino) throw new Error();
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

function fileIdentity(stat) {
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error();
  return [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

async function snapshot(parents, path) {
  const ids = [];
  for (const directory of parents) {
    const stat = await lstat(directory, statOptions);
    if (!stat.isDirectory()) throw new Error();
    ids.push(identity(stat));
  }
  const stat = await lstat(path, statOptions);
  if (localPath(await realpath(path)) !== path) throw new Error();
  return { parents: ids.join(':'), file: fileIdentity(stat) };
}

async function missing(path) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

async function* chunks(file, limit) {
  for (let offset = 0; offset < limit;) {
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, limit - offset));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (!bytesRead) return;
    offset += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

async function firstLine(source) {
  const parts = [];
  let size = 0;
  for await (const chunk of source) {
    const end = chunk.indexOf(10);
    size += end < 0 ? chunk.length : end;
    if (size > maxLine) return null;
    parts.push(end < 0 ? chunk : chunk.subarray(0, end));
    if (end >= 0) return Buffer.concat(parts, size);
  }
  return null;
}

async function compressedLine(file) {
  if (!zlib.createZstdDecompress) return null;
  const decoder = zlib.createZstdDecompress({
    chunkSize, params: { [zlib.constants.ZSTD_d_windowLogMax]: 25 }
  });
  const controller = new AbortController();
  let line;
  try {
    await pipeline(chunks(file, 2 * maxLine), decoder, async source => {
      line = await firstLine(source);
      // Stop the decoder as soon as the first line is complete or oversized.
      controller.abort();
    }, { signal: controller.signal });
  } catch (error) {
    if (!controller.signal.aborted || error.code !== 'ABORT_ERR') throw error;
  }
  return line;
}

function parseHeader(line, id, expectedParent, history) {
  if (!line) return null;
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(line);
  const { type, payload } = JSON.parse(text);
  if (type !== 'session_meta' || payload?.id !== id ||
      (payload.account_scoped !== undefined && typeof payload.account_scoped !== 'boolean')) return null;
  const { creator_user_id: userId, creator_account_id: accountId } = payload;
  if (![userId, accountId].every(value => typeof value === 'string' && value && value.trim() === value))
    return history && !expectedParent ? {} : null;
  if (expectedParent && (payload.parent_thread_id !== expectedParent ||
      payload.source?.subagent?.thread_spawn?.parent_thread_id !== expectedParent)) return null;
  return { userId, accountId };
}

async function readRollout({ home, path, id, expectedParent }, read, history = false) {
  try {
    const explicit = path.endsWith('.jsonl.zst');
    const plain = localPath(explicit ? path.slice(0, -4) : path);
    const parents = directories(localPath(home), plain, id);
    const compressed = await missing(plain);
    if (!compressed && (explicit || !await missing(plain + '.zst'))) return null;
    const target = compressed ? plain + '.zst' : plain;
    const before = await snapshot(parents, target);
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const file = await open(target, flags);
    try {
      const stat = await file.stat(statOptions);
      if (fileIdentity(stat) !== before.file) return null;
      const line = compressed ? await compressedLine(file) : await firstLine(chunks(file, maxLine + 1));
      const header = parseHeader(line, id, expectedParent, history);
      if (!header) return null;
      const result = read ? await read(file, compressed, Number(stat.size)) : header;
      if (!result || fileIdentity(await file.stat(statOptions)) !== before.file) return null;
      const after = await snapshot(parents, target);
      if (before.parents !== after.parents || before.file !== after.file) return null;
      if (!await missing(compressed ? plain : plain + '.zst')) return null;
      return result;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

const tailLimit = 4 * 1024 ** 2;
const compressedLimit = 32 * 1024 ** 2;
const decodedLimit = 64 * 1024 ** 2;

async function readBytes(file, offset, length) {
  const buffer = Buffer.allocUnsafe(length);
  if ((await file.read(buffer, 0, length, offset)).bytesRead !== length) throw new Error();
  return buffer;
}

// Node's zstd stream can return decoded rows even with a missing checksum
// or trailing input. Check that a single frame ends at the exact file size.
async function checkFrame(file, size) {
  const header = await readBytes(file, 0, 5);
  if (header.readUInt32LE() !== 0xfd2fb528) throw new Error();
  const flags = header[4];
  const single = !!(flags & 32);
  const dictionary = [0, 1, 2, 4][flags & 3];
  const content = [single ? 1 : 0, 2, 4, 8][flags >> 6];
  let offset = 5 + (single ? 0 : 1) + dictionary + content;
  for (let n = 0; n < 4096; n++) {
    const block = (await readBytes(file, offset, 3)).readUIntLE(0, 3);
    const type = (block >> 1) & 3;
    if (type === 3) throw new Error();
    offset += 3 + (type === 1 ? 1 : block >> 3);
    if (block & 1) {
      if (offset + (flags & 4 ? 4 : 0) !== size) throw new Error();
      return;
    }
  }
  throw new Error();
}

async function compressedTail(file, size, parse) {
  if (!zlib.createZstdDecompress || size > compressedLimit) return null;
  await checkFrame(file, size);
  const decoder = zlib.createZstdDecompress({
    chunkSize, params: { [zlib.constants.ZSTD_d_windowLogMax]: 25 }
  });
  const tail = [];
  let total = 0, kept = 0;
  await pipeline(chunks(file, size), decoder, async source => {
    for await (const chunk of source) {
      total += chunk.length;
      if (total > decodedLimit) throw new Error();
      tail.push(chunk);
      kept += chunk.length;
      while (kept - tail[0].length >= tailLimit) kept -= tail.shift().length;
    }
  });
  if (decoder.bytesWritten !== size) return null;
  return parse(Buffer.concat(tail, kept), total > kept);
}

function parseEvent(tail, partial) {
  if (tail.at(-1) !== 10) return null;
  // Skip the row straddling the start of a bounded tail.
  const floor = partial ? tail.indexOf(10) + 1 : 0;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  // Earlier tool output cannot supersede a later, complete lifecycle record.
  let end = tail.length - 1;
  while (end >= floor) {
    const start = end === 0 ? 0 : tail.lastIndexOf(10, end - 1) + 1;
    if (end - start > maxLine) return null;
    const { type, payload } = JSON.parse(decoder.decode(tail.subarray(start, end)));
    if (typeof type !== 'string' || !type || !payload || typeof payload !== 'object') return null;
    if (type === 'event_msg') {
      if (typeof payload.type !== 'string' || !payload.type) return null;
      if (['task_complete', 'task_started', 'turn_aborted'].includes(payload.type)) {
        const turnId = payload.turn_id;
        if (typeof turnId !== 'string' || !turnId || turnId.trim() !== turnId) return null;
        return { type: payload.type, turnId };
      }
    }
    end = start - 1;
  }
  return null;
}

async function readTail(file, compressed, size, parse) {
  if (!Number.isSafeInteger(size)) return null;
  if (compressed) return compressedTail(file, size, parse);
  const offset = Math.max(0, size - tailLimit);
  return parse(await readBytes(file, offset, size - offset), offset > 0);
}

function readEvent(file, compressed, size) {
  return readTail(file, compressed, size, parseEvent);
}

function parseUsage(tail, partial) {
  if (tail.at(-1) !== 10) return null;
  const floor = partial ? tail.indexOf(10) + 1 : 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let end = tail.length - 1; end > floor;) {
    const start = tail.lastIndexOf(10, end - 1) + 1;
    if (end - start > maxLine) return null;
    const { type, payload } = JSON.parse(decoder.decode(tail.subarray(start, end)));
    if (!payload || typeof type !== 'string') return null;
    if (type === 'compacted' || type === 'event_msg' &&
        ['context_compacted', 'thread_rolled_back'].includes(payload.type)) return null;
    if (type === 'event_msg' && payload.type === 'token_count') {
      return contextUsage(payload.info?.last_token_usage?.total_tokens, payload.info?.model_context_window);
    }
    end = start - 1;
  }
  return undefined;
}

export function readContextUsage(args) {
  return readRollout(args, async (file, compressed, size) => {
    if (!compressed && size > 64 * 1024) {
      const recent = await readBytes(file, size - 64 * 1024, 64 * 1024);
      const usage = parseUsage(recent, true);
      if (usage !== undefined) return usage;
    }
    return readTail(file, compressed, size, parseUsage);
  }, true);
}

export function readHistoryHeader(args) {
  return readRollout(args, undefined, true);
}

export function readWindowsHeader(args) {
  return readRollout(args);
}

export function readWindowsEvent(args) {
  if (!args.requireRecentStart) return readRollout(args, readEvent);
  return readRollout(args, async (file, compressed, size) => {
    const event = await readEvent(file, compressed, size);
    // An abandoned log may end with task_started. A stale start proves
    // neither that the task is running nor that it was interrupted.
    if (event?.type === 'task_started') {
      const age = Date.now() - (await file.stat()).mtimeMs;
      if (age < -5000 || age > 90000) return null;
    }
    return event;
  });
}
