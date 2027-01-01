import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createSharedEvents } from '../src/shared-events.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSharedWorkspace, hasPendingShared } from '../src/shared-workspace.mjs';
import { createGateway } from '../src/gateway.mjs';

async function fixture(t, platform) {
  const records = await mkdtemp(join(tmpdir(), 'shared-workspace-'));
  t.after(() => rm(records, { recursive: true, force: true }));
  const id = randomUUID(), turnId = randomUUID(), itemId = randomUUID();
  const account = { userId: 'user', accountId: 'account', sessionId: 'session' };
  const shared = {
    available: async () => true,
    identity: async () => account,
    epoch: randomUUID(),
    pageReplies: async () => [{ thread: { id }, turnId, itemId }]
  };
  const gateway = {
    shared,
    list: async () => ({ unreadIds: new Set([id]), threads: [{ id }, { id: randomUUID(), sharedPin: true }] }),
    history: async () => ({
      contextUsage: { used: 1234, size: 32000 },
      turns: [{ id: turnId, items: [{ images: [{ url: '/api/threads/' + id + '/images/key' }] }] }],
      shared: { turnId, version: 'settings', active: false }
    })
  };
  const request = createSharedWorkspace({ gateway, records, platform });
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const call = (path, body) => request(path, body, { generation, method: body ? 'POST' : 'GET' });
  return { gateway, shared, account, id, turnId, itemId, call, request, records, generation };
}

test('shared phone keeps MCP cancellation distinct from rejection through the workspace', async t => {
  const { call, gateway, shared, id, turnId } = await fixture(t, 'win32');
  const path = '/threads/' + id, turn = { id: turnId, status: 'inProgress', items: [] };
  const events = createSharedEvents(), replies = [];
  events.receive({ id: 1, method: 'mcpServer/elicitation/request', params: {
    threadId: id, turnId, serverName: 'browser', mode: 'form', message: 'Open Chrome?',
    requestedSchema: { type: 'object', properties: {} },
    _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: { app: 'Chrome' },
      tool_params_display: [{ name: 'app', display_name: 'app', value: 'Chrome' }] }
  } }, result => replies.push(result));
  gateway.history = async () => ({ turns: [turn], shared: { turnId, active: true }, approvals: { turnId } });
  shared.action = async (thread, data) => data.action === 'pending'
    ? { requests: events.list(thread, turn) } : events.answer(thread, turn, data);
  const [card] = (await call(path)).requests;
  assert.ok(card.elicitation && card.cancelOnly && card.canAccept);
  const answer = { action: 'answer', expectedTurnId: turnId, turnId, requestId: card.id, accept: false };
  await assert.rejects(call(path, { ...answer, mcpAction: 'decline' }), { statusCode: 409 });
  await call(path, { ...answer, mcpAction: 'cancel' });
  assert.deepEqual(replies, [{ action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'user' } }]);
});

test('file preview only accepts direct requests from the current shared workspace', async t => {
  const { request, shared, id, generation, account } = await fixture(t, 'darwin');
  const body = { threadId: id, path: 'notes.md' };
  const ctx = { generation, method: 'POST' };
  let calls = 0;
  shared.filePreview = async () => {
    calls++;
    return { confirm: true, path: '/notes.md' };
  };
  await assert.rejects(request('/file-preview', body, ctx), { statusCode: 403 });
  assert.equal(calls, 0);
  const direct = { ...ctx, direct: true };
  assert.deepEqual(await request('/file-preview', body, direct), { confirm: true, path: '/notes.md' });
  shared.filePreview = async () => {
    account.accountId = 'changed';
    return { data: 'private' };
  };
  await assert.rejects(request('/file-preview', body, direct), { statusCode: 409 });
});

test('Mac shared pins are added only to the first page after account-only unread discovery', async t => {
  const { call, shared, id, account } = await fixture(t, 'darwin');
  const pin = { id: randomUUID(), sharedPin: true, pinned: true };
  const replies = shared.pageReplies;
  shared.pageReplies = rows => {
    assert.deepEqual(rows.map(row => row.id), [id]);
    return replies();
  };
  shared.withSharedPins = async page => {
    assert.deepEqual(page.threads.map(row => row.id), [id]);
    return { ...page, threads: [pin, ...page.threads] };
  };
  assert.deepEqual((await call('/threads?fast=1')).threads, [pin, { id }]);
  const first = await call('/threads');
  assert.deepEqual(first.threads[0], pin);
  assert.ok(first.threads[1].unreadReply);
  assert.deepEqual((await call('/threads?cursor=next')).threads, first.threads.slice(1));
  shared.withSharedPins = async page => { account.accountId = 'changed'; return page; };
  await assert.rejects(call('/threads'), { statusCode: 409 });
});

test('Mac shared pin access is limited to history and never reserves a write receipt', async t => {
  const { call, gateway, shared, id, turnId, records } = await fixture(t, 'darwin');
  const path = '/threads/' + id;
  const turns = [{ id: turnId, items: [{ kind: 'answer', text: 'history' }] }];
  shared.withSharedPins = async page => page;
  shared.resolveThread = async () => null;
  gateway.history = async (thread, cursor, options) => {
    assert.equal(thread, id);
    assert.equal(options.currentOnly, true);
    if (!options.includeSharedPins) throw Object.assign(new Error(), { statusCode: 404 });
    return {
      sharedPin: true, turns, nextCursor: 'next', approvals: { turnId },
      shared: { turnId, active: true }, settings: { model: 'secret' }, unreadReply: { turnId }
    };
  };
  const detail = await call(path);
  assert.equal(detail.sharedPin, true);
  assert.deepEqual(detail.turns, turns);
  assert.ok(detail.blocked);
  assert.equal(detail.activeId, null);
  assert.deepEqual(detail.requests, []);
  assert.deepEqual(detail.settings, {});
  assert.equal(detail.unreadReply, undefined);
  assert.deepEqual(await call(path + '?cursor=older&historyOnly=1'), { sharedPin: true, turns, nextCursor: 'next' });
  await assert.rejects(call(path + '/transcript'), { statusCode: 404 });
  for (const action of ['rename', 'pin', 'send', 'steer', 'resume', 'edit', 'interrupt', 'settings', 'answer']) {
    await assert.rejects(call(path, { action, clientId: randomUUID(), expectedTurnId: turnId, text: 'x' }), { statusCode: 404 });
  }
  await assert.rejects(call(path + '/read', { turnId }), { statusCode: 404 });
  assert.deepEqual(await readdir(records), []);
});

