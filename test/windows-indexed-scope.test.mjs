import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createGateway } from '../src/gateway.mjs';
import { createSharedWorkspace } from '../src/shared-workspace.mjs';

async function fixture(t, create = false) {
  const { DatabaseSync } = await import('node:sqlite');
  if (create) await mkdir('.tmp', { recursive: true });
  const home = await mkdtemp(join(await realpath(create ? '.tmp' : tmpdir()), 'indexed-scope-'));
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
  const thread = { id, path, source: 'vscode', ephemeral: false, ...(create && { cwd: home, status: { type: 'idle' } }) };
  const options = { indexed: thread, direct: [], fallback: [] };
  const calls = [];
  const gateway = createGateway({
    windows: true, windowsIndexHome: home, sharedAvailable: async () => true,
    identity: async () => account, sharedGuard: async () => ({ ok: create }),
    transport: {
      close() {},
      async request(method, params) {
        if ((options.list || create) && method === 'project/list') return { data: [], nextCursor: null };
        if (method === 'thread/list') {
          assert.equal(params.currentAccountOnly, true);
          assert.equal(params.archived, false);
          if (options.list) {
            if (params.sectionId) return { data: options.pins ?? [], nextCursor: null };
            calls.push(params.includedThreadIds ? (params.useStateDbOnly ? 'verify' : 'direct') : params.useStateDbOnly ? 'preview' : 'discovery');
            if (params.useStateDbOnly && options.unsupported) throw Error('unsupported');
            if (params.useStateDbOnly && options.pages) {
              options.sorts?.push([params.cursor, params.sortKey]);
              if (options.oldSort && params.sortKey === 'recency_at') throw Object.assign(Error(), { rpcCode: -32602 });
              return { ...options.pages.get(params.cursor), readStates: options.states };
            }
            return { data: params.useStateDbOnly ? options.list : options.fallback, readStates: options.states,
              nextCursor: params.useStateDbOnly ? 'index' : 'normal' };
          }
          if (params.useStateDbOnly) {
            calls.push('index');
            if (create && !params.includedThreadIds) return { data: [thread], nextCursor: null };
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
        if (method === 'thread/start' && create) {
          assert.equal(params.cwd, home);
          return { thread };
        }
        if (method === 'turn/start' && create) return { turn: { id: randomUUID() } };
        if (method === 'thread/read') return { thread };
        if (method === 'thread/turns/list') {
          if (options.switchAccount) account.accountId = 'other';
          if (options.turn) return { data: [options.turn], nextCursor: null };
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
  const list = suffix => request('/threads' + suffix, undefined, { method: 'GET', generation });
  const badges = ticket => request('/unread?ticket=' + ticket, undefined, { method: 'GET', generation });
  return { db, header, calls, read, options, thread, gateway, list, badges, generation };
}

test('a confirmed Windows creation uses its exact account index when the list has not caught up', async t => {
  const { db, header, calls, read, options, gateway, generation } = await fixture(t, true);
  const { projects } = await gateway.shared.projects();
  const projectKey = projects.find(project => !project.temporary).key;
  await gateway.shared.create({ clientId: randomUUID(), text: 'first', projectKey }, async () => {}, generation);
  options.indexed = {};
  calls.length = 0;
  await read();
  assert.deepEqual(calls.splice(0), ['index', 'thread/read', 'thread/turns/list', 'thread/read']);
  await header({ creator_account_id: 'other' });
  await assert.rejects(read(), { statusCode: 404 });
  assert.deepEqual(calls.splice(0), ['index', 'thread/read']);
  await header();
  db.exec('UPDATE threads SET archived=1');
  await assert.rejects(read(), { statusCode: 404 });
  assert.deepEqual(calls.splice(0), ['index']);
});

test('Windows list publishes its cursor before badge lookup and verifies the exact candidate', async t => {
  const { list, calls, options, thread, badges, header } = await fixture(t);
  options.list = options.fallback = [thread];
  options.states = { [thread.id]: { firstUnread: { type: 'turn', turnId: 'first' } } };
  options.turn = { id: 'latest', status: 'completed', completedAt: 1,
    items: [{ type: 'agentMessage', id: 'answer', text: 'hello', phase: 'final_answer' }] };
  const page = await list('?cursor=older&deferUnread=1');
  assert.equal(page.nextCursor, 'normal');
  assert.deepEqual(page.unreadPending, [thread.id]);
  assert.equal(page.threads[0].unreadReply, undefined);
  assert.deepEqual(calls.splice(0), ['discovery']);
  await assert.rejects(badges(randomUUID()), { statusCode: 404 });
  const [a,b] = await Promise.all([badges(page.unreadTicket), badges(page.unreadTicket)]);
  assert.deepEqual(a, b);
  assert.deepEqual(a.threads, [{ id: thread.id, unreadReply: { turnId: 'latest', itemId: 'answer' } }]);
  assert.deepEqual(calls.splice(0), ['verify', 'thread/turns/list']);
  await header({ creator_account_id: 'other' });
  await badges(page.unreadTicket);
  assert.deepEqual(calls.splice(0), ['verify', 'direct', 'thread/turns/list']);
  options.states = {};
  assert.equal((await badges(page.unreadTicket)).threads[0].unreadReply, undefined);
  assert.equal((await list('?deferUnread=1')).unreadTicket, undefined);
  options.states[thread.id] = { firstUnread: { type: 'turn', turnId: 'first' } };
  options.switchAccount = true;
  await assert.rejects(badges(page.unreadTicket), { statusCode: 409 });
});

test('badge verification walks one independent index chain for older candidates', async t => {
  const { db, thread, options, calls, list, badges } = await fixture(t);
  const id = randomUUID();
  const path = thread.path.replace(thread.id, id);
  await writeFile(path, JSON.stringify({ type: 'session_meta',
    payload: { id, creator_user_id: 'user', creator_account_id: 'account' } }) + '\n');
  db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,0,NULL)').run(id, path, 'vscode', 'user', 'account');
  options.list = options.fallback = [thread, { ...thread, id, path }];
  options.states = Object.fromEntries(options.list.map(row => [row.id, { firstUnread: { turnId: 't' } }]));
  options.pages = new Map([[null, { data: [], nextCursor: 'only-index' }],
    ['only-index', { data: options.list, nextCursor: null }]]);
  const page = await list('?cursor=older&deferUnread=1');
  options.states[id].firstUnread = null;
  await badges(page.unreadTicket);
  assert.deepEqual(calls, ['discovery', 'preview', 'preview', 'thread/turns/list']);
});

test('verified extensions start from their own head, pin sort order and never expose index cursors', async t => {
  const { list, options, thread, header } = await fixture(t);
  options.list = options.fallback = [thread];
  options.oldSort = true;
  options.sorts = [];
  options.pages = new Map([[null, { data: [], nextCursor: 'state-one' }],
    ['state-one', { data: [thread], nextCursor: 'state-two' }]]);
  const head = await list('?deferUnread=1');
  assert.equal(head.indexedPaging, true);
  assert.equal(head.nextCursor, 'normal');
  const page = await list('?indexDepth=1');
  assert.deepEqual(page.prefix, [[]]);
  assert.equal(page.threads[0].id, thread.id);
  assert.ok(page.nextCursor && !page.nextCursor.includes('state-two'));
  assert.deepEqual(options.sorts, [[null, 'recency_at'], [null, 'updated_at'], ['state-one', 'updated_at']]);
  await assert.rejects(list('?cursor=' + page.nextCursor), { statusCode: 400 });
  for (const query of ['?indexDepth=13','?indexDepth=1&cursor=normal','?indexDepth=0']) {
    await assert.rejects(list(query), { statusCode: 400 });
  }
  await header({ creator_account_id: 'other' });
  assert.deepEqual(await list('?indexDepth=1'), { retryDiscovery: true });
  await header();
  options.pages.get('state-one').nextCursor = 'state-one';
  assert.deepEqual(await list('?indexDepth=1'), { retryDiscovery: true });
});

test('only a Windows preview uses verified index rows, separately from full discovery', async t => {
  const { list, calls, options, thread, header } = await fixture(t);
  options.list = [{ ...thread, name: 'preview' }];
  options.fallback = [{ ...thread, name: 'full' }];
  const [preview, full] = await Promise.all([list('?fast=1'), list('')]);
  assert.equal(preview.threads[0].title, 'preview');
  assert.equal(preview.nextCursor, null);
  assert.equal(full.threads[0].title, 'full');
  assert.equal(full.nextCursor, 'normal');
  assert.deepEqual(calls.splice(0).sort(), ['discovery', 'preview']);
  await list('?fast=1&cursor=page2');
  assert.deepEqual(calls.splice(0), ['discovery']);
  await header({ creator_account_id: 'other' });
  assert.equal((await list('?fast=1')).threads[0].title, 'full');
  assert.deepEqual(calls.splice(0), ['preview', 'discovery']);
  await header();
  options.unsupported = true;
  assert.equal((await list('?fast=1')).threads[0].title, 'full');
});

test('Windows previews verify pinned rows too, including both copies of a duplicate', async t => {
  const { list, calls, options, thread, db } = await fixture(t);
  const pin = { ...thread, name: 'pin', section: { id: '01984de2-8f74-7c91-a3b2-5c5e937cf318' } };
  options.list = [{ ...thread, name: 'recent' }];
  options.pins = [pin];
  assert.deepEqual((await list('?fast=1')).threads.map(row => row.title), ['pin']);
  assert.deepEqual(calls.splice(0), ['preview']);
  for (const change of [{ path: 'wrong' }, { id: randomUUID() }]) {
    options.pins = [{ ...pin, ...change }];
    assert.deepEqual((await list('?fast=1')).threads, []);
    assert.deepEqual(calls.splice(0), ['preview', 'discovery']);
  }
  options.pins = [];
  db.exec('UPDATE threads SET archived=1');
  assert.deepEqual((await list('?fast=1')).threads, []);
  assert.deepEqual(calls, ['preview', 'discovery']);
});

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
