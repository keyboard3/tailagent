import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSharedEvents } from '../src/shared-events.mjs';
import { approvalTrace } from '../src/approval-trace.mjs';
import { sharedControls, validateOptions } from '../src/shared-controls.mjs';

const threadId = randomUUID();
const turn = { id: randomUUID(), status: 'inProgress', items: [] };
const params = { threadId, turnId: turn.id, command: 'printf hello', cwd: '/tmp' };
const approval = { id: 22, method: 'item/commandExecution/requestApproval', params };
const cua = { id: 'cua-1', method: 'mcpServer/elicitation/request', params: {
  threadId, turnId: turn.id, serverName: 'cua_repl', mode: 'form', message: 'Allow access?',
  requestedSchema: { type: 'object', properties: {} },
  _meta: { connector_id: 'computer-use', codex_approval_kind: 'mcp_tool_call',
    tool_name: 'click', tool_params: { app: 'Safari' }, persist: ['session', 'always'] }
} };

test('shared Computer Use decisions are one-shot, scoped and never persisted', async () => {
  for (const accept of [true, false]) {
    const state = createSharedEvents(), replies = [];
    state.receive(cua, reply => replies.push(reply));
    const [view] = state.list(threadId, turn);
    assert.match(view.detail, /Safari/);
    const data = { key: view.key, turnId: turn.id, accept, mcpAction: accept ? 'accept' : 'cancel' };
    await assert.rejects(state.answer(randomUUID(), turn, data));
    await state.answer(threadId, turn, data);
    assert.deepEqual(replies, [{ action: accept ? 'accept' : 'cancel', content: null,
      _meta: accept ? null : { codex_approval_cancellation_reason: 'user' } }]);
    await assert.rejects(state.answer(threadId, turn, data));
  }
});

test('unrelated, device-bound, input-bearing and resolved requests cannot be approved', async () => {
  const state = createSharedEvents();
  for (const patch of [{ serverName: 'other' }, { mode: 'openai/userVerification' }, { environmentId: 'remote' },
    ...[{ connector_id: 'other' }, { tool_name: '' }, { approval_presentation: {} }, { approve_disabled: true },
      { execution_bound: true }, { 'openai/browser_client_confirmation': true }, { tool_params: { app: 'Finder' } },
      { tool_params: { app: 'Safari', extra: 'PRIVATE_FIXTURE' } }].map(meta => ({ _meta: { ...cua.params._meta, ...meta } })),
    { requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } },
    { _meta: { ...cua.params._meta, tool_params: {} } }, { message: 'x'.repeat(66000) }]) {
    state.receive({ ...cua, params: { ...cua.params, ...patch } });
    const [view] = state.list(threadId, turn);
    assert.equal(view.desktopOnly, true);
    assert.doesNotMatch(JSON.stringify(view), /PRIVATE_FIXTURE|Finder/);
    await assert.rejects(state.answer(threadId, turn, { key: view.key, turnId: turn.id, accept: true, mcpAction: 'accept' }));
    state.reset();
  }
  state.receive(cua);
  const [view] = state.list(threadId, turn);
  state.receive({ method: 'serverRequest/resolved', params: { threadId, requestId: cua.id } });
  await assert.rejects(state.answer(threadId, turn, { key: view.key, turnId: turn.id, accept: true, mcpAction: 'accept' }));
});
const models = async () => ({ models: [{ id: 'a', efforts: ['low', 'high'] }] });

const mcp = { id: 80, method: 'mcpServer/elicitation/request', params: {
  threadId, turnId: turn.id, mode: 'form', message: 'Allow browser access?', serverName: 'example',
  requestedSchema: { type: 'object', properties: {} },
  _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'],
    connector_name: 'Computer', tool_params: { app: 'Chrome' } }
} };

test('MCP approval replays once and only replies with the explicit single-use action', async () => {
  for (const action of ['accept', 'cancel']) {
    const state = createSharedEvents(), replies = [];
    state.receive(mcp, r => replies.push(r));
    state.receive(mcp, () => assert.fail());
    const [card] = state.list(threadId, turn);
    assert.equal(state.pending, 1);
    assert.equal(card.elicitation, true);
    assert.equal(card.cancelOnly, true);
    assert.match(card.detail, /Chrome/);
    assert.doesNotMatch(card.detail, /always/);
    const data = { key: card.key, turnId: turn.id, accept: action === 'accept', mcpAction: action };
    await assert.rejects(state.answer(threadId, turn, { ...data, accept: false, mcpAction: 'decline' }));
    await assert.rejects(state.answer(threadId, turn, { ...data, mcpAction: undefined }));
    await assert.rejects(state.answer(threadId, turn, { ...data, accept: !data.accept }));
    await assert.rejects(state.answer(threadId, turn, { ...data, forSession: true }));
    await state.answer(threadId, turn, data);
    await assert.rejects(state.answer(threadId, turn, data));
    assert.deepEqual(replies, [{ action, content: null,
      _meta: action === 'cancel' ? { codex_approval_cancellation_reason: 'user' } : null }]);
  }
});