test('Mac writable shared pins expose only authorized actions and recheck access on every write', async t => {
  const { call, gateway, shared, account, id, turnId, records } = await fixture(t, 'darwin');
  const path = '/threads/' + id;
  const anchor = randomUUID();
  shared.withSharedPins = async page => page;
  shared.resolveThread = async () => null;
  shared.canWritePin = async key => key === id;
  let active = false;
  gateway.history = async () => ({
    sharedPin: true, sharedPinWritable: true, turns: [], writable: !active,
    reason: active ? '运行中' : '', shared: { active, turnId, ...(active && { access: 'danger-full-access' }) }, approvals: { turnId }
  });
  const detail = await call(path);
  assert.equal(detail.sharedPinWritable, true);
  assert.equal(detail.fullAccess, undefined);
  assert.equal(detail.blocked, '');
  assert.deepEqual(detail.requests, []);
  active = true;
  const running = await call(path);
  assert.equal(running.activeId, turnId);
  assert.equal(running.fullAccess, true);
  assert.equal(running.blocked, '运行中');
  const writes = [];
  gateway.send = async (key, input, verify) => {
    await verify();
    writes.push([key, input.sharedAction, input.text]);
    return { state: 'accepted' };
  };
  gateway.rename = async (key, name, verify) => { await verify(); writes.push([key, name]); };
  gateway.pin = async (key, pinned, verify, order) => { await verify(); writes.push([key, pinned, order]); };
  const send = { action: 'send', text: 'hello', expectedTurnId: turnId, clientId: randomUUID() };
  for (const action of ['steer', 'edit', 'interrupt', 'settings', 'answer', 'pin']) {
    await assert.rejects(call(path, { ...send, action, pinned: true }), { statusCode: 404 });
  }
  await assert.rejects(call(path + '/read', send), { statusCode: 404 });
  await assert.rejects(call(path, { ...send, files: [] }), { statusCode: 404 });
  for (const beforeThreadId of [undefined, id, 'bad', [anchor]]) {
    await assert.rejects(call(path, { action: 'reorder', beforeThreadId }), { statusCode: 400 });
  }
  assert.deepEqual(await readdir(records), []);
  assert.equal((await call(path, send)).state, 'accepted');
  assert.equal((await call(path, send)).state, 'unknown');
  gateway.history = async (_, __, { ownsSubmission }) => {
    assert.equal(await ownsSubmission(send.clientId), true);
    assert.equal(await ownsSubmission(randomUUID()), false);
    return { sharedPin: true, turns: [] };
  };
  await call(path);
  await call(path, { action: 'resume', expectedTurnId: turnId, clientId: randomUUID() });
  await call(path, { action: 'rename', name: 'new' });
  await call(path, { action: 'reorder', beforeThreadId: anchor });
  await call(path, { action: 'reorder', beforeThreadId: null });
  await call(path, { action: 'pin', pinned: false });
  shared.canWritePin = async () => false;
  await assert.rejects(call(path, send), { statusCode: 404 });
  shared.canWritePin = async () => { account.sessionId = 'changed'; return true; };
  await assert.rejects(call(path, { action: 'rename', name: 'stale' }), { statusCode: 409 });
  assert.deepEqual(writes, [
    [id, 'start', 'hello'], [id, 'resume', undefined], [id, 'new'],
    [id, true, { beforeThreadId: anchor }], [id, true, { beforeThreadId: null }], [id, false, undefined]
  ]);
});

test('Mac pin sessions use regular controls and images but exclude unread and worktree data', async t => {
  const { call, gateway, shared, id, turnId, generation } = await fixture(t, 'darwin');
  const path = '/threads/' + id;
  const flags = { sharedPin: true, sharedPinWritable: true, sharedPinSession: true };
  let pinned = true;
  shared.resolveThread = async () => null;
  shared.resolveSessionPin = async key => pinned && key === id ? { id, ...flags } : null;
  gateway.history = async (key, cursor, options) => {
    assert.equal(options.includeSharedPins, true);
    assert.equal(options.generation, generation);
    await options.verify();
    return {
      ...flags, approvals: { turnId }, settings: { model: 'a' },
      shared: { active: true, turnId, version: 'v', access: 'danger-full-access' },
      unreadReply: { turnId }, worktree: { name: 'private' },
      turns: [{ id: turnId, items: [{ kind: 'answer', text: 'ok', images: [{ url: '/api' + path + '/images/key' }] }] }]
    };
  };
  const actions = [];
  shared.action = async (key, data, verify) => {
    await verify();
    actions.push(data.action);
    return { requests: [{ key: 'approval', canAccept: true }] };
  };
  const detail = await call(path);
  assert.equal(detail.sharedPinSession, true);
  assert.equal(detail.settings.version, 'v');
  assert.equal(detail.fullAccess, true);
  assert.equal(detail.requests[0].id, 'approval');
  assert.equal(detail.worktree, undefined);
  assert.equal(detail.unreadReply, undefined);
  gateway.image = async (key, image, options) => {
    assert.equal(options.includeSharedPins, true);
    assert.equal(options.generation, generation);
    await options.verify();
    return image;
  };
  const image = detail.turns[0].items[0].images[0].url.slice('/api/shared/workspace'.length);
  assert.equal(await call(image), 'key');
  assert.equal((await call(path + '/transcript')).complete, true);
  await assert.rejects(call(path + '/changes'), { statusCode: 404 });
  await assert.rejects(call(path + '/read', { turnId }), { statusCode: 404 });
  await call(path, { action: 'settings', expectedTurnId: turnId, version: 'v' });
  await call(path, { action: 'answer', expectedTurnId: turnId, turnId, requestId: 'approval', accept: true });
  gateway.send = async (key, data, verify) => {
    await verify();
    actions.push(data.sharedAction);
    return { state: 'accepted' };
  };
  await call(path, { action: 'steer', expectedTurnId: turnId, clientId: randomUUID(), text: 'follow up' });
  assert.deepEqual(actions, ['pending', 'update', 'answer', 'steer']);
  gateway.interrupt = async (key, turn, verify) => { pinned = false; await verify(); };
  await assert.rejects(call(path, { action: 'interrupt', expectedTurnId: turnId }), { statusCode: 404 });
  await assert.rejects(call(image), { statusCode: 404 });
  pinned = true;
  gateway.pin = async (key, value, verify) => {
    pinned = value;
    await verify();
    return { state: 'confirmed' };
  };
  assert.equal((await call(path, { action: 'pin', pinned: false })).state, 'confirmed');
  await assert.rejects(call(path), { statusCode: 404 });
});

