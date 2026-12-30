import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createGateway } from '../src/gateway.mjs';

const start = 1_800_000_000_000;
const minute = 60_000;
const id = index => `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`;
const thread = (index, type, fields) => ({
  id: id(index), source: 'vscode', ephemeral: false, updatedAt: start / 1000,
  status: { type, activeFlags: [] }, preview: 'private preview', ...fields
});
const turn = (index, status, fields) => ({
  id: 'turn-' + index, status, items: [], error: 'private error', ...fields
});

function fixture(t, rolloutRoot) {
  const state = { now: start, threads: [], turns: new Map(), accountId: 'first' };
  t.mock.method(Date, 'now', () => state.now);
  const gateway = createGateway({
    windows: false,
    rolloutRoot,
    sharedGuard: async () => ({ ok: true }),
    sharedAvailable: async () => true,
    identity: async () => ({ userId: 'user', accountId: state.accountId, sessionId: 'session' }),
    transport: {
      async request(method, params) {
        if (method === 'thread/list') {
          assert.equal(params.currentAccountOnly, true);
          assert.equal(params.useStateDbOnly, true);
          return { data: state.threads, nextCursor: null };
        }
        assert.equal(method, 'thread/turns/list');
        assert.equal(params.itemsView, 'summary');
        const row = state.turns.get(params.threadId);
        return { data: row ? [row] : [], nextCursor: null };
      },
      close() {}
    }
  });
  t.after(() => gateway.close());
  return { gateway, state };
}

test('terminal task notices use recent, visible, current-account turns with confirmed outcomes', async t => {
  const { gateway, state } = fixture(t);
  state.threads = [
    thread(1, 'idle'), thread(2, 'notLoaded'), thread(3, 'notLoaded'),
    thread(4, 'idle'), thread(5, 'idle', { archived: true }), thread(6, 'idle')
  ];
  state.turns = new Map([
    [id(1), turn(1, 'failed', { completedAt: start / 1000 - 60 })],
    [id(2), turn(2, 'interrupted', { completedAt: start / 1000 - 90 })],
    [id(3), turn(3, 'interrupted')],
    [id(4), turn(4, 'failed', { completedAt: start / 1000 - 90_000 })],
    [id(5), turn(5, 'failed')],
    [id(6), turn(6, 'failed', { hidden: true })]
  ]);
  const expected = { events: [
    { threadId: id(1), turnId: 'turn-1', kind: 'failed', at: start - minute },
    { threadId: id(2), turnId: 'turn-2', kind: 'interrupted', at: start - 90_000 }
  ] };
  assert.deepEqual(await gateway.taskNotifications(), expected);
  assert.deepEqual(await gateway.shared.taskNotifications(), expected);
});

test('a matching rollout abort confirms interruption when history omits the completion time', async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'task-notice-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const rolloutRoot = join(home, '.codex', 'sessions');
  const path = join(rolloutRoot, '2026', '12', '21', `rollout-2026-12-21T10-20-30-${id(1)}.jsonl`);
  await mkdir(dirname(path), { recursive: true });
  const meta = { type: 'session_meta', payload: { id: id(1), creator_user_id: 'user', creator_account_id: 'first' } };
  const record = (type, turnId) => writeFile(path, [meta, { type: 'event_msg', payload: { type, turn_id: turnId } }]
    .map(row => JSON.stringify(row)).join('\n') + '\n');
  const { gateway, state } = fixture(t, rolloutRoot);
  state.threads = [thread(1, 'notLoaded', { path })];
  state.turns.set(id(1), turn(1, 'interrupted'));
  await record('task_started', 'turn-1');
  assert.deepEqual(await gateway.taskNotifications(), { events: [] });
  await record('turn_aborted', 'turn-2');
  assert.deepEqual(await gateway.taskNotifications(), { events: [] });
  await record('turn_aborted', 'turn-1');
  assert.deepEqual(await gateway.taskNotifications(), { events: [
    { threadId: id(1), turnId: 'turn-1', kind: 'interrupted', at: start }
  ] });
});

test('running notices follow the turn at 10 minutes and repeat every 30 minutes', async t => {
  const { gateway, state } = fixture(t);
  state.threads = [thread(1, 'active')];
  state.turns.set(id(1), turn(1, 'inProgress', { startedAt: start / 1000 }));
  const feed = gateway.shared.taskNotifications;
  state.now += 10 * minute - 1;
  assert.deepEqual(await feed(), { events: [] });
  state.now++;
  assert.deepEqual(await feed(), { events: [
    { threadId: id(1), turnId: 'turn-1', kind: 'longRunning', at: start + 10 * minute, slot: 0 }
  ] });
  state.now += 30 * minute;
  assert.deepEqual(await feed(), { events: [
    { threadId: id(1), turnId: 'turn-1', kind: 'longRunning', at: start + 40 * minute, slot: 1 }
  ] });
  state.threads[0].status.activeFlags = ['waitingOnUserInput'];
  assert.deepEqual(await feed(), { events: [] });
  state.threads[0].status.activeFlags = [];
  state.turns.set(id(1), turn(2, 'inProgress'));
  assert.deepEqual(await feed(), { events: [] });
  state.now += 10 * minute;
  assert.equal((await feed()).events[0].turnId, 'turn-2');
  state.accountId = 'new-account';
  assert.deepEqual(await feed(), { events: [] });
});