test('ordinary empty MCP forms allow decline independently of cancellation', async () => {
  for (const action of ['accept', 'decline', 'cancel']) {
    const state = createSharedEvents(), replies = [];
    state.receive({ ...mcp, params: { ...mcp.params, _meta: null } }, r => replies.push(r));
    const [card] = state.list(threadId, turn);
    assert.equal(card.cancelOnly, false);
    await state.answer(threadId, turn, { key: card.key, turnId: turn.id, accept: action === 'accept', mcpAction: action });
    assert.deepEqual(replies, [{ action, content: action === 'accept' ? {} : null, _meta: null }]);
  }
});

test('a previously reviewed approval cannot be used after the turn becomes private', async () => {
  const state = createSharedEvents();
  state.receive(mcp, () => assert.fail());
  const [card] = state.list(threadId, turn);
  for (const flag of ['hidden', 'restricted']) {
    const privateTurn = { ...turn, [flag]: true };
    assert.deepEqual(state.list(threadId, privateTurn), []);
    await assert.rejects(state.answer(threadId, privateTurn, {
      key: card.key, turnId: turn.id, accept: true, mcpAction: 'accept'
    }), { statusCode: 409 });
  }
});

test('MCP special flows never expose secrets or allow a generic approval', async () => {
  for (const patch of [{ mode: 'url' }, { mode: 'openai/userVerification' },
    { requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } },
    { _meta: { ...mcp.params._meta, 'openai/elicitation': {} } },
    { message: 'Authorization: Bearer PRIVATE_FIXTURE' },
    { _meta: { ...mcp.params._meta, tool_params_display: [{ name: 'token', display_name: 'token', value: 'PRIVATE_FIXTURE' }] } },
    { _meta: { ...mcp.params._meta, tool_params: { headers: ['Authorization: Bearer PRIVATE_FIXTURE'] },
      tool_params_display: [{ name: 'app', value: 'Chrome' }] } },
    { _meta: { ...mcp.params._meta, tool_params_display: [{ name: 'app', value: 'Edge' }] } },
    { _meta: { ...mcp.params._meta, tool_params: { app: 'PRIVATE_FIXTURE' } } },
    { _meta: { ...mcp.params._meta, tool_params: { token: 'secret' } } }]) {
    const state = createSharedEvents();
    state.receive({ ...mcp, params: { ...mcp.params, ...patch } }, () => assert.fail());
    const [card] = state.list(threadId, turn);
    assert.equal(card.desktopOnly, true);
    assert.ok(!JSON.stringify(card).includes('PRIVATE_FIXTURE'));
    assert.equal(card.detail, undefined);
    await assert.rejects(state.answer(threadId, turn, { key: card.key, turnId: turn.id, accept: true, mcpAction: 'accept' }));
    state.receive({ method: 'serverRequest/resolved', params: { threadId, requestId: mcp.id } });
    assert.equal(state.pending, 0);
  }
});

test('approval diagnostics separate filtered, invalidated and unscoped events without payloads', () => {
  const rows = [], target = { threadId, turnId: turn.id };
  const trace = approvalTrace(target, Date.now() + 60000, row => rows.push(row));
  const events = createSharedEvents(trace);
  const unknown = { id: 'private-id', method: 'unknown/request', params };
  events.receive({ ...unknown, params: { ...params, threadId: randomUUID() } });
  events.receive({ ...unknown, params: {} });
  trace('resume', threadId, turn.id);
  events.receive({ ...unknown, params: {} });
  events.receive(unknown);
  assert.equal(events.pending, 0);
  events.receive(approval);
  events.receive({ method: 'serverRequest/resolved', params: { threadId, requestId: approval.id } });
  assert.deepEqual(rows.map(r => r.event), ['resume', 'missing-thread', 'unsupported', 'received',
    'registered', 'resolved', 'invalidated']);
  assert.equal(rows[1].scope, 'unscoped');
  assert.equal(rows[2].method, 'unknown');
  assert.equal(rows[3].tag, rows[5].tag);
  for (const secret of [threadId, turn.id, unknown.id, unknown.method, params.command, params.cwd])
    assert.ok(!JSON.stringify(rows).includes(secret));
  approvalTrace(target, Date.now() - 1, () => assert.fail())('resume', threadId, turn.id);
  for (let i = 0; i < 300; i++) trace('resume', threadId, turn.id);
  assert.equal(rows.length, 256);
});

