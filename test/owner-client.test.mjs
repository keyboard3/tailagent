import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createOwnerClient } from '../src/owner-client.mjs';

const executable = 'C:\\Program Files\\Codex & Tools\\codex.exe';

test('starts once, initializes before ordinary RPCs, and accepts split JSONL frames', async () => {
  const notices = [];
  const exits = [];
  const env = { CODEX_HOME: 'fixture-only' };
  const cwd = process.cwd();
  let child;
  const client = createOwnerClient({
    executable, cwd, env, timeoutMs: 2_000,
    onEvent: (method, params) => notices.push({ method, params }),
    onExit: value => exits.push(value),
    spawnProcess(file, args, options) {
      assert.equal(child, undefined);
      assert.equal(file, executable);
      assert.deepEqual(args, ['app-server', '--listen', 'stdio://']);
      assert.deepEqual(options, { cwd, env, stdio: 'pipe', shell: false, windowsHide: true });
      child = spawn(process.execPath, ['-e', `
        const assert = require('node:assert/strict');
        const lines = require('node:readline').createInterface({ input: process.stdin });
        const frame = value => JSON.stringify(value) + '\\r\\n';
        let initialized = false;
        let first;
        lines.on('line', line => {
          const call = JSON.parse(line);
          if (call.method === 'initialize') {
            assert.equal(call.params.capabilities.experimentalApi, true);
            process.stderr.write('fixture'.repeat(16_000));
            process.stdout.write(frame({ id: call.id, result: {} }));
          } else if (call.method === 'initialized') {
            assert.equal(initialized, false);
            assert.equal(Object.hasOwn(call, 'id'), false);
            initialized = true;
          } else {
            assert.equal(initialized, true);
            if (!first) { first = call; return; }
            const bytes = Buffer.from(
              frame({ method: 'app/list/updated', params: { name: '\u4e2d' } }) +
              frame({ id: call.id, result: call.method }) +
              frame({ id: first.id, result: first.params })
            );
            const split = bytes.indexOf(Buffer.from('\u4e2d')) + 1;
            process.stdout.write(bytes.subarray(0, split));
            setTimeout(() => process.stdout.write(bytes.subarray(split)), 10);
          }
        });
      `], { env: {} });
      return child;
    }
  });
  assert.equal(client.alive, false);
  await assert.rejects(client.request('app/list'), { code: 'not_started', dispatched: false });
  const start = client.start();
  try {
    assert.equal(client.start(), start);
    const first = client.request('app/list', { limit: 2 });
    const second = client.request('plugin/list');
    await start;
    assert.equal(client.pid, child.pid);
    assert.equal(client.alive, true);
    assert.deepEqual(await Promise.all([first, second]), [{ limit: 2 }, 'plugin/list']);
    assert.deepEqual(notices, [{ method: 'app/list/updated', params: { name: '\u4e2d' } }]);
    await assert.rejects(client.request('turn/settings/update'), { code: 'disabled', dispatched: false });
  } finally {
    await Promise.all([client.close(), client.close()]);
  }
  assert.equal(client.pid, undefined);
  assert.equal(client.alive, false);
  assert.deepEqual(exits, [{ code: 0, signal: null, expected: true, error: undefined }]);
  await assert.rejects(client.start(), { code: 'closed' });
});

function fixture(t, options = {}) {
  const child = Object.assign(new EventEmitter(), {
    pid: 42, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { assert.fail('Owner clients must never signal the app-server.'); }
  });
  const messages = new EventEmitter();
  const sent = [];
  const receive = (...values) => child.stdout.write(values.map(value => JSON.stringify(value) + '\n').join(''));
  const lines = createInterface({ input: child.stdin });
  lines.on('line', line => {
    const value = JSON.parse(line);
    sent.push(value);
    messages.emit('message', value);
    if (value.method === 'initialize') receive({ id: value.id, result: {} });
  });
  function waitFor(predicate) {
    const previous = sent.find(predicate);
    if (previous) return Promise.resolve(previous);
    return new Promise(resolve => {
      function listen(message) {
        if (!predicate(message)) return;
        messages.off('message', listen);
        resolve(message);
      }
      messages.on('message', listen);
    });
  }
  const { ignoreEof, ...clientOptions } = options;
  if (!ignoreEof) child.stdin.once('end', () => child.emit('exit', 0, null));
  const client = createOwnerClient({
    executable, timeoutMs: 1_000, spawnProcess: () => child, ...clientOptions
  });
  t.after(() => {
    lines.close();
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
  });
  return { child, client, receive, sent, waitFor };
}

