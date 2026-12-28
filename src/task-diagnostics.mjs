import { lstat, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { normalizeThreadName } from './thread-name.mjs';

const maxLocks = 256;
const maxTasks = 8;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

async function fileIdentity(path, directory = false) {
  const stat = await lstat(path, { bigint: true });
  const actual = await realpath(path);
  const same = process.platform === 'win32' ? actual.toLowerCase() === path.toLowerCase() : actual === path;
  if (!same || !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n)) {
    throw new Error('Unexpected diagnostic store');
  }
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

async function openStore(DatabaseSync, directory, pattern) {
  await fileIdentity(directory, true);
  const names = await readdir(directory);
  const matches = names.filter(name => pattern.test(name));
  if (matches.length !== 1) throw new Error('Ambiguous store');
  const [name] = matches;
  const path = join(directory, name);
  const identity = await fileIdentity(path);
  const wal = names.includes(name + '-wal');
  if (wal !== names.includes(name + '-shm') || names.includes(name + '-journal')) {
    throw new Error('Incomplete store');
  }
  if (wal) {
    await fileIdentity(path + '-wal');
    await fileIdentity(path + '-shm');
  }
  const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    const version = db.prepare('PRAGMA data_version');
    const initial = version.get().data_version;
    return {
      db,
      async unchanged() {
        return await fileIdentity(path) === identity && version.get().data_version === initial;
      }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function label(value) {
  const name = normalizeThreadName(value);
  if (!name || /[\p{Cf}<>@\\/]|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu.test(name)) return;
  return Array.from(name).slice(0, 80).join('');
}

function automationQueries(db) {
  // A heartbeat can run in an existing thread. Matching its target alone
  // would mislabel ordinary turns. Match the recorded turn and definition.
  const prepare = sql => {
    try { return db.prepare(sql); } catch { return null; }
  };
  const heartbeat = prepare(`
    SELECT a.account_id, a.user_id, substr(a.name,1,241) AS name
    FROM local_heartbeat_runs r
    LEFT JOIN automations a
      ON a.kind='heartbeat' AND a.target_thread_id=r.thread_id AND a.name=r.title
    WHERE r.thread_id=? AND r.turn_id=? LIMIT 2`);
  const cron = prepare(`
    SELECT a.account_id, a.user_id, substr(a.name,1,241) AS name, r.created_at
    FROM automation_runs r JOIN automations a ON a.id=r.automation_id
    WHERE r.thread_id=? AND a.kind='cron' LIMIT 2`);
  return (id, thread, turn, account) => {
    const isCron = thread.source === 'automation';
    const rows = isCron ? cron?.all(id) : heartbeat?.all(id, turn.turn_id);
    if (rows?.length !== 1) return;
    const [row] = rows;
    if (isCron && (turn.hasEarlier !== 0 || !Number.isSafeInteger(turn.started_at) || turn.started_at <= 0 ||
        !Number.isSafeInteger(row.created_at) || row.created_at <= 0 ||
        turn.started_at - Math.floor(row.created_at / 1000) < 0 ||
        turn.started_at - Math.floor(row.created_at / 1000) > 60)) return;
    const owned = row.user_id === account.userId && row.account_id === account.accountId;
    // Older definitions lack both owner fields. Require an independent name
    // match on the owned run thread or its exact heartbeat turn.
    const legacy = row.user_id === null && row.account_id === null && (!isCron || row.name === thread.name);
    if (owned || legacy) return label(row.name);
  };
}

function summarize(writers, finished, running) {
  for (const writer of writers) {
    writer.completed = 0;
    writer.running = 0;
    writer.unknown = writer.ids.length;
    delete writer.lastCompletedAt;
    for (const id of new Set(writer.ids)) {
      if (running.has(id)) {
        writer.running++;
        writer.unknown--;
        continue;
      }
      const time = finished.get(id);
      if (!time) continue;
      writer.completed++;
      writer.unknown--;
      writer.lastCompletedAt = Math.max(writer.lastCompletedAt ?? 0, time);
    }
  }
}

// Evidence for the refusal dialog only. No rollout or transcript is read.
export async function taskDiagnostics({ root, platform, held, account, writers = [] }) {
  const stores = [];
  const finished = new Map();
  const running = new Set();
  summarize(writers, finished, running);
  const deadline = performance.now() + 800;
  try {
    if (!['darwin', 'win32'].includes(platform) || !held.size || held.size > maxLocks ||
        ![account?.userId, account?.accountId].every(value => typeof value === 'string' && value.trim())) return [];
    const { DatabaseSync } = await import('node:sqlite');
    const open = async (dir, pattern) => {
      const store = await openStore(DatabaseSync, dir, pattern);
      stores.push(store);
      return store.db;
    };
    const state = await open(root, /^state_\d+\.sqlite$/);
    const history = await open(root, /^thread_history_\d+\.sqlite$/);
    const threadById = state.prepare(`
      SELECT thread_source AS source,
        (attached_thread_parent_id IS NULL AND source IN ('vscode','cli','exec')
          AND ((thread_source='user' AND preview <> '') OR thread_source IN ('automation','agent_created_thread'))) AS eligible,
        CASE WHEN thread_source IN ('user','automation') THEN substr(name,1,241) END AS name,
        CASE WHEN thread_source='user' AND trim(coalesce(name,''))=''
          THEN substr(preview,1,100) END AS fallback
      FROM threads WHERE id=? AND creator_user_id=? AND creator_account_id=?
        AND archived=0`);
    const latestTurn = history.prepare(`
      SELECT turn_id, status, started_at, completed_at,
        EXISTS(SELECT 1 FROM thread_turns earlier WHERE earlier.thread_id=latest.thread_id
          AND earlier.rollout_ordinal < latest.rollout_ordinal) AS hasEarlier
      FROM thread_turns latest WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1`);
    let automation;
    try {
      automation = automationQueries(await open(join(root, 'sqlite'), /^codex\.db$/));
    } catch { /* The desktop automation store is optional. */ }
    const tasks = [];
    const now = Math.floor(Date.now() / 1000);
    for (const id of held.keys()) {
      if (performance.now() >= deadline) return [];
      if (!uuid.test(id)) continue;
      const thread = threadById.get(id, account.userId, account.accountId);
      if (!thread) continue;
      const turn = latestTurn.get(id);
      if (!turn || !uuid.test(turn.turn_id)) continue;
      if (turn.status === 'completed' &&
          Number.isSafeInteger(turn.completed_at) && turn.completed_at > 0 && turn.completed_at <= now &&
          (turn.started_at === null || (Number.isSafeInteger(turn.started_at) &&
            turn.started_at > 0 && turn.started_at <= turn.completed_at))) {
        finished.set(id, turn.completed_at * 1000);
      }
      if (!thread.eligible || turn.status !== 'inProgress' || turn.completed_at !== null || tasks.length >= maxTasks) continue;
      const started = Number.isSafeInteger(turn.started_at) && turn.started_at > 0 && turn.started_at <= now;
      const title = thread.source === 'automation' && !started ? undefined : automation?.(id, thread, turn, account);
      if (title) {
        tasks.push({ kind: 'automation', title });
        running.add(id);
      } else if (thread.source === 'user') {
        const task = { kind: 'task' };
        const name = label(thread.name?.trim() ? thread.name : thread.fallback?.trim().split(/\r?\n/,1)[0]);
        if (name) task.title = name;
        if (started) task.elapsedSeconds = now - turn.started_at;
        tasks.push(task);
        running.add(id);
      }
    }
    for (const store of stores) {
      if (!await store.unchanged() || performance.now() >= deadline) return [];
    }
    summarize(writers, finished, running);
    return tasks;
  } catch {
    return [];
  } finally {
    for (const { db } of stores) db.close();
  }
}