test('missing approvals bypass cached settings once per turn and reconnect', async () => {
  const events = createSharedEvents();
  let calls = 0;
  const client = { async request(method, args) {
    assert.equal(method, 'thread/resume');
    assert.deepEqual(args, { threadId, excludeTurns: true });
    calls++;
    return { thread: { id: threadId } };
  } };
  const controls = sharedControls({ client, events });
  const recover = () => controls.subscribe(threadId, false, turn);
  await controls.subscribe(threadId);
  events.receive({ id: 23, method: 'item/tool/requestUserInput', params });
  await Promise.all([recover(), recover()]);
  await recover();
  assert.equal(calls, 2);
  events.reset();
  await controls.subscribe(threadId);
  events.receive(approval);
  events.receive(approval);
  await recover();
  assert.equal(calls, 3);
  assert.equal(events.list(threadId, turn).length, 1);
  events.receive({ method: 'serverRequest/resolved', params: { threadId, requestId: 22 } });
  await recover();
  assert.equal(calls, 4);
  await controls.subscribe(threadId, false, { ...turn, id: randomUUID() });
  assert.equal(calls, 5);
});

test('shared approvals are scoped, one-shot and invalidated by Desktop resolution, disconnect or completion', async () => {
  const state = createSharedEvents(), replies = [];
  const push = () => {
    state.receive(approval, r => replies.push(r));
    return { key: state.list(threadId, turn)[0].key, turnId: turn.id, accept: true };
  };
  const answer = push();
  await assert.rejects(state.answer(randomUUID(), turn, answer));
  await assert.rejects(state.answer(threadId, turn, { ...answer, turnId: 'old' }));
  await state.answer(threadId, turn, answer);
  await assert.rejects(state.answer(threadId, turn, answer));
  for (const invalidate of [
    () => state.receive({ method: 'serverRequest/resolved', params: { threadId, requestId: 22 } }),
    () => state.receive({ method: 'turn/completed', params: { threadId, turn } }),
    () => state.reset()
  ]) {
    const stale = push();
    invalidate();
    await assert.rejects(state.answer(threadId, turn, stale));
  }
  assert.deepEqual(replies, [{ decision: 'accept' }]);
});

test('shared replies respect offered decisions and turn-only grants', async () => {
  const state = createSharedEvents(), replies = [];
  state.receive({ ...approval, params: { ...params, availableDecisions: ['cancel'] } }, r => replies.push(r));
  const data = { key: state.list(threadId, turn)[0].key, turnId: turn.id };
  await assert.rejects(state.answer(threadId, turn, { ...data, accept: true }));
  await state.answer(threadId, turn, { ...data, accept: false });
  const permissions = { network: { enabled: true }, fileSystem: null };
  state.receive({ id: 42, method: 'item/permissions/requestApproval', params: { ...params, permissions } }, r => replies.push(r));
  await state.answer(threadId, turn, { ...data, key: state.list(threadId, turn)[0].key, accept: true });
  assert.deepEqual(replies, [{ decision: 'cancel' }, { permissions, scope: 'turn' }]);
});

test('file approval requires a complete matching diff, and secret prompts stay on Desktop', async () => {
  const state = createSharedEvents();
  state.receive({ id: 1, method: 'item/fileChange/requestApproval', params: { ...params, itemId: 'x' } });
  assert.equal(state.list(threadId, turn)[0].desktopOnly, true);
  const changes = [{ path: 'a.txt', diff: '+hello' }];
  const active = { ...turn, items: [{ id: 'x', type: 'fileChange', changes }] };
  const view = state.list(threadId, active)[0];
  assert.match(view.detail, /hello/);
  changes[0].diff = '+changed';
  await assert.rejects(state.answer(threadId, active, { key: view.key, turnId: turn.id, accept: true }), /已变化/);
  assert.notEqual(state.list(threadId, active)[0].key, view.key);
  state.receive({ id: 2, method: 'item/tool/requestUserInput', params: { ...params, questions: [{ id: 's', isSecret: true, question: 'secret' }] } });
  assert.doesNotMatch(JSON.stringify(state.list(threadId, turn)), /secret/);
});

