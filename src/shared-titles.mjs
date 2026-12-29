import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeThreadName } from './thread-name.mjs';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const unnamed = '未命名会话';

function missing(thread) {
  return !thread?.sharedPin && typeof thread?.id === 'string' && uuid.test(thread.id) &&
    (thread.title == null || (typeof thread.title === 'string' &&
      (!thread.title.trim() || thread.title.trim() === unnamed)));
}

async function identity(path, directory = false) {
  const stat = await lstat(path, { bigint: true });
  const actual = await realpath(path);
  const canonical = process.platform === 'win32' ? actual.toLowerCase() === path.toLowerCase() : actual === path;
  if (!canonical || !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n)) {
    throw new Error('Unexpected state path');
  }
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

async function readTitles(home, ids, account) {
  const root = join(home, '.codex');
  const directory = await identity(root, true);
  const names = await readdir(root);
  const files = names.filter(name => /^state_\d+\.sqlite$/.test(name));
  if (files.length !== 1) return;
  const [name] = files;
  const path = join(root, name);
  const before = await identity(path);
  const wal = names.includes(name + '-wal');
  if (wal !== names.includes(name + '-shm') || names.includes(name + '-journal')) return;
  if (wal) {
    await identity(path + '-wal');
    await identity(path + '-shm');
  }

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    const placeholders = [...ids].map(() => '?').join(',');
    const query = db.prepare(`
      SELECT id, title FROM threads
      WHERE id COLLATE BINARY IN (${placeholders})
        AND typeof(title)='text' AND instr(title, char(0))=0
        AND archived=0 AND attached_thread_parent_id IS NULL
        AND source IN ('vscode','cli','exec')
        AND creator_user_id COLLATE BINARY=? AND creator_account_id COLLATE BINARY=?
    `);
    const titles = new Map();
    for (const { id, title } of query.iterate(...ids, account.userId, account.accountId)) {
      if (!ids.has(id) || titles.has(id)) return;
      if (typeof title !== 'string') continue;
      const text = title.trim().replace(/^# Files mentioned by the user:[\s\S]*?## My request:\s*/, '');
      if (text.startsWith('# Files mentioned by the user:')) continue;
      const line = text.split(/[\r\n]/, 1)[0].trim();
      titles.set(id, normalizeThreadName(line.slice(0, 240).replace(/[\uD800-\uDBFF]$/, '')));
    }
    if (await identity(path) === before && await identity(root, true) === directory) return titles;
  } finally {
    db.close();
  }
}

export async function fillSharedTitles(threads, account, home = homedir()) {
  try {
    if (!Array.isArray(threads) || ![account?.userId, account?.accountId].every(
      value => typeof value === 'string' && value.trim())) return;
    const ids = new Set(threads.filter(missing).map(thread => thread.id));
    if (!ids.size || ids.size > 500) return;
    const titles = await readTitles(home, ids, account);
    if (!titles) return;
    for (const thread of threads) {
      if (missing(thread) && titles.get(thread.id)) thread.title = titles.get(thread.id);
    }
  } catch {
    // Titles are optional. Keep the RPC summaries when the state store is unavailable.
  }
}