test('pin streams recheck access per batch and stop sending immediately after revocation', async t => {
  const { request, shared, id, turnId, itemId, generation, account } = await fixture(t, 'darwin');
  const events = createSharedEvents();
  t.after(() => events.reset());
  shared.resolveThread = async () => null;
  shared.listen = events.listen;
  const frames = [];
  let pinned = true;
  shared.resolveSessionPin = async () => pinned ? { id } : null;
  const open = async () => {
    const stream = Object.assign(new EventEmitter(), {
      writeHead() {},
      write(lines) { frames.push(...lines.trim().split('\n').map(line => JSON.parse(line))); },
      end() { this.writableEnded = true; }
    });
    await request('/threads/' + id + '/live', undefined, { method: 'GET', stream, generation });
    return stream;
  };
  const stream = await open();
  const send = (method, data) => events.receive({ method, params: { threadId: id, turnId, ...data } });
  send('item/started', { item: { type: 'agentMessage', id: itemId } });
  const emit = delta => send('item/agentMessage/delta', { itemId, delta });
  emit('ok');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(frames.at(-1).text, 'ok');
  pinned = false;
  emit('secret');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stream.writableEnded, true);
  assert.equal(frames.at(-1).text, 'ok');
  pinned = true;
  const second = await open();
  account.sessionId = 'switched';
  emit('after switch');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(second.writableEnded, true);
  assert.equal(frames.at(-1).type, 'ready');
});

test('shared detail shows queued input without blocking active turn controls', async t => {
  const { gateway, call, id, turnId } = await fixture(t);
  const queueNotice = '已有消息排队';
  gateway.history = async () => ({
    turns: [{ id: turnId, items: [] }], shared: { turnId, active: true, queueNotice }, writable: true, reason: ''
  });
  const detail = await call('/threads/' + id);
  assert.equal(detail.activeId, turnId);
  assert.equal(detail.queueNotice, queueNotice);
  assert.equal(detail.blocked, '');
});

test('shared waiting flags reach detail without granting actions, and clear on completion', async t => {
  const { records, id, turnId, account } = await fixture(t);
  const thread = { id, ephemeral: false, source: 'vscode', status: { type: 'active' } };
  const turn = { id: turnId, status: 'inProgress', items: [] };
  const gateway = createGateway({
    transport: {
      close() {},
      async request(method) {
        if (method === 'thread/list') return { data: [thread], nextCursor: null };
        if (method === 'thread/turns/list') return { data: [turn], nextCursor: null };
        if (method === 'thread/read') return { thread };
        assert.fail(method);
      }
    },
    sharedAvailable: async () => true,
    sharedGuard: async () => ({ ok: false }),
    identity: async () => account
  });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records });
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const read = () => request('/threads/' + id, undefined, { generation, method: 'GET' });
  for (const [flags, status] of [
    [['waitingOnApproval'], 'waitingApproval'], [['waitingOnUserInput'], 'waitingAnswer'],
    [['waitingOnApproval', 'waitingOnUserInput'], 'waitingBoth'], [[], undefined]
  ]) {
    thread.status.activeFlags = flags;
    const detail = await read();
    assert.equal(detail.waitingStatus, status);
    assert.deepEqual(detail.requests, []);
    assert.equal(detail.activeId, null);
  }
  thread.status.activeFlags = ['waitingOnApproval'];
  turn.status = 'completed';
  assert.equal((await read()).waitingStatus, undefined);
});

test('Windows submissions keep only uncertain delivery pending and never resend a client ID', async t => {
  const { gateway, call, request, records, id, turnId, itemId } = await fixture(t, 'win32');
  await call('/threads/' + id + '/read', { turnId, itemId });
  for (const state of ['accepted', 'rejected', 'notDispatched', 'unknown']) {
    const body = { action: 'send', clientId: randomUUID(), text: 'hello', expectedTurnId: turnId };
    const path = '/threads/' + id;
    let calls = 0;
    gateway.send = async () => {
      calls++;
      assert.equal(request.busy(), true);
      assert.equal(await hasPendingShared(records), true);
      if (state === 'notDispatched') throw Object.assign(new Error(), { notDispatched: true });
      return { state };
    };
    assert.equal((await call(path, body)).state, state === 'notDispatched' ? 'rejected' : state);
    assert.equal(request.busy(), false);
    assert.equal(await hasPendingShared(records), state === 'unknown');
    assert.equal((await call(path, body)).state, 'unknown');
    assert.equal(calls, 1);
  }
});

test('Windows creation persists the receipt before clearing the pending marker', async t => {
  const { records, shared, call, id } = await fixture(t, 'win32');
  await rmdir(records);
  const body = { clientId: randomUUID(), text: 'hello' };
  shared.create = async () => {
    assert.equal(await hasPendingShared(records), true);
    return { thread: { id } };
  };
  const accepted = { state: 'accepted', threadId: id };
  assert.deepEqual(await call('/threads', body), accepted);
  assert.equal(await hasPendingShared(records), false);
  assert.deepEqual(await call('/creations/' + body.clientId), accepted);
  shared.create = async () => { throw Error('disconnected'); };
  assert.equal((await call('/threads', { ...body, clientId: randomUUID() })).state, 'unknown');
  assert.equal(await hasPendingShared(records), true);
});

test('busy covers overlapping writes through final authorization and releases on errors', async t => {
  const { request, shared, generation, id, turnId } = await fixture(t);
  const gate = Promise.withResolvers();
  const reached = Promise.withResolvers();
  let checks = 0;
  shared.action = async () => {};
  const answer = request('/threads/' + id, { action: 'answer', expectedTurnId: turnId, turnId }, {
    method: 'POST', generation,
    async authorize() {
      if (++checks === 2) {
        reached.resolve();
        await gate.promise;
      }
    }
  });
  assert.equal(request.busy(), true);
  await reached.promise;
  await assert.rejects(request('/projects', {}, { method: 'POST', generation: 'stale' }));
  assert.equal(request.busy(), true);
  gate.resolve();
  await answer;
  assert.equal(request.busy(), false);
});

test('shared reads check account and connection on both sides of a snapshot', async t => {
  const { gateway, shared, account, call, id } = await fixture(t);
  const page = await call('/threads/' + id);
  assert.equal(page.settings.version, 'settings');
  assert.deepEqual(page.contextUsage, { used: 1234, size: 32000 });
  const image = page.turns[0].items[0].images[0].url.slice('/api/shared/workspace'.length);
  gateway.image = async () => { account.userId = 'changed'; return { bytes: Buffer.from('a') }; };
  await assert.rejects(call(image), { statusCode: 409 });
  account.userId = 'user';
  shared.epoch = randomUUID();
  await assert.rejects(call('/threads'), { statusCode: 409 });
});

