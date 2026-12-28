import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { identity } from './windows-browser.mjs';
import { classifyMacWriters, checkGuardianInit, stamp, MacBusy, UnknownWriter } from './mac-idle-evidence.mjs';
import { readWindowsHeader } from './windows-rollout.mjs';
import { writerDiagnostics } from './writer-diagnostics.mjs';
import { taskDiagnostics } from './task-diagnostics.mjs';

const lockName = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.lock$/;
// A blocked goal waits for a new user action. Its current turn must still
// independently pass the terminal-history check below.
const inactiveGoals = new Set(['paused', 'complete', 'blocked', 'budget_limited']);
const trailingEvents = new Set(['token_count', 'thread_goal_updated', 'thread_goal_cleared', 'thread_settings_applied']);
const trailingRecords = new Set(['token_usage_record', 'dynamic_tools_updated']);
const terminalEvents = new Set(['task_complete', 'turn_aborted']);
const statOptions = { bigint: true };
const tailLimit = 1024 * 1024;
const lockLimit = 256;
const scanMs = 8000;
const quietMs = 750;

const reasons = {
  unknown: '暂时无法核对电脑上的任务状态，等待下次检查。',
  unindexed: '有持锁会话缺少索引或预热证据不足，正在重新核对。',
  writer: '有其他进程正在使用会话，或无法确认写入进程，暂缓接管。',
  account: '电脑登录账号或持锁会话的归属无法确认，暂缓接管。',
  queue: '电脑仍有排队消息，等消息处理后再接管。',
  goal: '电脑上仍有待处理的目标，等目标完成或暂停后再接管。',
  task: '电脑上还有任务运行、等待输入或尚未确认结束。',
  changing: '电脑上的任务状态刚有变化，等待下次检查。',
  idle: '已核对电脑上的任务状态，可以开始接管。',
};

class Pending extends Error {}

function requireEvidence(condition, key = 'unknown') {
  if (!condition) throw new Pending(key);
}

