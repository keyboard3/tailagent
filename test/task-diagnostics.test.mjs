import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { taskDiagnostics } from '../src/task-diagnostics.mjs';

const account = { userId: 'user', accountId: 'workspace' };
const now = Math.floor(Date.now() / 1000);

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'task-diagnostics-'));
  const held = new Map();
  const stores = [];
  t.after(() => {
    for (const db of stores) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function store(file, schema) {
    const db = new DatabaseSync(join(root, file));
    stores.push(db);
    db.exec(schema);
    return db;
  }
  const state = store('state_5.sqlite', `
    CREATE TABLE threads(id TEXT PRIMARY KEY, creator_user_id TEXT, creator_account_id TEXT,
      source TEXT, thread_source TEXT, archived INTEGER, attached_thread_parent_id TEXT, name TEXT, preview TEXT);
  `);
  const history = store('thread_history_1.sqlite', `
    CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, rollout_ordinal INTEGER, status TEXT,
      started_at INTEGER, completed_at INTEGER, PRIMARY KEY(thread_id,turn_id));
    CREATE UNIQUE INDEX idx_thread_turns_page ON thread_turns(thread_id,rollout_ordinal);
  `);
  mkdirSync(join(root, 'sqlite'));
  const desktop = store('sqlite/codex.db', `
    CREATE TABLE automation_runs(thread_id TEXT PRIMARY KEY, automation_id TEXT, created_at INTEGER);
    CREATE TABLE automations(id TEXT PRIMARY KEY, name TEXT, kind TEXT, target_thread_id TEXT, user_id TEXT, account_id TEXT);
    CREATE TABLE local_heartbeat_runs(scope TEXT, thread_id TEXT, turn_id TEXT, title TEXT);
  `);
  function add({ source = 'vscode', type = 'user', archived = 0, parent = null, name = '任务',
    preview = '可见', user = 'user', workspace = 'workspace', status = 'inProgress',
    started = now - 90, completed = null } = {}) {
    const id = randomUUID();
    const turn = randomUUID();
    held.set(id, [123]);
    state.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, user, workspace, source, type, archived, parent, name, preview);
    history.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?,?)')
      .run(id, turn, 2, status, started, completed);
    return { id, turn };
  }
  return { root, held, state, history, desktop, add,
    read: options => taskDiagnostics({ root, held, account, platform: 'darwin', ...options }) };
}

for (const platform of ['darwin', 'win32']) {
  test(platform + ' uses the latest active turn and the bounded list title', async t => {
    const f = fixture(t);
    const { id } = f.add({ name: null, preview: '会话标题\n隐藏内容' });
    f.history.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?,?)')
      .run(id, randomUUID(), 1, 'completed', now - 900, now - 800);
    f.add({ name: '已命名', started: null });
    f.add({ name: randomUUID(), started: now + 3600 });
    f.add({ name: 'a'.repeat(130), started: null });
    f.add({ name: '已完成', status: 'completed', completed: now - 10 });
    const [first, ...rest] = await f.read({ platform });
    assert.equal(first.title, '会话标题');
    assert.equal(first.kind, 'task');
    assert.ok(first.elapsedSeconds >= 90 && first.elapsedSeconds < 120);
    assert.deepEqual(rest, [
      { kind: 'task', title: '已命名' }, { kind: 'task' }, { kind: 'task', title: 'a'.repeat(80) }
    ]);
  });
}

test('only owned, visible, ordinary sessions supply task details and writer totals', async t => {
  const f = fixture(t);
  const done = f.add({ status: 'completed', completed: now - 40 });
  const interrupted = f.add({ status: 'interrupted', completed: now - 5 });
  f.add({ status: 'failed', completed: now - 20 });
  f.add({ type: null, status: 'completed', completed: now - 30 });
  const child = f.add({ type: 'subagent', source: 'subagent', status: 'completed', completed: now - 10 });
  f.add({ archived: 1, status: 'completed', completed: now - 3 });
  f.add({ status: 'completed' });
  f.add({ status: 'completed', completed: now + 60 });
  f.add({ user: 'other', status: 'completed', completed: now - 5 });
  f.add({ workspace: 'other' });
  f.add({ archived: 1 });
  f.add({ parent: randomUUID() });
  f.add({ type: 'subagent' });
  f.add({ type: 'agent_created_thread' });
  f.add({ source: 'unknown' });
  f.add({ preview: '' });
  f.add({ status: 'inProgress', completed: now - 30 });
  f.add({ status: 'unknown' });
  f.add({ name: '正在运行' });
  const writers = [
    { kind: 'app', ids: [...f.held.keys()] },
    { kind: 'unknown', ids: [done.id, child.id, interrupted.id, randomUUID()] }
  ];
  const tasks = await f.read({ writers });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, '正在运行');
  assert.ok(tasks[0].elapsedSeconds >= 90);
  assert.equal(writers[0].completed, 3);
  assert.equal(writers[0].running, 1);
  assert.equal(writers[0].unknown, f.held.size - 4);
  assert.equal(writers[1].completed, 2);
  assert.equal(writers[1].unknown, 2);
  assert.equal(writers[1].lastCompletedAt, (now - 10) * 1000);
  assert.deepEqual(await f.read({ writers, account: { userId: 'user' } }), []);
  assert.equal(writers[0].completed, 0);
  assert.equal(writers[0].running, 0);
  assert.equal(writers[0].unknown, f.held.size);
  assert.equal(writers[0].lastCompletedAt, undefined);
});