test('file preview uses cached resume permissions and rejects a concurrent downgrade without resuming', {
  skip: process.platform !== 'darwin'
}, async t => {
  const { records, id, turnId, account } = await fixture(t);
  const cwd = await realpath(records);
  const path = join(cwd, 'notes.md');
  await writeFile(path, 'hello');
  const thread = { id, cwd, ephemeral: false, source: 'vscode', status: { type: 'idle' }, canAcceptDirectInput: true };
  const settings = { sandboxPolicy: { type: 'workspaceWrite' }, approvalPolicy: 'on-request' };
  const page = data => ({ data, nextCursor: null });
  let resumes = 0;
  let onRead;
  const gateway = createGateway({
    transport: {
      async request(method, params) {
        switch (method) {
          case 'thread/list': return page([thread]);
          case 'thread/turns/list': {
            if (params.itemsView === 'full') await onRead?.();
            return page([{ id: turnId, status: 'completed', items: [{ type: 'agentMessage', text: '[notes](notes.md)' }] }]);
          }
          case 'thread/read': return { thread };
          case 'thread/queue/list': return page([]);
          case 'thread/resume': resumes++; return { thread, ...settings };
          case 'model/list': return page([]);
          default: assert.fail(method);
        }
      },
      close() {}
    },
    sharedAvailable: async () => true,
    sharedGuard: async () => ({ ok: true }),
    identity: async () => account
  });
  t.after(() => gateway.close());
  const preview = () => gateway.shared.filePreview({ threadId: id, path });
  const refresh = () => gateway.shared.action(id, { action: 'settings', turnId });
  assert.deepEqual(await preview(), { confirm: true, path });
  assert.equal(resumes, 0);
  for (const type of ['workspaceWrite', 'dangerFullAccess']) {
    settings.sandboxPolicy = { type };
    await refresh();
    assert.equal((await preview()).data, Buffer.from('hello').toString('base64'));
  }
  assert.equal(resumes, 2);
  onRead = async () => {
    settings.sandboxPolicy = { type: 'readOnly' };
    await refresh();
  };
  await assert.rejects(preview(), { statusCode: 409 });
  assert.equal(resumes, 3);
});

test('shared settings reuse the scoped catalog, read turn metadata and return confirmed settings', async t => {
  const { records, id, turnId, account } = await fixture(t);
  const thread = { id, ephemeral: false, source: 'vscode', status: { type: 'idle' }, canAcceptDirectInput: true };
  const settings = {
    model: 'old', effort: 'low', sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'on-request'
  };
  const page = data => ({ data, nextCursor: null });
  const calls = [];
  const count = method => calls.filter(call => call.method === method).length;
  let guardChecks = 0, allowGuard = () => true, failCatalog = false;
  const gateway = createGateway({
    transport: {
      async request(method, params) {
        calls.push({ method, params });
        switch (method) {
          case 'model/list':
            if (failCatalog) throw Error('offline');
            return page([{ model: account.accountId, displayName: 'Model', hidden: false,
              supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }]);
          case 'thread/list': return page([thread]);
          case 'thread/turns/list': return page([{ id: turnId, status: 'completed', items: [] }]);
          case 'thread/read': return { thread };
          case 'thread/queue/list': return page([]);
          case 'thread/resume': return { thread, ...settings };
          case 'thread/settings/update':
            for (const key of Object.keys(settings)) if (params[key] !== undefined) settings[key] = params[key];
            return {};
          default: assert.fail(method);
        }
      },
      close() {}
    },
    sharedAvailable: async () => true,
    sharedGuard: async () => ({ ok: await allowGuard(++guardChecks) }),
    identity: async () => account
  });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records });
  const status = () => request('/status', undefined, { method: 'GET' });
  const { generation } = await status();
  const getModels = generation => request('/models', undefined, { method: 'GET', generation });
  const apply = body => request('/threads/' + id, { action: 'settings', expectedTurnId: turnId, ...body },
    { method: 'POST', generation });
  const { current } = await gateway.shared.action(id, { action: 'settings', turnId }, undefined, generation);
  guardChecks = 0;
  await Promise.all([getModels(generation), getModels(generation)]);
  const start = calls.length;
  const changed = await apply({ model: 'account', effort: 'high', access: 'workspace-write', version: current.version });
  assert.deepEqual(changed, {
    model: 'account', effort: 'high', access: 'workspace-write', approval: 'on-request', version: changed.version
  });
  assert.notEqual(changed.version, current.version);
  assert.equal(guardChecks, 2);
  assert.equal(count('model/list'), 1);
  const checks = calls.slice(start).filter(call => call.method === 'thread/turns/list');
  assert.deepEqual(checks.map(({ params }) => [params.limit, params.itemsView]), [[1, 'notLoaded'], [1, 'notLoaded']]);
  assert.equal(calls.slice(start).filter(call => call.method === 'thread/resume' && call.params.excludeTurns === true).length, 2);
  await assert.rejects(apply({ approval: 'never', version: current.version }), { statusCode: 409 });
  const guardBlocked = Promise.withResolvers();
  const guardReady = Promise.withResolvers();
  allowGuard = check => {
    if (check === 1) return true;
    guardReady.resolve();
    return guardBlocked.promise;
  };
  guardChecks = 0;
  const pending = assert.rejects(apply({ approval: 'never', version: changed.version }), { statusCode: 409 });
  await guardReady.promise;
  try {
    await assert.rejects(apply({ approval: 'untrusted', version: changed.version }), { statusCode: 409 });
  } finally {
    guardBlocked.resolve(false);
  }
  await pending;
  assert.equal(count('thread/settings/update'), 1);

  account.accountId = 'new-account';
  const newGeneration = (await status()).generation;
  await assert.rejects(getModels(generation), { statusCode: 409 });
  failCatalog = true;
  await assert.rejects(getModels(newGeneration), { statusCode: 503 });
  failCatalog = false;
  assert.equal((await getModels(newGeneration)).models[0].id, 'new-account');
  assert.equal(count('model/list'), 3);
});

test('shared submission passes only explicit shared action and never retries unknown results', async t => {
  const { gateway, call, id, turnId } = await fixture(t);
  const body = { action: 'send', clientId: randomUUID(), text: 'hello', expectedTurnId: turnId };
  const calls = [];
  gateway.send = async (threadId, data, verify) => {
    await verify();
    calls.push([threadId, data.sharedAction]);
    return { state: 'unknown' };
  };
  await Promise.all([call('/threads/' + id, body), call('/threads/' + id, body)]);
  assert.deepEqual(calls, [[id, 'start']]);
  await assert.rejects(call('/threads/' + id, { ...body, action: 'desktop' }), { statusCode: 404 });
});