function fileId(stat) {
  requireEvidence(stat.ino !== 0n);
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

function revision(stat) {
  return [fileId(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function directory(path) {
  const stat = await lstat(path, statOptions);
  requireEvidence(stat.isDirectory() && samePath(await realpath(path), path));
  return stat;
}

async function regularFile(path) {
  const stat = await lstat(path, statOptions);
  requireEvidence(stat.isFile() && stat.nlink === 1n && samePath(await realpath(path), path));
  return stat;
}

async function lockEntries(root) {
  const path = join(root, 'thread-writer-locks');
  const before = revision(await directory(path));
  const entries = await readdir(path, { withFileTypes: true });
  requireEvidence(entries.length <= lockLimit);
  const ids = [];
  for (const entry of entries) {
    requireEvidence(entry.isFile());
    // The official lock store keeps a separate lock for directory maintenance.
    if (entry.name === '.coordination.lock') continue;
    requireEvidence(lockName.test(entry.name));
    ids.push(entry.name.slice(0, -5));
  }
  requireEvidence(revision(await directory(path)) === before, 'changing');
  return { ids: ids.sort(), revision: before };
}

async function lockHolders(host, entries, deadline) {
  const held = new Map();
  for (let offset = 0; offset < entries.ids.length; offset += 4) {
    requireEvidence(performance.now() < deadline);
    const ids = entries.ids.slice(offset, offset + 4);
    const samples = await Promise.allSettled(ids.map(id => host.owners(id)));
    for (const [index, sample] of samples.entries()) {
      requireEvidence(sample.status === 'fulfilled');
      const owners = sample.value;
      requireEvidence(Array.isArray(owners) && owners.every(pid => Number.isSafeInteger(pid) && pid > 0));
      if (owners.length) held.set(ids[index], [...new Set(owners)].sort((a, b) => a - b));
    }
  }
  return held;
}

// Rescan after exit: a helper may outlive the window or acquire a new lock
// during shutdown. An unowned lock file alone is not a writer.
export async function writersReleased(home, owners) {
  const root = join(home, '.codex');
  const identity = fileId(await directory(root));
  const first = await lockEntries(root);
  const held = await lockHolders({owners}, first, performance.now() + scanMs);
  if (held.size) return false;
  const last = await lockEntries(root);
  return identity === fileId(await directory(root)) && first.revision === last.revision &&
    JSON.stringify(first.ids) === JSON.stringify(last.ids);
}

async function sameLogin(client, account) {
  let login;
  try {
    login = await identity(client);
  } catch {
    throw new Pending('account');
  }
  return client.alive !== false && ['userId', 'accountId', 'sessionId'].every(key => login[key] === account?.[key]);
}

async function openStore(DatabaseSync, root, names, prefix) {
  const pattern = new RegExp(`^${prefix}_\\d+\\.sqlite$`);
  const files = names.filter(name => pattern.test(name));
  requireEvidence(files.length === 1);
  const [name] = files;
  const path = join(root, name);
  const expected = fileId(await regularFile(path));
  // A WAL reader must see committed data in existing sidecars. Require both
  // files when WAL is in use so the reader never has to initialize a sidecar.
  const wal = names.includes(`${name}-wal`);
  const shm = names.includes(`${name}-shm`);
  requireEvidence(wal === shm && !names.includes(`${name}-journal`));
  if (wal) {
    await regularFile(`${path}-wal`);
    await regularFile(`${path}-shm`);
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    requireEvidence(fileId(await regularFile(path)) === expected, 'changing');
    return {db,path,expected,wal};
  } catch (error) {
    db.close();
    throw error;
  }
}

function metadata(db, goalDb, held, account, platform) {
  if (!held.size) return [];
  const findThread = db.prepare('SELECT rollout_path AS path, creator_user_id AS userId, creator_account_id AS accountId FROM threads WHERE id=?');
  const findGoal = goalDb.prepare('SELECT status FROM thread_goals WHERE thread_id=?');
  return Array.from(held.keys(), id => {
    const row = findThread.get(id);
    if (platform === 'darwin') requireEvidence(row, 'unindexed');
    requireEvidence(row?.userId === account.userId && row.accountId === account.accountId, 'account');
    const goal = findGoal.get(id);
    requireEvidence(!goal || inactiveGoals.has(goal.status), 'goal');
    requireEvidence(typeof row.path === 'string' && row.path.length > 0);
    return { id, path: row.path, goal: goal?.status ?? null };
  });
}

function fileTailState(buffer, bounded, allowEmpty, expectedTurn) {
  requireEvidence(buffer.at(-1) === 10, 'changing');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let end = buffer.length - 1;
  while (end >= 0) {
    const previous = end === 0 ? -1 : buffer.lastIndexOf(10, end - 1);
    if (previous < 0 && bounded) break;
    const { type, payload } = JSON.parse(decoder.decode(buffer.subarray(previous + 1, end)));
    requireEvidence(payload && typeof payload === 'object');
    if (terminalEvents.has(payload.type) && type === 'event_msg') {
      requireEvidence(typeof payload.turn_id === 'string' && payload.turn_id.trim() === payload.turn_id && payload.turn_id.length > 0);
      requireEvidence(!expectedTurn || (payload.type === 'task_complete' && payload.turn_id === expectedTurn), 'task');
      return;
    }
    if (type === 'session_meta' && previous < 0 && allowEmpty) return;
    // Non-task metadata can be persisted after completion. Any other record
    // after the boundary could be the next task or an unfinished request.
    requireEvidence(type === 'event_msg' ? trailingEvents.has(payload.type) : trailingRecords.has(type), 'task');
    end = previous;
  }
  throw new Pending('task');
}

async function rolloutRevision(home, row, account, history) {
  // The shared reader verifies the canonical sessions path and rollout header
  // against this id. Unrecognized paths and compressed live tails fail closed.
  const header = await readWindowsHeader({ home, ...row, expectedParent:row.fact?.parent });
  requireEvidence(header?.userId === account.userId && header.accountId === account.accountId, 'account');
  const path = process.platform === 'win32' ? row.path.replace(/^\\\\\?\\/, '') : row.path;
  requireEvidence(path.endsWith('.jsonl'));
  const before = revision(await regularFile(path));
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat(statOptions);
    const size = Number(stat.size);
    requireEvidence(revision(stat) === before && Number.isSafeInteger(size) && size > 0, 'changing');
    const length = Math.min(size, tailLimit);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.read(buffer, 0, length, size - length);
    requireEvidence(bytesRead === length, 'changing');
    if (row.fact?.guardian) checkGuardianInit(buffer, size > length, row.id, history);
    else fileTailState(buffer, size > length, row.goal !== 'blocked' && !row.fact, row.fact?.turn);
    requireEvidence(revision(await file.stat(statOptions)) === before && revision(await regularFile(path)) === before, 'changing');
    return before;
  } finally {
    await file.close();
  }
}

function queueRevision(db) {
  const row = db.prepare('SELECT EXISTS(SELECT 1 FROM queued_items) AS queued').get();
  requireEvidence(row.queued === 0, 'queue');
  return db.prepare('PRAGMA data_version').get().data_version;
}

// Only enrich a negative decision. Never send internal lock ids or process metadata.
async function explainBlocked(context) {
  const writers = await writerDiagnostics(context).catch(() => []);
  const tasks = await taskDiagnostics({...context, writers}).catch(() => []);
  return [
    ...tasks.map(({kind,title,elapsedSeconds}) => ({kind,title,elapsedSeconds})),
    ...writers.map(({kind,pid,app,locks,completed,running,unknown,lastCompletedAt}) =>
      ({kind,pid,app,locks,completed,running,unknown,lastCompletedAt})),
  ];
}

export async function checkDesktopIdle({ client, account, host, instance, requiredWriterPid, home = homedir(), observe, diagnose = false }) {
  const opened = [];
  let context;
  try {
    requireEvidence(await sameLogin(client, account), 'account');
    const mac = host.platform === 'darwin' && !!instance;
    const deadline = performance.now() + (mac ? 20000 : scanMs);
    const root = join(home, '.codex');
    const rootId = fileId(await directory(root));
    const names = await readdir(root);
    const { DatabaseSync } = await import('node:sqlite');
    const stores = [];
    const attach = async prefix => {
      const store = await openStore(DatabaseSync, root, names, prefix);
      const {db} = store;
      opened.push(db);
      if (mac) stores.push({...store,version:db.prepare('PRAGMA data_version').get().data_version});
      return db;
    };
    const queue = await attach('queue');
    const queueVersion = queueRevision(queue);
    const first = await lockEntries(root);
    const held = await lockHolders(host, first, deadline);
    if (requiredWriterPid !== undefined) {
      requireEvidence(Number.isSafeInteger(requiredWriterPid) && requiredWriterPid > 0 &&
        [...held.values()].every(pids => pids.every(pid => pid === requiredWriterPid)), 'writer');
    }
    if (diagnose && held.size) context = {root, platform:host.platform, held, account, instance};
    const state = held.size ? await attach('state') : null;
    const goals = held.size ? await attach('goals') : null;
    const history = mac && held.size ? await attach('thread_history') : null;
    const sample = async locks => {
      if (!mac) return {rows:metadata(state,goals,locks,account,host.platform)};
      const scope = await host.writerScope({home,instance});
      if (context) context.scope = scope;
      if (!locks.size) return {rows:[],scope,files:[]};
      let snapshot;
      try {
        snapshot = await classifyMacWriters({root,scope,held:locks,state,goals,history,account});
      } catch (err) {
        observe?.({stage:'blocked',error:err});
        if (err instanceof UnknownWriter) throw new Pending('writer');
        throw new Pending(err instanceof MacBusy ? 'task' : 'unindexed');
      }
      const {desktop, facts, witnesses, counts} = snapshot;
      const rows = metadata(state,goals,desktop,account,host.platform).map(row=>({...row,fact:facts.get(row.id)}));
      observe?.({stage:'classified',counts});
      requireEvidence(!counts.active, 'task');
      return {rows,scope,files:witnesses};
    };
    const initial = await sample(held);
    const {rows} = initial;
    const histories = [];
    for (const row of rows) histories.push(await rolloutRevision(home, row, account, history));

    // Keep two observations apart so a newly admitted or consumed task has
    // time to become visible. Any uncertainty keeps Desktop running.
    await delay(quietMs);
    requireEvidence(await sameLogin(client, account), 'account');
    const second = await lockEntries(root);
    requireEvidence(second.revision === first.revision && JSON.stringify(second.ids) === JSON.stringify(first.ids), 'changing');
    const nextHeld = await lockHolders(host, second, deadline);
    requireEvidence(JSON.stringify([...nextHeld]) === JSON.stringify([...held]), 'changing');
    const repeated = await sample(nextHeld);
    requireEvidence(JSON.stringify(repeated) === JSON.stringify(initial), 'changing');
    for (const [index, row] of rows.entries()) {
      requireEvidence(await rolloutRevision(home, row, account, history) === histories[index], 'changing');
    }
    requireEvidence((await lockEntries(root)).revision === second.revision && fileId(await directory(root)) === rootId, 'changing');
    requireEvidence(queueRevision(queue) === queueVersion && performance.now() < deadline, 'changing');
    // The host adapter rechecks these witnesses after locating the actual
    // Quit control. They are private to the relay, never exposed over HTTP.
    const witnesses = rows.map(({path}, i) => ({
      path: process.platform === 'win32' ? path.replace(/^\\\\\?\\/, '') : path,
      size: histories[i].split('/')[3], modified: histories[i].split('/')[4]
    }));
    witnesses.push({path:join(root,'thread-writer-locks'),modified:second.revision.split('/')[4]});
    if (initial.scope) {
      const files = initial.files;
      const absent = [];
      for (const {path,expected,wal} of stores) {
        requireEvidence(fileId(await regularFile(path)) === expected, 'changing');
        files.push(await stamp(path));
        if (wal) files.push(await stamp(path+'-wal'));
        else absent.push(path+'-wal',path+'-shm');
        absent.push(path+'-journal');
      }
      for (const {db,version} of stores) requireEvidence(db.prepare('PRAGMA data_version').get().data_version === version, 'changing');
      requireEvidence(performance.now() < deadline, 'changing');
      return {idle:true,reason:reasons.idle,witnesses,macEvidence:{scope:initial.scope,files,absent,entries:second,holders:[...nextHeld],rootId}};
    }
    return { idle: true, reason: reasons.idle, witnesses };
  } catch (error) {
    if (!(error instanceof Pending)) observe?.({stage:'unavailable',error});
    const code = error instanceof Pending ? error.message : 'unknown';
    const result = { idle: false, reason: reasons[code] };
    if (context && code !== 'changing') {
      try {
        const blockers = await explainBlocked(context);
        if (blockers.length) {
          const ids = [...context.held.keys()];
          const current = await lockHolders(host, {ids}, performance.now() + scanMs);
          if (JSON.stringify([...current]) === JSON.stringify([...context.held]) &&
              await sameLogin(client, account)) result.blockers = blockers;
        }
      } catch { /* Keep the original refusal if evidence is unavailable. */ }
    }
    return result;
  } finally {
    for (const db of opened) {
      try { db.close(); } catch { /* The adapter never writes to these connections. */ }
    }
  }
}

// Reopening an existing lock need not change the directory or file metadata.
// Compare all descriptor owners again, including a previously empty set.
export async function recheckMacIdle({home,instance,host,macEvidence,witnesses}) {
  const {scope,files,absent,entries,holders,rootId} = macEvidence;
  const root = join(home,'.codex');
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const deadline = performance.now()+scanMs;
  if (!same(await lockEntries(root),entries)) return false;
  if (!same([...await lockHolders(host,entries,deadline)],holders)) return false;
  if (!same(await host.writerScope({home,instance}),scope)) return false;
  if (fileId(await directory(root)) !== rootId || !same(await lockEntries(root),entries)) return false;
  for (const path of absent) {
    try { await lstat(path); return false; } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  for (const file of files) {
    if (!same(await stamp(file.path,file.directory),file)) return false;
  }
  for (const entry of witnesses) {
    const current = await stamp(entry.path,entry.size === undefined);
    if (current.modified !== entry.modified || (entry.size !== undefined && current.size !== entry.size)) return false;
  }
  return performance.now() < deadline;
}
