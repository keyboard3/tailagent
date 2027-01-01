import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, normalize } from 'node:path';
import { promisify } from 'node:util';
import { sharedTitle } from './shared-display.mjs';
import { normalizeThreadName } from './thread-name.mjs';

const run = promisify(execFile);
const threadId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const maxIds = 500;

function accountHash(userId, accountId) {
  if (![userId, accountId].every(value => typeof value === 'string' && value && value.trim() === value)) return;
  return createHash('sha256').update(JSON.stringify([userId, accountId])).digest('hex');
}

async function databaseIdentity(path) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || await realpath(path) !== path) return;
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

export function createAllowedPins(config) {
  const { database, accounts } = config ?? {};
  if (typeof database !== 'string' || !isAbsolute(database) || normalize(database) !== database ||
      database.includes('\0') || !Array.isArray(accounts) || accounts.length < 2 || accounts.length > 3) return;
  const hashes = new Set(accounts);
  if (hashes.size !== accounts.length || [...hashes].some(value =>
    typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))) return;

  return async (ids, viewer, names) => {
    const allowed = new Set();
    if (!hashes.has(accountHash(viewer?.userId, viewer?.accountId))) return allowed;
    if (!Array.isArray(ids) || !ids.length || ids.length > maxIds) return allowed;
    const requested = new Set(ids);
    for (const id of requested) {
      if (typeof id !== 'string' || !threadId.test(id)) return allowed;
    }
    // Only validated UUIDs can enter the SQL literals.
    const literals = [...requested].map(id => "'" + id + "'").join(',');
    const sql = fields => `SELECT id, creator_user_id, creator_account_id${fields} FROM threads
      WHERE id IN (${literals}) AND archived = 0
        AND thread_section_id = '01984de2-8f74-7c91-a3b2-5c5e937cf318'
        AND attached_thread_parent_id IS NULL
        AND source IN ('vscode', 'cli', 'exec')
      LIMIT ${requested.size + 1}`;
    try {
      const before = await databaseIdentity(database);
      if (!before) return allowed;
      const query = fields => run('/usr/bin/sqlite3', [
        '-batch', '-bail', '-init', '/dev/null', '-readonly', '-json', database, sql(fields)
      ], { timeout: 3000, maxBuffer: 1024 * 1024 });
      // Limit the optional display fields so long prompts cannot exhaust the CLI buffer.
      const nameField = ", CASE WHEN typeof(name)='text' AND length(name)<=240 AND instr(name,char(0))=0 THEN name END AS pin_name";
      const titleField = ", CASE WHEN typeof(title)='text' AND instr(title,char(0))=0 THEN substr(title,1,1024) END AS pin_title";
      const { stdout, stderr } = names ? await query(nameField + titleField)
        .catch(() => query(nameField)).catch(() => query(titleField)).catch(() => query('')) : await query('');
      if (stderr || !stdout || await databaseIdentity(database) !== before) return allowed;
      const rows = JSON.parse(stdout);
      const seen = new Set();
      for (const { id, creator_user_id, creator_account_id, pin_name, pin_title } of rows) {
        if (!requested.has(id) || seen.has(id)) return new Set();
        seen.add(id);
        if (!hashes.has(accountHash(creator_user_id, creator_account_id))) continue;
        allowed.add(id);
        if (names) {
          const name = normalizeThreadName(pin_name);
          const display = name && name !== '未命名会话' ? name : sharedTitle(null, pin_title);
          if (display !== '未命名会话') names.set(id, display);
        }
      }
      return allowed;
    } catch {
      return new Set();
    }
  };
}