test('shared resume accepts an empty request and retains submission deduplication', async t => {
  const { gateway, call, id, turnId } = await fixture(t);
  const body = { action: 'resume', clientId: randomUUID(), expectedTurnId: turnId };
  const calls = [];
  gateway.send = async (threadId, data, verify) => {
    await verify();
    calls.push([threadId, data]);
    return { state: 'accepted' };
  };
  assert.equal((await call('/threads/' + id, body)).state, 'accepted');
  assert.equal((await call('/threads/' + id, body)).state, 'unknown');
  assert.deepEqual(calls, [[id, { text: undefined, files: undefined, clientId: body.clientId,
    expectedTurnId: turnId, sharedAction: 'resume' }]]);
  assert.equal((await call('/threads/' + id, { ...body, clientId: randomUUID(), text: 'continue' })).state, 'rejected');
  assert.equal(calls.length, 1);
});

test('fast lists skip unread lookup while full lists retain the latest unread reply', async t => {
  const { call, shared, id, turnId, itemId } = await fixture(t);
  const replies = shared.pageReplies;
  shared.pageReplies = async () => assert.fail('fast list waited for unread replies');
  const fast = await call('/threads?fast=1');
  assert.deepEqual(fast.threads.map(row => row.id), [id]);
  assert.equal(fast.threads[0].unreadReply, undefined);
  shared.pageReplies = replies;
  const full = await call('/threads');
  assert.deepEqual(full.threads[0].unreadReply, { turnId, itemId });
});

test('concurrent lists share a gateway read only for the same generation and cursor', async t => {
  const { call, gateway, shared, request, id } = await fixture(t);
  const gate = Promise.withResolvers();
  const cursors = [];
  gateway.list = async cursor => {
    cursors.push(cursor);
    await gate.promise;
    return { threads: [{ id }] };
  };
  const path = '/threads?fast=1&cursor=first';
  const pending = [call(path), call(path), call('/threads?fast=1&cursor=second')];
  await new Promise(resolve => setImmediate(resolve));
  shared.epoch = randomUUID();
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const current = request(path, undefined, { method: 'GET', generation });
  await new Promise(resolve => setImmediate(resolve));
  gate.resolve();
  const results = await Promise.allSettled([...pending, current]);
  assert.deepEqual(cursors, ['first', 'second', 'first']);
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected', 'rejected', 'fulfilled']);
  assert.equal(results[3].value.threads[0].id, id);
});

test('a shared list snapshot does one unread lookup without delaying fast readers', async t => {
  const { call, shared, gateway } = await fixture(t);
  const list = gateway.list, replies = shared.pageReplies;
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  let lists = 0, reads = 0;
  gateway.list = async () => { lists++; return list(); };
  shared.pageReplies = async () => {
    reads++;
    started.resolve();
    await release.promise;
    return replies();
  };
  const full = [call('/threads'), call('/threads')];
  const fast = await call('/threads?fast=1');
  await started.promise;
  release.resolve();
  const [a, b] = await Promise.all(full);
  assert.equal(lists, 1);
  assert.equal(reads, 1);
  assert.equal(fast.threads[0].unreadReply, undefined);
  assert.ok(a.threads[0].unreadReply);
  assert.deepEqual(a, b);
  assert.notEqual(a.threads[0], b.threads[0]);
  await call('/threads');
  assert.equal(reads, 2);
});

test('shared first page dispatches independent reads before the main list resolves', async t => {
  const gate = Promise.withResolvers();
  const calls = [];
  const gateway = createGateway({ transport: {
    close() {},
    async request(method, params) {
      calls.push(params.sectionId ? 'pins' : method);
      if (method === 'thread/list' && !params.sectionId) await gate.promise;
      return { data: [], nextCursor: null };
    }
  } });
  t.after(() => gateway.close());
  const reading = gateway.list(null, { chatsOnly: true });
  await new Promise(resolve => setImmediate(resolve));
  gate.resolve();
  assert.deepEqual(calls.sort(), ['pins', 'project/list', 'thread/list']);
  assert.deepEqual((await reading).threads, []);
});

test('shared detail overlaps metadata with the write guard and stays blocked on denial', async t => {
  const { id, turnId, records } = await fixture(t);
  const guard = Promise.withResolvers();
  const rolloutRoot = join(await realpath(records), '.codex', 'sessions');
  const day = join(rolloutRoot, '2026', '12', '21');
  await mkdir(day, { recursive: true });
  const path = join(day, 'rollout-2026-12-21T10-20-30-' + id + '.jsonl');
  await writeFile(path, [
    { type: 'session_meta', payload: { id } },
    { type: 'event_msg', payload: { type: 'token_count', info: {
      last_token_usage: { total_tokens: 42 }, model_context_window: 1000
    } } }
  ].map(row => JSON.stringify(row) + '\n').join(''));
  const thread = { id, path, ephemeral: false, source: 'vscode', status: { type: 'idle' }, canAcceptDirectInput: true };
  const calls = [];
  const gateway = createGateway({
    rolloutRoot,
    transport: {
      close() {},
      async request(method) {
        calls.push(method);
        if (method === 'thread/list') return { data: [thread], nextCursor: null };
        if (method === 'thread/read') return { thread };
        if (method === 'thread/turns/list') return { data: [{ id: turnId, status: 'completed', items: [] }], nextCursor: null };
        assert.fail(method);
      }
    },
    sharedGuard: () => { calls.push('guard'); return guard.promise; }
  });
  t.after(() => gateway.close());
  const reading = gateway.history(id, null, { currentOnly: true });
  await new Promise(resolve => setImmediate(resolve));
  const pending = calls.slice();
  guard.resolve({ ok: false });
  const result = await reading;
  assert.deepEqual(pending.slice(0, 2), ['thread/list', 'thread/turns/list']);
  assert.deepEqual(pending.slice(2).sort(), ['guard', 'thread/read']);
  assert.deepEqual(calls, pending);
  assert.equal(result.writable, false);
  assert.deepEqual(result.contextUsage, { used: 42, size: 1000 });
  assert.equal(result.shared, undefined);
});

