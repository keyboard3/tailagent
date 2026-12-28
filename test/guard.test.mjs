import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuard, wake } from '../src/guard.mjs';

const id = '01234567-89ab-7000-8000-000000000008';
const socket = '/tmp/guard.sock';
const home = '/Users/example';
const lockFile = home + '/.codex/thread-writer-locks/' + id + '.lock';
const desktopExecutable = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
const result = (stdout = '', stderr = '') => ({ stdout, stderr });
const fail = (details) => async () => { throw Object.assign(new Error('fixture failure'), details); };

function guardFixture(overrides) {
  return createGuard(socket, {
    home,
    inspect: async (path) => {
      assert.equal(path, socket);
      return { mode: 'independent', serverPid: 450 };
    },
    stat: async (path) => {
      assert.equal(path, lockFile);
      return { isFile: () => true };
    },
    run: async (file, args) => {
      assert.equal(file, '/usr/sbin/lsof');
      assert.deepEqual(args, ['-nP', '-Fpf', '--', lockFile]);
      return result('p450\nf12\nf17\n');
    },
    ...overrides
  });
}

test('allows a missing lock, an unopened lock and a lock opened only by the verified Desktop server', async () => {
  assert.equal((await guardFixture()(id.toUpperCase())).ok, true);
  assert.equal((await guardFixture({ stat: fail({ code: 'ENOENT' }) })(id)).ok, true);
  const unopened = fail({ code: 1, stdout: '', stderr: '' });
  assert.equal((await guardFixture({ run: unopened })(id)).ok, true);
});

test('rejects external holders even when Desktop also has the file open', async () => {
  for (const stdout of ['p497\nf20\n', 'p450\nf12\np497\nf20\n']) {
    assert.equal((await guardFixture({ run: async () => result(stdout) })(id)).ok, false);
  }
});

test('fails closed when file metadata or tool output is unknown', async () => {
  for (const run of [
    fail({ code: 'ENOENT' }),
    fail({ code: 1, killed: true, stdout: '', stderr: '' }),
    fail({ code: 1, stdout: '', stderr: 'permission denied' }),
    async () => result(),
    async () => result('p450\nf12\n', 'partial process access'),
    async () => result('p450\n'),
    async () => result('p450\nf12\nunknown\n')
  ]) {
    assert.equal((await guardFixture({ run })(id)).ok, false);
  }
  assert.equal((await guardFixture({ stat: fail({ code: 'EACCES' }) })(id)).ok, false);
  assert.equal((await guardFixture({ stat: async () => ({ isFile: () => false }) })(id)).ok, false);
});

test('checks the thread ID and verified independent Desktop before accessing the lock file', async () => {
  const stat = async () => assert.fail('Unexpected filesystem access');
  for (const invalidId of ['../thread', id + '\n', id + '?query', null]) {
    const guard = guardFixture({ stat, inspect: async () => assert.fail('Unexpected inspection') });
    assert.match((await guard(invalidId)).reason, /ID/);
  }

  for (const mode of ['shared', 'not-running', 'unknown']) {
    const guard = guardFixture({ stat, inspect: async () => ({ mode, reason: 'diagnosis' }) });
    assert.deepEqual(await guard(id), { ok: false, reason: 'diagnosis' });
  }
  const guard = guardFixture({ stat, inspect: async () => ({ mode: 'independent' }) });
  assert.match((await guard(id)).reason, /进程 ID/);
});

test('opens only the canonical thread wake URL in the background for a running Desktop', async () => {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, args]);
    return result(file === '/bin/ps' ? '/sbin/launchd\n' + desktopExecutable + '\n' : '');
  };
  await wake(id.toUpperCase(), { platform: 'darwin', run });
  assert.deepEqual(calls, [
    ['/bin/ps', ['-ww', '-axo', 'comm=']],
    ['/usr/bin/open', ['-g', '-a', '/Applications/ChatGPT.app', 'codex://threads/wake/' + id]]
  ]);
});

test('rejects invalid input and uncertain Desktop state without invoking open', async () => {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, args]);
    return result('other-app ' + desktopExecutable + '\n');
  };
  await assert.rejects(wake(id + '\n', { platform: 'darwin', run }), /ID/);
  await assert.rejects(wake(id, { platform: 'linux', run }), /不支持/);
  assert.deepEqual(calls, []);
  await assert.rejects(wake(id, { platform: 'darwin', run }), /正在运行/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/bin/ps');
});

test('reports open failure so the caller can distinguish enqueue success from wake failure', async () => {
  const run = async (file) => {
    if (file === '/bin/ps') return result(desktopExecutable + '\n');
    throw new Error('open failed');
  };
  await assert.rejects(wake(id, { platform: 'darwin', run }), /open failed/);
});

test('shared guard verifies the process holding the writer lock and rejects independent mode', async () => {
  const inspect = async () => ({ mode: 'shared', serverPid: 450 });
  assert.equal((await guardFixture({ sharedOnly: true, inspect })(id)).ok, true);
  assert.equal((await guardFixture({ sharedOnly: true })(id)).ok, false);
  assert.equal((await guardFixture({ sharedOnly: true, inspect, run: async () => result('p951\nf1\n') })(id)).ok, false);
});
