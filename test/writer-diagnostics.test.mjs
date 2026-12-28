import test from 'node:test';
import assert from 'node:assert/strict';
import { writerDiagnostics } from '../src/writer-diagnostics.mjs';
import { windowsWriters } from '../src/windows-writer-diagnostics.mjs';

const start = 'Mon Dec 28 09:48:35 2026';
const later = 'Mon Dec 28 09:48:36 2026';
const row = (pid, parent, exe, time = start, uid = 501) => [pid, parent, uid, time, exe].join(' ');
const alma = '/Applications/Alma.app/Contents/MacOS/Alma';
const mac = (held, rows, scope, next = rows) => {
  const samples = [rows, next];
  return writerDiagnostics({ platform: 'darwin', held: new Map(held), scope }, {
    uid: 501,
    run: async (file, args, options) => {
      assert.equal(file, '/bin/ps');
      assert.ok(args.includes('pid=,ppid=,uid=,lstart=,comm='));
      assert.ok(options.timeout && options.maxBuffer);
      return { stdout: samples.shift().join('\n'), stderr: '' };
    }
  });
};

test('groups distinct locks by actual holder, resolves the ancestor and excludes verified writers', async () => {
  const rows = [
    row(10, 1, alma), row(11, 10, '/private/helper'), row(12, 11, '/private/codex'),
    row(20, 1, '/private/server'), row(21, 1, '/private/daemon'), row(30, 1, '/private/other')
  ];
  const held = [['a', [12, 12, 20]], ['b', [12, 21]], ['c', [30, 20]]];
  const scope = { serverPid: 20, serverStart: start, daemonPid: 21, daemonStart: start };
  assert.deepEqual(await mac(held, rows, scope), [
    { kind: 'app', app: 'Alma', pid: 12, locks: 2, ids: ['a', 'b'] },
    { kind: 'unknown', pid: 30, locks: 1, ids: ['c'] }
  ]);
});

test('retains changed, unverified, missing, cross-user and reused processes as unknown', async () => {
  const rows = [
    row(10, 1, alma, later), row(11, 10, '/private/codex'), row(12, 1, '/private/server'),
    row(13, 1, alma, start, 502), row(14, 1, '/private/daemon')
  ];
  const next = [...rows.slice(0, 4), row(14, 1, alma, later)];
  const held = [['a', [11]], ['b', [12]], ['c', [13, 14]], ['d', [15]]];
  assert.deepEqual(await mac(held, rows, { serverPid: 12, serverStart: later }, next), [
    { kind: 'unknown', pid: 11, locks: 1, ids: ['a'] },
    { kind: 'unknown', pid: 12, locks: 1, ids: ['b'] },
    { kind: 'unknown', locks: 2, ids: ['c', 'd'] }
  ]);
});

test('limits probes, hides errors, and preserves lock IDs on failures', async () => {
  const run = async () => { throw new Error('/private/secret'); };
  const held = new Map([['a', [10]]]);
  const expected = [{ kind: 'unknown', locks: 1, ids: ['a'] }];
  assert.deepEqual(await writerDiagnostics({ platform: 'darwin', held }, { run }), expected);
  held.set('a', Array.from({ length: 33 }, (_, index) => index + 1));
  assert.deepEqual(await writerDiagnostics({ platform: 'darwin', held }, {
    run: async () => assert.fail('unexpected probe')
  }), expected);
});

const instance = 'S-1-5-21-1:3:10:123456';
const generation = '10/20/123456789';
const windows = (rows, discover) => writerDiagnostics({
  platform: 'win32', held: new Map([['a', [20]], ['b', [21]], ['c', [22]]]), instance
}, {
  windows: (pids, value, run) => windowsWriters(pids, value, run, {
    discover, platform: 'win32', systemRoot: 'C:\\Windows'
  }),
  run: async (file, args, options) => {
    assert.match(file, /powershell\.exe$/);
    assert.match(args.at(-1), /Get-CimInstance Win32_Process/);
    assert.match(args.at(-1), /GetOwnerSid/);
    assert.match(args.at(-1), /@\(20,21,22\)/);
    assert.doesNotMatch(args.at(-1), /CommandLine|Stop-Process|Start-Process/);
    assert.ok(options.timeout && options.maxBuffer);
    return { stdout: JSON.stringify(rows), stderr: '' };
  }
});

test('Windows confirms the exact Desktop generation and returns only known labels', async () => {
  const rows = [{ pid: 20, instance, generation }, { pid: 21, app: 'Alma' }, { pid: 22, app: 'secret' }];
  const discover = async () => ({ session: 'interactive', generation: generation + '/' + 'A'.repeat(64) });
  assert.deepEqual(await windows(rows, discover), [
    { kind: 'app', app: 'Alma', pid: 21, locks: 1, ids: ['b'] },
    { kind: 'unknown', pid: 22, locks: 1, ids: ['c'] }
  ]);
  for (const changed of [{ instance: instance + '1' }, { generation: generation + '1' }]) {
    const result = await windows([{ ...rows[0], ...changed }], discover);
    assert.deepEqual(result[0], { kind: 'unknown', pid: 20, locks: 1, ids: ['a'] });
  }
});

test('Windows discovery failure preserves the verified holder PID and other missing locks', async () => {
  const result = await windows([{ pid: 20, instance, generation }], async () => { throw new Error('unavailable'); });
  assert.deepEqual(result, [
    { kind: 'unknown', pid: 20, locks: 1, ids: ['a'] },
    { kind: 'unknown', locks: 2, ids: ['b', 'c'] }
  ]);
});