test('read-only shared pagination checks scope and generation but skips latest turn and write checks', async t => {
  const { records, id, account, turnId } = await fixture(t);
  const thread = { id, ephemeral: false, source: 'vscode' };
  const calls = [];
  let revoke = false;
  const gateway = createGateway({
    transport: {
      close() {},
      async request(method, params) {
        calls.push(method);
        if (method === 'thread/list') return { data: [thread], nextCursor: null };
        if (method === 'thread/read') return { thread };
        if (method === 'thread/turns/list') {
          assert.equal(params.cursor, 'older');
          if (revoke) account.sessionId = 'changed';
          return { data: [{ id: turnId, status: 'completed', items: [] }], nextCursor: 'next' };
        }
        assert.fail(method);
      }
    },
    sharedAvailable: async () => true,
    sharedGuard: async () => { calls.push('guard'); return { ok: true }; },
    identity: async () => account
  });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records });
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const read = () => request('/threads/' + id + '?cursor=older&historyOnly=1', undefined, { method: 'GET', generation });
  const page = await read();
  assert.deepEqual(Object.keys(page).sort(), ['nextCursor', 'turns']);
  assert.equal(page.turns[0].id, turnId);
  assert.equal(page.nextCursor, 'next');
  assert.deepEqual(calls, ['thread/list', 'thread/turns/list', 'thread/read']);
  revoke = true;
  await assert.rejects(read(), { statusCode: 409 });
});

test('only first-page detail requests load settings, never transcript reads', async t => {
  const { call, gateway, id } = await fixture(t);
  const history = gateway.history;
  const options = [];
  gateway.history = async (threadId, cursor, config) => {
    options.push(config);
    return history(threadId, cursor, config);
  };
  const path = '/threads/' + id;
  await call(path);
  await call(path + '?cursor=older');
  await call(path + '/transcript');
  assert.equal(options[0].loadSettings, true);
  assert.notEqual(options[1].loadSettings, true);
  assert.equal(Object.hasOwn(options[2], 'loadSettings'), false);
});

test('shared detail derives unread from its own authorized head, never a previous request or turn', async t => {
  const { records, id, account, turnId, itemId } = await fixture(t);
  const thread = { id, source: 'vscode', ephemeral: false };
  const answer = { type: 'agentMessage', phase: 'final_answer', id: itemId, text: 'done' };
  const completed = { id: turnId, status: 'completed', items: [answer] };
  let latest = completed, unread = true, visible = true, changeAccount = false;
  const calls = [];
  const gateway = createGateway({
    windows: true,
    transport: {
      close() {},
      async request(method, params) {
        calls.push(method);
        if (method === 'thread/list') {
          assert.equal(params.currentAccountOnly, true);
          return {
            data: visible ? [thread] : [], nextCursor: null,
            readStates: unread ? { [id]: { firstUnread: { type: 'turn', turnId } } } : {}
          };
        }
        if (method === 'thread/read') return { thread };
        if (method === 'thread/turns/list') {
          if (changeAccount) account.sessionId = 'another';
          return { data: [latest, { ...completed, id: 'older' }].slice(0, params.limit), nextCursor: null };
        }
        assert.fail(method);
      }
    },
    sharedAvailable: async () => true,
    sharedGuard: async () => ({ ok: false }),
    identity: async () => account
  });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records });
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const path = '/threads/' + id;
  const read = async () => {
    calls.length = 0;
    const result = await request(path, undefined, { method: 'GET', generation });
    assert.deepEqual(calls, ['thread/list', 'thread/turns/list', 'thread/read']);
    return result.unreadReply;
  };
  const expected = { turnId, itemId };
  assert.deepEqual(await read(), expected);
  unread = false;
  assert.equal(await read(), undefined);
  unread = true;
  for (const patch of [{ status: 'inProgress' }, { error: {} }, { itemsView: 'notLoaded' },
    { items: [{ ...answer, moderation: { display: { mode: 'hide' } } }] }, { items: [] }]) {
    latest = { ...completed, ...patch };
    assert.equal(await read(), undefined);
  }
  latest = completed;
  calls.length = 0;
  const receipt = await request(path + '/read', expected, { method: 'POST', generation });
  assert.equal(receipt.cleared, true);
  assert.deepEqual(calls, ['thread/list', 'thread/turns/list']);
  assert.equal(await read(), undefined);
  let checks = 0;
  await assert.rejects(request(path, undefined, {
    method: 'GET', generation,
    authorize() { if (++checks === 2) throw Error('device revoked'); }
  }), /device revoked/);
  assert.equal(checks, 2);
  visible = false;
  await assert.rejects(read(), { statusCode: 404 });
  assert.ok(calls.every(method => method === 'thread/list'));
  visible = true;
  changeAccount = true;
  await assert.rejects(read(), { statusCode: 409 });
});

test('shared read receipts clear only the matching visible reply', async t => {
  const { call, id, turnId, itemId } = await fixture(t);
  const { threads } = await call('/threads');
  assert.equal(threads.length, 1);
  assert.deepEqual(threads[0].unreadReply, { turnId, itemId });
  const path = '/threads/' + id + '/read';
  assert.equal((await call(path, { turnId, itemId: 'stale' })).cleared, false);
  assert.equal((await call(path, { turnId, itemId })).cleared, true);
  assert.equal((await call('/threads')).threads[0].unreadReply, undefined);
});

test('paged reply lookup reads just the latest turn regardless of age and caches per account', async t => {
  const { createGateway } = await import('../src/gateway.mjs');
  const id = randomUUID();
  let account = 'first';
  let reads = 0;
  const transport = {
    close() {},
    async request(method, params) {
      if (method === 'thread/list') return {
        data: [{ id, ephemeral: false, source: 'vscode', archived: false }], nextCursor: null,
        readStates: { [id]: { firstUnread: { type: 'turn', turnId: 'old' } } }
      };
      assert.equal(method, 'thread/turns/list');
      assert.equal(params.limit, 1);
      reads++;
      return { data: [{ id: 'old', status: 'completed', completedAt: 1,
        items: [{ type: 'agentMessage', id: 'answer', text: account, phase: 'final_answer' }] }], nextCursor: null };
    }
  };
  const gateway = createGateway({ transport, sharedAvailable: async () => true,
    sharedGuard: async () => ({ ok: true }), identity: async () => ({ userId: account }) });
  t.after(() => gateway.close());
  const lookup = () => gateway.shared.pageReplies([{ id, updatedAt: 1 }]);
  assert.equal((await lookup())[0]?.turnId, 'old');
  await lookup();
  assert.equal(reads, 1);
  account = 'second';
  await lookup();
  assert.equal(reads, 2);
});

test('creation receipts distinguish rejected validation from uncertain delivery', async t => {
  const { call, shared } = await fixture(t);
  for (const state of ['rejected', 'unknown']) {
    const clientId = randomUUID();
    let calls = 0;
    shared.create = async () => {
      calls++;
      throw Object.assign(new Error(), { notDispatched: state === 'rejected' });
    };
    const body = { clientId, text: 'hello' };
    assert.equal((await call('/threads', body)).state, state);
    assert.equal((await call('/creations/' + clientId)).state, state);
    await call('/threads', body);
    assert.equal(calls, 1);
  }
});