test('questions validate the offered answers and only return requested fields', async () => {
  const state = createSharedEvents();
  let response;
  const questions = [{ id: 'q', question: 'Pick one', options: [{ label: 'A' }] }];
  state.receive({ id: 42, method: 'item/tool/requestUserInput', params: { ...params, questions } }, r => { response = r; });
  const data = { turnId: turn.id, key: state.list(threadId, turn)[0].key };
  await assert.rejects(state.answer(threadId, turn, { ...data, answers: { q: 'B' } }));
  await state.answer(threadId, turn, { ...data, answers: { q: 'A', extra: 'unwanted' } });
  assert.equal(JSON.stringify(response), '{"answers":{"q":{"answers":["A"]}}}');
});

test('model and permission choices cannot inject arbitrary server settings', async () => {
  for (const choice of [{ model: 'a', effort: 'ultra' }, { access: 'danger-full-access' },
    { access: 'other' }, { approval: 'unknown' }, { model: 'b', effort: 'low' }]) {
    await assert.rejects(validateOptions(choice, models));
  }
  const safe = await validateOptions({ access: 'workspace-write', writableRoots: ['/'], networkAccess: true }, models);
  assert.deepEqual(safe.sandboxPolicy.writableRoots, []);
  assert.equal(safe.sandboxPolicy.networkAccess, false);
  assert.equal((await validateOptions({ access: 'danger-full-access', confirmFull: true }, models)).sandboxPolicy.type, 'dangerFullAccess');
});

test('recheck settings version and roundtrip updates without forcing a new sandbox', async () => {
  const events = createSharedEvents();
  const live = { thread: { id: threadId }, model: 'a', reasoningEffort: 'low', sandbox: { type: 'readOnly' } };
  let writes = 0;
  const client = { async request(method, args) {
    if (method === 'thread/resume') return live;
    assert.equal(method, 'thread/settings/update');
    assert.equal(args.sandboxPolicy, undefined);
    writes++;
    live.reasoningEffort = args.effort;
  } };
  const controls = sharedControls({ client, models, events });
  const old = await controls.subscribe(threadId);
  const change = { model: 'a', effort: 'high', version: old.version };
  live.model = 'another';
  await assert.rejects(controls.update(threadId, change, async () => {}), /已变化/);
  assert.equal(writes, 0);
  live.model = 'a';
  await assert.rejects(controls.update(threadId, change, async () => {
    events.receive({ method: 'thread/settings/updated', params: { threadId, threadSettings: { model: 'another' } } });
  }), /已变化/);
  assert.equal(writes, 0);
  const current = await controls.update(threadId, change, async () => {});
  assert.equal(current.effort, 'high');
  assert.equal(current.access, 'read-only');
  events.receive({ method: 'thread/settings/updated', params: { threadId, threadSettings: { model: 'a', effort: 'low' } } });
  assert.equal((await controls.subscribe(threadId)).effort, 'low');
});

test('revoking access during a settings write prevents a second resume', async () => {
  const events = createSharedEvents();
  const calls = [];
  const client = { async request(method) {
    calls.push(method);
    return { thread: { id: threadId }, model: 'a', effort: 'low' };
  } };
  const controls = sharedControls({ client, models, events });
  const { version } = await controls.subscribe(threadId);
  calls.length = 0;
  await assert.rejects(controls.update(threadId, { model: 'a', effort: 'high', version },
    async () => {}, 'generation', async () => { throw Error('revoked'); }), /revoked/);
  assert.deepEqual(calls, ['thread/resume', 'thread/settings/update']);
});

test('a settings read cannot overwrite a newer Desktop notification', async () => {
  const events = createSharedEvents();
  const pending = Promise.withResolvers();
  const previous = { thread: { id: threadId }, model: 'a', effort: 'low' };
  const controls = sharedControls({ client: { request: () => pending.promise }, models, events });
  const reading = assert.rejects(controls.subscribe(threadId, true), /已变化/);
  events.receive({
    method: 'thread/settings/updated',
    params: { threadId, threadSettings: { model: 'a', effort: 'high' } }
  });
  pending.resolve(previous);
  await reading;
  assert.equal((await controls.subscribe(threadId)).effort, 'high');
});
