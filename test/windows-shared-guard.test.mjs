import assert from 'node:assert/strict';
import test from 'node:test';
import { createWindowsSharedGuard } from '../src/windows-shared-guard.mjs';

const id = '01234567-89ab-7000-8000-000000000008';
const service = { serverPid: 450, generation: 'first' };
const fail = async () => { throw new Error('fixture failure'); };

test('normalizes UUID and checks the connection around the lock query', async () => {
  for (const holders of [[], [450, 450]]) {
    const calls = [];
    const guard = createWindowsSharedGuard({
      snapshot: async () => {
        calls.push('snapshot');
        return { ...service };
      },
      owners: async threadId => {
        calls.push(threadId);
        return holders;
      }
    });
    assert.equal((await guard(id.toUpperCase())).ok, true);
    assert.deepEqual(calls, ['snapshot', id, 'snapshot']);
  }
});

test('rejects invalid IDs before querying the connection', async () => {
  const guard = createWindowsSharedGuard({ snapshot: fail, owners: fail });
  for (const invalid of [null, [id], id + '\n', id.slice(1), id.replace('a', 'g')]) {
    assert.deepEqual(await guard(invalid), { ok: false, reason: '会话 ID 无效。' });
  }
});

test('rejects foreign writers and invalid owner results', async () => {
  for (const holders of [[451], [450, 451], ['450'], Array(1), null]) {
    const guard = createWindowsSharedGuard({
      snapshot: async () => service,
      owners: async () => holders
    });
    assert.equal((await guard(id)).ok, false);
  }
});

test('rejects invalid initial snapshots and connection changes during the query', async () => {
  for (const initial of [null, { ...service, serverPid: 0 }, { ...service, generation: '' }]) {
    const guard = createWindowsSharedGuard({ snapshot: async () => initial, owners: async () => [] });
    assert.equal((await guard(id)).ok, false);
  }
  for (const final of [null, { ...service, serverPid: 451 }, { ...service, generation: 'second' }]) {
    const snapshots = [service, final];
    const guard = createWindowsSharedGuard({
      snapshot: async () => snapshots.shift(),
      owners: async () => []
    });
    assert.equal((await guard(id)).ok, false);
  }
});

test('fails closed on errors at either snapshot or the owner query', async () => {
  const snapshot = async () => service;
  const snapshots = [service];
  for (const options of [
    { snapshot: fail, owners: async () => [] },
    { snapshot, owners: fail },
    { snapshot: async () => snapshots.length ? snapshots.pop() : fail(), owners: async () => [] }
  ]) {
    assert.equal((await createWindowsSharedGuard(options)(id)).ok, false);
  }
});