test('shared browser tool inspection checks workspace generation and current request authorization', async t => {
  const { shared, call, id } = await fixture(t);
  let inspected = 0;
  shared.browserTools = async (threadId, verify) => {
    await verify();
    assert.equal(threadId, id);
    inspected++;
    return { state: 'available', count: 1 };
  };
  const route = '/threads/' + id + '/browser-tools';
  assert.equal((await call(route)).count, 1);
  shared.epoch = randomUUID();
  await assert.rejects(call(route), {statusCode:409});
  assert.equal(inspected, 1);
});

test('Mac no longer offers review actions and cannot send stale review feedback', async t => {
  const {call, gateway, id, turnId} = await fixture(t);
  let sends=0;
  gateway.send=async()=>{ sends++; return {state:'accepted'}; };
  const path='/threads/'+id;
  assert.equal((await call('/threads')).threads[0].reviewPending, undefined);
  assert.equal((await call(path)).review, undefined);
  await assert.rejects(call(path,{action:'review',decision:'accept',expectedTurnId:turnId}));
  const feedback=await call(path,{action:'send',text:'feedback',clientId:randomUUID(),reviewOf:turnId,expectedTurnId:turnId});
  assert.equal(feedback.state,'rejected');
  assert.equal(sends,0);
});

test('editing requires explicit replacement confirmation and consumes the request once',async t=>{
  const {gateway,call,id,turnId}=await fixture(t);
  const body={action:'edit',text:'replacement',expectedTurnId:turnId,editItemId:'u',clientId:randomUUID()};
  const path='/threads/'+id;
  let writes=0;
  gateway.send=async(threadId,data,verify)=>{
    await verify();
    assert.equal(threadId,id);
    assert.equal(data.sharedAction,'edit');
    assert.equal(data.editItemId,'u');
    assert.equal(data.expectedTurnId,turnId);
    writes++;
    return {state:'accepted'};
  };
  assert.equal((await call(path,body)).state,'rejected');
  assert.equal(writes,0);
  const confirmed={...body,clientId:randomUUID(),confirmReplace:true};
  assert.equal((await call(path,confirmed)).state,'accepted');
  assert.equal((await call(path,confirmed)).state,'unknown');
  assert.equal(writes,1);
});

test('conversation link lookup rechecks generation before returning a summary', async t => {
  const { shared, id, call } = await fixture(t);
  shared.resolveThread = async target => ({ id: target, title: '目标会话' });
  const path = '/threads/' + id + '/summary';
  assert.deepEqual((await call(path)).thread, {id, title:'目标会话'});
  shared.resolveThread = async () => { shared.epoch = randomUUID(); return { id }; };
  await assert.rejects(call(path), {statusCode:409});
});

test('shared lists include native exec pins without adding executions to recent chats or unread notifications', async t => {
  const { createGateway } = await import('../src/gateway.mjs');
  const { records, account } = await fixture(t);
  const row = (source, pinned = false) => ({
    id: randomUUID(), source, ephemeral: false, parentThreadId: null, updatedAt: 100,
    section: pinned ? { id: '01984de2-8f74-7c91-a3b2-5c5e937cf318' } : null
  });
  const read = row('vscode'), missing = row('cli'), unread = row('cli'), pinned = row('vscode', true);
  const exec = row('exec', true), archived = { ...row('vscode'), archived: true };
  const states = { [read.id]: { firstUnread: null } };
  for (const r of [unread, pinned, exec, archived]) states[r.id] = { firstUnread: { type: 'turn', turnId: 'turn' } };
  const turns = [], sources = [];
  const transport = {
    close() {},
    async request(method, params) {
      if (method === 'thread/turns/list') {
        turns.push(params.threadId);
        return { data: [{ id: 'turn', status: 'completed', completedAt: 1,
          items: [{ id: 'answer', type: 'agentMessage', text: 'response', phase: 'final_answer' }] }], nextCursor: null };
      }
      assert.equal(method, 'thread/list');
      const target = params.includedThreadIds?.[0];
      if (target) return { data: [unread, pinned, exec, missing, read].filter(r => r.id === target), readStates: states, nextCursor: null };
      sources.push([!!params.sectionId, params.sourceKinds]);
      // Also check the defensive filter when a server ignores sourceKinds.
      const data = params.sectionId ? [exec, pinned, row('exec'), { ...row('exec', true), attachedToThreadId: pinned.id }]
        : params.cursor ? [exec, unread] : [read, missing, exec, archived];
      return { data, readStates: states, nextCursor: params.sectionId || params.cursor ? null : 'next' };
    }
  };
  const gateway = createGateway({ transport, sharedAvailable: async () => true, sharedGuard: async () => ({ ok: true }),
    identity: async () => account });
  t.after(() => gateway.close());
  const request = createSharedWorkspace({ gateway, records });
  const { generation } = await request('/status', undefined, { method: 'GET' });
  const list = (path = '/threads') => request(path, undefined, { method: 'GET', generation });
  const first = await list();
  assert.deepEqual(first.threads.map(r => r.id), [exec.id, pinned.id, read.id, missing.id]);
  assert.deepEqual(first.threads.map(r => !!r.unreadReply), [false, true, false, false]);
  assert.equal(first.nextCursor, 'next');
  const next = await list('/threads?cursor=next');
  assert.deepEqual(next.threads.map(r => r.id), [unread.id]);
  assert.ok(next.threads[0].unreadReply);
  assert.equal(first.threads[0].pinned, true);
  assert.deepEqual(sources, [[false, ['vscode', 'cli']], [true, ['vscode', 'cli', 'exec']], [false, ['vscode', 'cli']]]);
  assert.deepEqual(turns, [pinned.id, unread.id]);
  states[unread.id].firstUnread = null;
  assert.equal((await list('/threads?cursor=next')).threads[0].unreadReply, undefined);
  assert.deepEqual(await gateway.shared.pageReplies([{ id: unread.id }, { id: exec.id }, { id: missing.id }]), []);
  assert.deepEqual(turns, [pinned.id, unread.id]);
  // 发送前的检查必须绕过刚才缓存的未读记录，桌面和手机的已读均有效。
  const { scope } = await request.notificationStatus();
  assert.equal(await request.unreadTurn(scope, unread.id), undefined);
  assert.equal(await request.unreadTurn(scope, pinned.id), 'turn');
  const receipt = await request('/threads/' + pinned.id + '/read', first.threads[1].unreadReply,
    { method:'POST', generation });
  assert.equal(receipt.cleared, true);
  assert.equal(await request.unreadTurn(scope, pinned.id), undefined);
});

