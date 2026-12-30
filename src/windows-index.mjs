import { lstat, realpath, readdir } from 'node:fs/promises';
import { join } from 'node:path';

async function verify(path, directory = false) {
  const stat = await lstat(path, {bigint:true});
  if (!(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n) ||
      (await realpath(path)).toLowerCase() !== path.toLowerCase()) throw new Error('Unexpected database path');
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}

// The state DB supplies candidates only. The caller must also check the RPC
// list, the exact rollout header and the live login before returning data.
export function readWindowsIndex(home, {userId,accountId}, id = null) {
  return readIndex(home,id,[userId,accountId]);
}

// Expanded Web history still requires a matching Codex thread/list record.
export function readHistoryIndex(home,id) {
  return readIndex(home,id,null);
}

async function readIndex(home,id,creator) {
  const ids = Array.isArray(id) ? id : id == null ? [] : [id];
  if (Array.isArray(id) && !ids.length) return new Map();
  const {DatabaseSync} = await import('node:sqlite');
  const root = join(home,'.codex');
  await verify(root,true);
  const names = await readdir(root);
  const files = names.filter(name => /^state_\d+\.sqlite$/.test(name));
  if (files.length !== 1) throw new Error('Unknown state database');
  const file = join(root,files[0]);
  const before = await verify(file);
  for (const suffix of ['-wal','-shm','-journal']) {
    if (names.includes(files[0]+suffix)) await verify(file+suffix);
  }
  const db = new DatabaseSync(file,{readOnly:true});
  const rows = new Map();
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    const sql = db.prepare("SELECT id, rollout_path AS path, source FROM threads " +
      "WHERE archived=0 AND attached_thread_parent_id IS NULL AND source IN ('vscode','cli','exec') " +
      (creator ? "AND creator_user_id=? AND creator_account_id=?" : "") +
      (ids.length ? " AND id IN (" + ids.map(() => '?').join(',') + ")" : ""));
    for (const row of sql.iterate(...(creator ?? []),...ids)) {
      if (rows.has(row.id)) throw new Error('Ambiguous thread');
      rows.set(row.id,row);
    }
  } finally {
    db.close();
  }
  if (await verify(file) !== before) throw new Error('Database changed');
  return rows;
}
