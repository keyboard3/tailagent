import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createGateway } from '../src/gateway.mjs';
import { createSharedWorkspace } from '../src/shared-workspace.mjs';

async function fixture(t) {
  const { DatabaseSync } = await import('node:sqlite');
  const home = await mkdtemp(join(await realpath(tmpdir()), 'indexed-scope-'));
  const id = randomUUID();
  const path = join(home, '.codex', 'sessions', '2026', '12', '21', 'rollout-2026-12-21T10-20-30-' + id + '.jsonl');
  await mkdir(dirname(path), { recursive: true });
  const db = new DatabaseSync(join(home, '.codex', 'state_5.sqlite'));
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  db.exec(`CREATE TABLE threads(id TEXT, rollout_path TEXT, source TEXT, creator_user_id TEXT,
    creator_account_id TEXT, archived INTEGER, attached_thread_parent_id TEXT)`);
  db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,0,NULL)').run(id, path, 'vscode', 'user', 'account');
  const header = overrides => writeFile(path, JSON.stringify({ type: 'session_meta',
    payload: { id, creator_user_id: 'user', creator_account_id: 'account', ...overrides } }) + '\n');
  await header();
  const account = { userId: 'user', accountId: 'account', sessionId: 'session' };
  const thread = { id, path, source: 'vscode', ephemeral: false };
  const options = { indexed: thread, direct: [], fallback: [] };
  const calls = [];
  const gateway = createGateway({
    windows: true, windowsIndexHome: home, sharedAvailable: async () => true,
    identity: async () => account, sharedGuard: async () => ({ ok: false }),
    transport: {
      close() {},
      async request(method, params) {
        if (method === 'thread/list') {
          assert.equal(params.currentAccountOnly, true);
          assert.equal(params.archived, false);
          if (params.useStateDbOnly) {
            calls.push('index');
            assert.deepEqual(params.includedThreadIds, [id]);
            assert.ok(params.limit > 1);
            if (options.unsupported) throw Object.assign(Error(), { rpcCode: -32602 });
            return { data: [{ ...thread, id: randomUUID() }, options.indexed], nextCursor: null };
          }
          const key = params.includedThreadIds ? 'direct' : 'fallback';
          calls.push(key);
          return { data: options[key], nextCursor: null };
        }
        calls.push(method);
        if (method === 'thread/read') return { thread };
        if (method === 'thread/turns/list') {
          if (options.switchAccount) account.accountId = 'other';
          return { data: [], nextCursor: null };
        }
        assert.fail(method);
      }
    }
  });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records: home });
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const read = (suffix = '') => request('/threads/' + id + suffix, undefined, { method: 'GET', generation });
  return { db, header, calls, read, options, thread, gateway };
}

test('Windows shared reads verify an exact indexed row and recheck the session after reading', async t => {
  const { read, calls, options, thread, gateway } = await fixture(t);
  await read();
  assert.deepEqual(calls.splice(0), ['index', 'thread/turns/list', 'thread/read']);
  await read('?cursor=older&historyOnly=1');
  assert.deepEqual(calls.splice(0), ['index', 'thread/turns/list', 'thread/read']);
  assert.equal((await read('/summary')).thread.id, thread.id);
  assert.deepEqual(calls.splice(0), ['index']);
  await assert.rejects(gateway.send(thread.id, {
    clientId: randomUUID(), sharedAction: 'start', expectedTurnId: randomUUID(), text: 'test'
  }), { statusCode: 404 });
  assert.deepEqual(calls.splice(0), ['direct', 'fallback']);
  options.switchAccount = true;
  await assert.rejects(read(), { statusCode: 409 });
});

test('Windows index misses retain normal discovery and never grant history on partial evidence', async t => {
  const { db, header, calls, read, options, thread } = await fixture(t);
  const denied = async () => {
    await assert.rejects(read(), { statusCode: 404 });
    assert.deepEqual(calls.splice(0), ['index', 'direct', 'fallback']);
  };
  for (const patch of [{ id: randomUUID() }, { archived: true }, { ephemeral: true },
    { attachedToThreadId: randomUUID() }, { source: 'cli' }, { path: thread.path + '.other' }]) {
    options.indexed = { ...thread, ...patch };
    await denied();
  }
  options.indexed = thread;
  await header({ creator_account_id: 'other' });
  await denied();
  await header({ creator_user_id: null });
  await denied();
  await header();
  for (const change of ["creator_user_id='other'", "creator_account_id='other'", 'archived=1',
    "attached_thread_parent_id='parent'"]) {
    db.exec('UPDATE threads SET ' + change);
    await denied();
    db.exec("UPDATE threads SET creator_user_id='user', creator_account_id='account', archived=0, attached_thread_parent_id=NULL");
  }
  options.unsupported = true;
  options.fallback = [thread];
  await read();
  assert.deepEqual(calls, ['index', 'direct', 'fallback', 'thread/turns/list', 'thread/read']);
});