test('explicit step switching and simultaneous server approval, notifications, and RPCs', { timeout: 3_000 }, async t => {
  let decide;
  const decision = new Promise(resolve => { decide = resolve; });
  const notified = [];
  const calls = [];
  const { client, receive, waitFor, sent, child } = fixture(t, {
    experimentalSteps: true,
    onEvent: (...args) => notified.push(args),
    onRequest: async (...args) => {
      calls.push(args);
      return decision;
    },
    spawnProcess(file, args) {
      assert.equal(file, executable);
      assert.deepEqual(args, ['--enable', 'step_model_switching', 'app-server', '--listen', 'stdio://']);
      return child;
    }
  });
  await client.start();
  const rpc = client.request('turn/settings/update', { model: 'test' });
  const request = await waitFor(message => message.method === 'turn/settings/update');
  // Incoming and outgoing JSON-RPC request IDs belong to separate namespaces.
  receive(
    { id: request.id, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread' } },
    { method: 'item/started', params: { itemId: 'item' } },
    { id: request.id, result: { status: 'applied' } }
  );
  assert.deepEqual(await rpc, { status: 'applied' });
  assert.deepEqual(notified, [['item/started', { itemId: 'item' }]]);
  assert.deepEqual(calls, [['item/commandExecution/requestApproval', { threadId: 'thread' }]]);
  assert.equal(sent.some(message => message.id === request.id && !message.method), false);
  decide({ decision: 'decline' });
  assert.deepEqual(await waitFor(message => message.id === request.id && !message.method), {
    id: request.id, result: { decision: 'decline' }
  });
  await client.close();
});

test('missing, failed and empty server request handlers produce explicit errors', { timeout: 3_000 }, async t => {
  for (const [onRequest, code] of [
    [undefined, -32601],
    [() => { throw new Error('private fixture data'); }, -32000],
    [async () => undefined, -32000],
    [async () => ({ toJSON: () => undefined }), -32000]
  ]) {
    const { client, receive, waitFor } = fixture(t, { onRequest });
    await client.start();
    receive({ id: 'approval', method: 'item/fileChange/requestApproval', params: {} });
    const reply = await waitFor(message => message.id === 'approval');
    assert.equal(reply.error.code, code);
    assert.doesNotMatch(reply.error.message, /private fixture data/);
    assert.equal(Object.hasOwn(reply, 'result'), false);
    await client.close();
  }
});

test('a timed-out RPC and late response leave concurrent requests usable', { timeout: 3_000 }, async t => {
  const { client, receive, waitFor } = fixture(t, { timeoutMs: 40 });
  await client.start();
  const slow = assert.rejects(client.request('thread/resume'), { code: 'timeout', dispatched: true });
  const slowRequest = await waitFor(message => message.method === 'thread/resume');
  await slow;
  receive({ id: slowRequest.id, result: {} });
  assert.equal(client.alive, true);
  const rejected = assert.rejects(client.request('thread/read'), error => {
    assert.equal(error.code, 'rpc');
    assert.equal(error.rpcCode, -32602);
    assert.equal(error.dispatched, true);
    assert.doesNotMatch(error.message, /private fixture data/);
    return true;
  });
  const failedRequest = await waitFor(message => message.method === 'thread/read');
  const healthy = client.request('model/list');
  const healthyRequest = await waitFor(message => message.method === 'model/list');
  receive(
    { id: failedRequest.id, error: { code: -32602, message: 'private fixture data' } },
    { id: healthyRequest.id, result: { data: [] } }
  );
  await rejected;
  assert.deepEqual(await healthy, { data: [] });
  await client.close();
});

test('EOF timeout retains process identity until a late confirmed exit', { timeout: 3_000 }, async t => {
  const exits = [];
  const { client, child, waitFor } = fixture(t, {
    timeoutMs: 40, ignoreEof: true, onExit: value => exits.push(value)
  });
  await client.start();
  const interrupted = assert.rejects(client.request('thread/read'), { code: 'closed', dispatched: true });
  await waitFor(message => message.method === 'thread/read');
  await assert.rejects(client.close(), { code: 'shutdown' });
  await interrupted;
  assert.equal(child.stdin.writableEnded, true);
  assert.equal(client.pid, 42);
  assert.equal(client.alive, true);
  assert.deepEqual(exits, []);
  await assert.rejects(client.request('model/list'), { code: 'closed', dispatched: false });
  child.emit('exit', 0, null);
  await client.close();
  assert.equal(client.alive, false);
  assert.deepEqual(exits, [{ code: 0, signal: null, expected: true, error: undefined }]);
});

test('malformed output and abnormal exit reject pending calls and report confirmed exit', { timeout: 3_000 }, async t => {
  for (const invalidOutput of [true, false]) {
    const exits = [];
    const { client, child, waitFor } = fixture(t, { ignoreEof: true, onExit: value => exits.push(value) });
    const code = invalidOutput ? 'protocol' : 'exit';
    await client.start();
    const first = assert.rejects(client.request('thread/read'), { code, dispatched: true });
    const second = assert.rejects(client.request('model/list'), { code, dispatched: true });
    await waitFor(message => message.method === 'model/list');
    if (invalidOutput) {
      child.stdout.write(Buffer.from([255, 10]));
      assert.equal(client.alive, true);
      assert.deepEqual(exits, []);
    }
    child.emit('exit', 1, null);
    await Promise.all([first, second]);
    await assert.rejects(client.close(), { code });
    assert.equal(client.alive, false);
    assert.equal(exits.length, 1);
    assert.equal(exits[0].error.code, code);
    assert.equal(exits[0].expected, false);
  }
});

test('synchronous and asynchronous spawn failures are reported once without leaking details', async () => {
  for (const spawnProcess of [
    () => { throw new Error('private fixture data'); },
    () => spawn(process.execPath + '.missing-owner-client-test', [], { env: {} })
  ]) {
    const exits = [];
    const client = createOwnerClient({
      executable, spawnProcess, onExit: value => exits.push(value), timeoutMs: 1_000
    });
    await assert.rejects(client.start(), error => {
      assert.equal(error.code, 'spawn');
      assert.doesNotMatch(error.message, /private fixture data|missing-owner-client-test/);
      return true;
    });
    assert.equal(client.alive, false);
    await assert.rejects(client.close(), { code: 'spawn' });
    await assert.rejects(client.start(), { code: 'spawn' });
    assert.equal(exits.length, 1);
  }
});