test('cron needs the owned run thread and matching definition, including legacy names', async t => {
  const f = fixture(t);
  const definition = f.desktop.prepare('INSERT INTO automations VALUES(?,?,?,?,?,?)');
  const run = f.desktop.prepare('INSERT INTO automation_runs VALUES(?,?,?)');
  for (const [name, user, workspace, threadName, seconds] of [
    ['例行检查', 'user', 'workspace', '会话', 90],
    ['旧版任务', null, null, '旧版任务', 90],
    ['其他账号', 'other', 'workspace', '其他账号', 90],
    ['其他工作区', 'user', 'other', '其他工作区', 90],
    ['未核实', null, null, '会话', 90],
    ['过期记录', 'user', 'workspace', '会话', 3600],
    ['缺少开始时间', 'user', 'workspace', '会话', 90],
    ['后续人工轮次', 'user', 'workspace', '会话', 90]
  ]) {
    const { id } = f.add({ type: 'automation', name: threadName, preview: '',
      started: name === '缺少开始时间' ? null : now - 90 });
    if (name === '后续人工轮次') {
      f.history.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?,?)')
        .run(id, randomUUID(), 1, 'completed', now - 110, now - 100);
    }
    definition.run(name, name, 'cron', null, user, workspace);
    run.run(id, name, (now - seconds) * 1000);
  }
  const writer = { kind: 'app', ids: [...f.held.keys()] };
  assert.deepEqual(await f.read({ writers: [writer] }), [
    { kind: 'automation', title: '例行检查' }, { kind: 'automation', title: '旧版任务' }
  ]);
  assert.equal(writer.running, 2);
  assert.equal(writer.unknown, f.held.size - 2);
});

test('heartbeat matches the exact turn and target, never just a scheduled thread', async t => {
  const f = fixture(t);
  const { id, turn } = f.add({ type: 'agent_created_thread', name: '内部会话' });
  const def = f.desktop.prepare('INSERT INTO automations VALUES(?,?,?,?,?,?)');
  const run = f.desktop.prepare('INSERT INTO local_heartbeat_runs VALUES(?,?,?,?)');
  def.run('a', '定期巡检', 'heartbeat', id, null, null);
  run.run('scope', id, randomUUID(), '定期巡检');
  assert.deepEqual(await f.read(), []);
  for (let i = 0; i < 513; i++) run.run('scope', randomUUID(), randomUUID(), '定期巡检');
  run.run('scope', id, turn, '定期巡检');
  assert.deepEqual(await f.read(), [{ kind: 'automation', title: '定期巡检' }]);
  run.run('other scope', id, turn, '未匹配定义');
  assert.deepEqual(await f.read(), []);
  f.desktop.exec("DELETE FROM local_heartbeat_runs WHERE scope='other scope'");
  def.run('b', '定期巡检', 'heartbeat', id, 'user', 'workspace');
  assert.deepEqual(await f.read(), []);
});

test('limits output and degrades to unknown when a store is missing or ambiguous', async t => {
  const f = fixture(t);
  for (let i = 0; i < 12; i++) f.add();
  const writers = [{ kind: 'unknown', ids: [...f.held.keys()] }];
  assert.equal((await f.read({ writers })).length, 8);
  assert.equal(writers[0].running, 8);
  assert.equal(writers[0].unknown, 4);
  symlinkSync(join(f.root, 'state_5.sqlite'), join(f.root, 'state_6.sqlite'));
  assert.deepEqual(await f.read({ writers }), []);
  assert.equal(writers[0].unknown, 12);
  assert.equal(writers[0].completed, 0);
});