test('file changes require a current session and a read-only route with opaque file keys', async t => {
  const { gateway, call, request, id } = await fixture(t, 'darwin');
  const path = '/threads/' + id + '/changes';
  const key = 'k'.repeat(43);
  gateway.changes = async (thread, file, countOnly, verify, full) => {
    assert.equal(thread,id);
    await verify();
    return { file, countOnly, full };
  };
  assert.deepEqual(await call(path+'?count=1'), { file:null, countOnly:true, full:false });
  assert.deepEqual(await call(path+'?file='+key), { file:key, countOnly:false, full:false });
  assert.deepEqual(await call(path+'?file='+key+'&full=1'), {file:key, countOnly:false, full:true});
  await assert.rejects(call(path+'?file=../secret'));
  await assert.rejects(call(path, {action:'stage'}));
  await assert.rejects(request(path,undefined,{method:'GET',generation:'expired'}));
});

test('shared live requires current device, generation and thread before sending public deltas', async t => {
  const { request, shared, id, turnId, itemId, generation } = await fixture(t);
  const events = createSharedEvents();
  t.after(() => events.reset());
  shared.listen = events.listen;
  shared.resolveThread = async key => key === id ? { id } : null;
  const frames = [];
  const response = () => Object.assign(new EventEmitter(), {
    writeHead(status, headers) {
      assert.equal(status, 200);
      assert.match(headers['Content-Type'], /ndjson/);
    },
    write(line) { frames.push(JSON.parse(line)); },
    end() { this.writableEnded = true; }
  });
  const stream = response();
  const open = (key, options = {}) => request('/threads/' + key + '/live', undefined,
    { method: 'GET', stream, generation, ...options });
  await assert.rejects(open(id, { generation: 'stale' }), { statusCode: 409 });
  await assert.rejects(open(id, { authorize: async () => { throw Error('revoked'); } }), /revoked/);
  await assert.rejects(open(randomUUID()), { statusCode: 404 });
  assert.equal(frames.length, 0);
  await open(id);
  const send = (method, params) => events.receive({ method, params: { threadId: id, turnId, ...params } });
  const item = { type: 'agentMessage', phase: 'final_answer', id: itemId };
  send('item/started', { item: { ...item, hidden: true } });
  send('item/agentMessage/delta', { itemId, delta: 'hidden' });
  send('item/started', { item });
  send('item/agentMessage/delta', { threadId: randomUUID(), itemId, delta: 'other' });
  send('item/agentMessage/delta', { itemId, delta: '你好' });
  send('item/agentMessage/delta', { itemId, delta: '！' });
  assert.deepEqual(frames.map(f => [f.type, f.kind, f.text, f.offset]), [
    ['ready', undefined, undefined, undefined], ['delta', 'answer', '你好', 0], ['delta', 'answer', '！', 2]
  ]);
  send('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } });
  events.receive({ id: 17, method: 'item/tool/requestUserInput', params: { threadId: id, turnId,
    questions: [{ id: 'q', question: 'private secret', isSecret: true }] } });
  const [desktopRequest] = events.list(id, { id: turnId, status: 'inProgress', items: [] });
  assert.equal(desktopRequest.kind, 'question');
  assert.equal(desktopRequest.desktopOnly, true);
  assert.equal(desktopRequest.questions, undefined);
  send('serverRequest/resolved', { requestId: 17 });
  assert.deepEqual(frames.slice(3), [{ type: 'sync' }, { type: 'sync' }, { type: 'sync' }]);
  events.reset();
  assert.equal(stream.writableEnded, true);
  await open(id, { stream: response() });
  assert.deepEqual(frames.slice(6), [{ type: 'ready' }]);
});

test('project removal requires a direct session and a single-use confirmation bound to its project', async t => {
  const { request, call, shared, gateway, generation, id } = await fixture(t);
  const key = 'a'.repeat(22);
  const route = '/projects/remove';
  const direct = body => request(route, body, { method: 'POST', generation, direct: true });
  const view = { name: 'demo', roots: ['/example/demo'] };
  let writes = 0;
  shared.removeProject = async (target, confirm, verify) => {
    assert.equal(target, key);
    await verify();
    if (confirm) {
      assert.deepEqual(confirm, view);
      writes++;
    }
    return view;
  };
  await assert.rejects(call(route, { key, direct: true }), { statusCode: 403 });
  const first = await direct({ key });
  await assert.rejects(direct({ key: 'b'.repeat(22), confirmation: first.confirmation }));
  const { confirmation } = await direct({ key });
  await assert.rejects(call(route, { key, confirmation }), { statusCode: 403 });
  assert.equal(writes, 0);
  assert.deepEqual(await direct({ key, confirmation }), { removed: true });
  await assert.rejects(direct({ key, confirmation }));
  assert.equal(writes, 1);
  const { hashProjectKey } = await import('../src/shared-display.mjs');
  gateway.list = async () => ({ threads: [{ id, projectKey: hashProjectKey('cwd:/example/demo') }] });
  const result = await call('/threads?fast=1');
  assert.equal(result.threads[0].id, id);
  assert.equal(result.threads[0].skipFolderFallback, true);
});

test('project removal prepares all markers before deletion and preserves prior markers on failure', async t => {
  const { request, shared, generation, records } = await fixture(t);
  const { hashProjectKey } = await import('../src/shared-display.mjs');
  const { readdir } = await import('node:fs/promises');
  const { scope } = await request('/status', undefined, { method: 'GET' });
  const dir = join(records, 'removed-projects-' + scope);
  const marker = root => hashProjectKey('cwd:' + root);
  const roots = ['/prior', '/new', '/blocked'];
  const key = 'a'.repeat(22);
  const direct = confirmation => request('/projects/remove', { key, confirmation },
    { method: 'POST', generation, direct: true });
  const remove = async () => direct((await direct()).confirmation);
  let attempts = 0;
  shared.removeProject = async (_, view, verify, dispatch) => {
    if (!view) return { name: 'demo', roots };
    attempts++;
    await verify();
    if (attempts === 1) throw Error('project changed');
    dispatch();
    throw Error('lost reply');
  };
  await mkdir(dir);
  await writeFile(join(dir, marker('/prior')), '');
  const blocked = join(dir, marker('/blocked'));
  await mkdir(blocked);
  await assert.rejects(remove(), { code: 'EEXIST' });
  assert.equal(attempts, 0);
  await rmdir(blocked);
  assert.deepEqual(await readdir(dir), [marker('/prior')]);
  await assert.rejects(remove(), /project changed/);
  assert.deepEqual(await readdir(dir), [marker('/prior')]);
  await assert.rejects(remove(), /lost reply/);
  assert.deepEqual((await readdir(dir)).sort(), roots.map(marker).sort());
});
