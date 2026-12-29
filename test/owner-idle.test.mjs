import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { checkDesktopIdle } from '../src/owner-idle.mjs';

const threadId = '11111111-1111-1111-1111-111111111111';
const otherId = '22222222-2222-2222-2222-222222222222';
const turnId = '33333333-3333-3333-3333-333333333333';
const account = { userId: 'synthetic-user', accountId: 'synthetic-account', sessionId: 'synthetic-session' };
const event = (type, fields) => ({ type: 'event_msg', payload: { type, ...fields } });
const row = value => `${JSON.stringify(value)}\n`;
const opened = event('task_started', { turn_id: turnId });
const finished = event('task_complete', { turn_id: turnId });

function database(path, sql) {
  const db = new DatabaseSync(path);
  db.exec(sql);
  return db;
}

async function fixture(t, { events = [opened, finished], owner = 11, goal, indexed = true, headerAccount = account, indexAccount = account, wal = false } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'tailagent-idle-')));
  const root = join(home, '.codex');
  const locks = join(root, 'thread-writer-locks');
  const sessions = join(root, 'sessions', '2026', '12', '27');
  const path = join(sessions, `rollout-2026-12-27T01-02-03-${threadId}.jsonl`);
  const lock = join(locks, `${threadId}.lock`);
  const queuePath = join(root, 'queue_1.sqlite');
  let queueWriter;
  t.after(async () => {
    queueWriter?.close();
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(locks, { recursive: true });
  await mkdir(sessions, { recursive: true });
  await writeFile(lock, '');
  await writeFile(path, [
    { type: 'session_meta', payload: { id: threadId, creator_user_id: headerAccount.userId, creator_account_id: headerAccount.accountId } },
    ...events,
  ].map(row).join(''));
  const state = database(join(root, 'state_5.sqlite'), 'CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, creator_user_id TEXT, creator_account_id TEXT)');
  if (indexed) state.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(threadId, path, indexAccount.userId, indexAccount.accountId);
  state.close();
  const goals = database(join(root, 'goals_1.sqlite'), 'CREATE TABLE thread_goals (thread_id TEXT PRIMARY KEY, status TEXT NOT NULL)');
  if (goal) goals.prepare('INSERT INTO thread_goals VALUES (?, ?)').run(threadId, goal);
  goals.close();
  const queue = database(queuePath, 'CREATE TABLE queued_items (thread_id TEXT, payload_json TEXT)');
  if (wal) {
    queue.exec('PRAGMA journal_mode=WAL');
    queueWriter = queue;
  } else {
    queue.close();
  }
  const calls = [];
  const stateStub = { login: account, probe: async id => id === threadId && owner ? [owner] : [] };
  const host = { get platform() { return stateStub.platform; }, owners: async id => stateStub.probe(id) };
  const client = {
    alive: true,
    async request(method, params) {
      assert.equal(method, 'accountSession/list');
      assert.deepEqual(params, { refreshWorkspaceMetadata: false });
      calls.push(method);
      await stateStub.beforeLogin?.(calls.length);
      const login = stateStub.login;
      return {
        activeSessionId: login.sessionId,
        sessions: [{ sessionId: login.sessionId, userId: login.userId, selectedWorkspaceAccountId: login.accountId, isActive: true }],
      };
    },
  };
  return {
    home, path, lock, locks, queuePath, queueWriter, stateStub, calls,
    check: (diagnose = false, requiredWriterPid) => checkDesktopIdle({ client, account, host, home, diagnose, requiredWriterPid }),
  };
}

test('diagnostics preserve refusal, redact internal ids, and discard stale holders or changed logins', async t => {
  const f = await fixture(t, { events: [opened] });
  const denied = await f.check();
  assert.equal(denied.idle, false);
  assert.equal(denied.blockers, undefined);
  const explained = await f.check(true);
  assert.equal(explained.reason, denied.reason);
  assert.equal(explained.blockers[0].kind, 'unknown');
  assert.equal(JSON.stringify(explained).includes(threadId), false);
  assert.equal(JSON.stringify(explained).includes(f.home), false);
  let probes = 0;
  f.stateStub.probe = async () => ++probes === 1 ? [11] : [12];
  assert.deepEqual(await f.check(true), denied);
  f.stateStub.probe = async () => [11];
  f.calls.length = 0;
  f.stateStub.beforeLogin = n => { if (n > 1) f.stateStub.login = {...account, userId:'other'}; };
  assert.deepEqual(await f.check(true), denied);
});

test('accepts a retained idle writer with recognized settings and usage records after a complete turn', async t => {
  const f = await fixture(t, { goal: 'complete', events: [opened, finished, event('thread_settings_applied'), event('token_count')] });
  await writeFile(join(f.locks, '.coordination.lock'), '');
  assert.equal((await f.check()).idle, true);
  assert.equal(f.calls.length, 2);
});

test('accepts a paused goal after the app recorded that the turn was interrupted', async t => {
  const f = await fixture(t, { goal: 'paused', events: [opened, event('turn_aborted', { turn_id: turnId }), event('thread_goal_updated')] });
  assert.equal((await f.check()).idle, true);
});

test('accepts a confirmed dormant lock file even if the old thread has no index entry', async t => {
  const f = await fixture(t, { owner: 0, indexed: false, events: [opened] });
  assert.equal((await f.check()).idle, true);
});

test('accepts a new persisted thread with only its own header and settings', async t => {
  const f = await fixture(t, { events: [event('thread_settings_applied')] });
  assert.equal((await f.check()).idle, true);
});

test('blocks started turns and further user input, approval or unknown events after a terminal turn', async t => {
  for (const events of [
    [opened],
    [opened, event('request_user_input')],
    [opened, finished, event('exec_approval_request')],
    [opened, finished, event('unknown_future_event')],
    [opened, finished, { type: 'response_item', payload: { type: 'message', role: 'user', content: 'synthetic private text' } }],
  ]) {
    const f = await fixture(t, { events });
    const result = await f.check();
    assert.equal(result.idle, false);
    assert.match(result.reason, /任务运行、等待输入/);
    assert.doesNotMatch(result.reason, /synthetic|exec_approval_request/);
  }
});

test('blocks incomplete, corrupt or inaccessible rollout evidence', async t => {
  const partial = await fixture(t);
  await appendFile(partial.path, '{');
  assert.equal((await partial.check()).idle, false);
  const corrupt = await fixture(t);
  await appendFile(corrupt.path, '{bad syntax}\n');
  assert.equal((await corrupt.check()).idle, false);
  const missing = await fixture(t);
  await rm(missing.path);
  assert.equal((await missing.check()).idle, false);
});

test('blocks active and unknown goals despite terminal history', async t => {
  for (const goal of ['active', 'unknown-status']) {
    const f = await fixture(t, { goal });
    assert.match((await f.check()).reason, /待处理的目标/);
  }
});

test('accepts a blocked goal only after its current turn is terminal', async t => {
  const ended = await fixture(t, { goal: 'blocked' });
  assert.equal((await ended.check()).idle, true);
  const pending = await fixture(t, { goal: 'blocked', events: [opened, event('request_user_input')] });
  assert.equal((await pending.check()).idle, false);
  const missingBoundary = await fixture(t, { goal: 'blocked', events: [] });
  assert.equal((await missingBoundary.check()).idle, false);
});

test('blocks queue rows for unlocked threads and sees committed WAL entries', async t => {
  const f = await fixture(t, { owner: 0, wal: true });
  f.queueWriter.prepare('INSERT INTO queued_items VALUES (?, ?)').run(otherId, 'synthetic private queue body');
  const result = await f.check();
  assert.equal(result.idle, false);
  assert.match(result.reason, /排队消息/);
  assert.doesNotMatch(result.reason, /synthetic|22222222/);
});

test('blocks even a queue item added and removed between the two samples', async t => {
  const f = await fixture(t, { wal: true });
  f.stateStub.beforeLogin = async n => {
    if (n === 2) {
      f.queueWriter.prepare('INSERT INTO queued_items VALUES (?, ?)').run(otherId, 'synthetic');
      f.queueWriter.exec('DELETE FROM queued_items');
    }
  };
  const result = await f.check();
  assert.equal(result.idle, false);
  assert.match(result.reason, /刚有变化/);
});

test('blocks unknown or different account ownership and checks the login again', async t => {
  const different = { ...account, accountId: 'synthetic-foreign' };
  for (const settings of [{ indexed: false }, { indexAccount: different }, { headerAccount: different }, {}]) {
    const f = await fixture(t, settings);
    f.stateStub.beforeLogin = async n => { if (n === 2) f.stateStub.login = different; };
    const result = await f.check();
    assert.equal(result.idle, false);
    assert.match(result.reason, /归属无法确认/);
    assert.doesNotMatch(result.reason, /synthetic|11111111|⌘Q|退出/);
  }
});

test('blocks changing writer or added lock during the quiet period', async t => {
  const changed = await fixture(t);
  let checks = 0;
  changed.stateStub.probe = async () => [++checks];
  assert.match((await changed.check()).reason, /刚有变化/);
  const added = await fixture(t);
  added.stateStub.beforeLogin = async n => { if (n === 2) await writeFile(join(added.locks, `${otherId}.lock`), ''); };
  assert.match((await added.check()).reason, /刚有变化/);
});

test('blocks a newly opened turn after the first scan', async t => {
  const f = await fixture(t);
  f.stateStub.beforeLogin = async n => { if (n === 2) await appendFile(f.path, row(opened)); };
  assert.equal((await f.check()).idle, false);
});

test('blocks unavailable writer probes, unsupported lock entries and missing queue evidence', async t => {
  const badProbe = await fixture(t);
  badProbe.stateStub.probe = async () => { throw new Error('synthetic private owner error'); };
  const result = await badProbe.check();
  assert.equal(result.idle, false);
  assert.doesNotMatch(result.reason, /synthetic/);
  const badLock = await fixture(t);
  await writeFile(join(badLock.locks, 'unknown.lock'), '');
  assert.equal((await badLock.check()).idle, false);
  const missing = await fixture(t);
  await rm(missing.queuePath);
  assert.equal((await missing.check()).idle, false);
});

test('Mac explains an unindexed writer without suggesting an exit', async t => {
  const f = await fixture(t, { indexed: false });
  f.stateStub.platform = 'darwin';
  const result = await f.check();
  assert.equal(result.idle, false);
  assert.match(result.reason, /缺少索引/);
  assert.doesNotMatch(result.reason, /synthetic|11111111|⌘Q|退出/);
});

test('a completed turn held by a different service prevents shared migration before Desktop exits',async t=>{
  const f=await fixture(t,{owner:11});
  assert.match((await f.check(false,12)).reason,/其他进程/);
  assert.equal((await f.check(false,11)).idle,true);
});
