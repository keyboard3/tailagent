import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createWindowsStdio } from '../src/windows-stdio.mjs';

const executable = 'C:\\Program Files\\Codex\\codex.exe';
const home = 'C:\\Users\\Test';
const server = `
  const lines = require('node:readline').createInterface({ input: process.stdin });
  const write = value => process.stdout.write(JSON.stringify(value) + '\\r\\n');
  let initialized = 0;
  let first;
  lines.on('line', line => {
    const { method, id, params } = JSON.parse(line);
    if (method === 'initialize') {
      process.stderr.write('PRIVATE'.repeat(50000));
      write({ id, result: { userAgent: 'mock', home: 'test' } });
    } else if (method === 'initialized') {
      initialized++;
    } else {
      if (initialized !== 1) process.exit(1);
      reply({ id, method, params });
    }
  });
`;

function fixture(t, reply, options = {}) {
  let child;
  const transport = createWindowsStdio({
    executable, home, timeoutMs: 2000,
    spawnProcess(file, args, spawnOptions) {
      assert.equal(child, undefined);
      assert.equal(file, executable);
      assert.deepEqual(args, [
        '--disable', 'multi_agent', '--disable', 'apps', '--disable', 'plugins',
        'app-server', '--listen', 'stdio://'
      ]);
      assert.equal(spawnOptions.cwd, home);
      assert.equal(spawnOptions.shell, false);
      assert.equal(spawnOptions.windowsHide, true);
      assert.equal(spawnOptions.stdio, 'pipe');
      for (const key of Object.keys(spawnOptions.env)) {
        assert.doesNotMatch(key, /^PATH$|TOKEN|CODEX_HOME|NODE_|KEY/i);
      }
      child = spawn(process.execPath, ['-e', server + reply], { env: {} });
      return child;
    },
    ...options
  });
  t.after(() => transport.close());
  return { transport, get child() { return child; } };
}

test('one handshake, split UTF-8, coalesced frames and out-of-order responses', async t => {
  const { transport } = fixture(t, `
    function reply(call) {
      if (!first) { first = call; return; }
      const frames = [
        { method: 'notice', params: {} },
        { id: call.id, result: call.params },
        { id: first.id, result: first.params }
      ];
      const bytes = Buffer.from(frames.map(x => JSON.stringify(x) + '\\n').join(''));
      const split = bytes.indexOf('中') + 1;
      process.stdout.write(bytes.subarray(0, split));
      setTimeout(() => process.stdout.write(bytes.subarray(split)), 20);
    }
  `);
  const result = { userAgent: 'mock', home: 'test' };
  const params = { useStateDbOnly: true, limit: 1 };
  const calls = Promise.all([
    transport.initialize(), transport.initialize(),
    transport.request('thread/list', params),
    transport.request('thread/read', { threadId: '中', includeTurns: false })
  ]);
  params.useStateDbOnly = false;
  assert.deepEqual(await calls, [
    result, result, { useStateDbOnly: true, limit: 1 }, { threadId: '中', includeTurns: false }
  ]);
});

test('reject writes and unsafe wire parameters before spawning', async t => {
  const instance = fixture(t, '');
  for (const [method, params] of [
    ['thread/queue/add', {}], ['initialize', {}], ['thread/list', {}],
    ['thread/list', { useStateDbOnly: true, toJSON: () => ({ useStateDbOnly: false }) }],
    ['thread/read', { includeTurns: true }], ['thread/turns/list', { itemsView: 'full' }]
  ]) {
    await assert.rejects(instance.transport.request(method, params), { code: 'forbidden' });
  }
  assert.equal(instance.child, undefined);
});

test('RPC failures expose only a numeric RPC code and keep other calls usable', async t => {
  const { transport } = fixture(t, `
    function reply({ id, method }) {
      if (method === 'thread/loaded/list') write({ id, error: { code: -32602, message: 'PRIVATE' } });
      else write({ id, result: [] });
    }
  `);
  await assert.rejects(transport.request('thread/loaded/list'), error => {
    assert.equal(error.code, 'rpc');
    assert.equal(error.rpcCode, -32602);
    assert.doesNotMatch(error.stack, /PRIVATE/);
    return true;
  });
  assert.deepEqual(await transport.request('thread/turns/list', { itemsView: 'notLoaded' }), []);
});

for (const [name, statement, code] of [
  ['bad JSON', "process.stdout.write('PRIVATE\\n')", 'protocol'],
  ['invalid UTF-8', 'process.stdout.write(Buffer.from([255, 10]))', 'protocol'],
  ['wrong ID', 'write({ id: 99, result: {} })', 'protocol'],
  ['server request', "write({ id, method: 'unexpected' })", 'protocol'],
  ['ambiguous result', 'write({ id, result: {}, error: { code: 1 } })', 'protocol'],
  ['oversize without newline', "process.stdout.write('中'.repeat(100))", 'too_large'],
  ['process exit', 'process.exit(1)', 'exit']
]) {
  test(name + ' rejects concurrent calls and retires the instance', async t => {
    const instance = fixture(t, `
      function reply({ id }) {
        if (!first) { first = id; return; }
        ${statement}
      }
    `, { maxFrameBytes: 256 });
    const { transport } = instance;
    const calls = [transport.request('thread/loaded/list'), transport.request('thread/loaded/list')];
    await Promise.all(calls.map(call => assert.rejects(call, { code })));
    await assert.rejects(transport.initialize(), { code });
    await transport.close();
    assert.ok(instance.child.exitCode != null || instance.child.signalCode != null);
  });
}

test('a stalled request times out and a child ignoring EOF is killed', async t => {
  const instance = fixture(t, 'setInterval(() => {}, 1000); function reply() {}', { timeoutMs: 500 });
  await assert.rejects(instance.transport.request('thread/loaded/list'), { code: 'timeout' });
  await Promise.all([instance.transport.close(), instance.transport.close()]);
  assert.equal(instance.child.killed, true);
  assert.ok(instance.child.exitCode != null || instance.child.signalCode != null);
});

test('close cancels pending calls and waits for process exit', async t => {
  const instance = fixture(t, 'function reply() {}');
  const { transport } = instance;
  await transport.initialize();
  const pending = assert.rejects(transport.request('thread/loaded/list'), { code: 'closed' });
  await Promise.resolve();
  await Promise.all([pending, transport.close()]);
  assert.equal(instance.child.exitCode, 0);
  await assert.rejects(transport.initialize(), { code: 'closed' });
});

test('spawn errors are sanitized and do not cause retries', async t => {
  for (const spawnProcess of [
    () => { throw new Error('PRIVATE'); },
    () => spawn(process.execPath + '/missing-m1-test-executable', [], { env: {} })
  ]) {
    const { transport } = fixture(t, '', { spawnProcess });
    await assert.rejects(transport.initialize(), { code: 'spawn' });
    await assert.rejects(transport.initialize(), { code: 'spawn' });
  }
});

test('an unconfirmed shutdown stays blocked until the late exit event', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 42, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { return false; }
  });
  const transport = createWindowsStdio({ executable, home, spawnProcess: () => child });
  const init = assert.rejects(transport.initialize(), { code: 'closed' });
  await assert.rejects(transport.close(), { code: 'shutdown' });
  await init;
  await assert.rejects(transport.close(), { code: 'shutdown' });
  child.emit('exit', 0);
  await transport.close();
});
