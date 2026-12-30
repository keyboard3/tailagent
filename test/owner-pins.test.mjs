import assert from 'node:assert/strict';
import test from 'node:test';
import { orderedRows, setOwnerPin } from '../src/owner-pins.mjs';

const pinnedSection = '01984de2-8f74-7c91-a3b2-5c5e937cf318';
const id = '0f4d525a-2a50-4f07-a5d4-be30e4597de4';

test('older pins are ordered by section, deduplicated and kept ahead of the recent window', () => {
  const recent = Array.from({ length: 105 }, (_, i) => ({ id: 'recent-' + i, section: null }));
  const last = { id: 'pin-2', section: { id: pinnedSection, position: 2 } };
  const first = { id: 'pin-1', section: { id: pinnedSection, position: 1 } };
  const input = [...recent, last, first, first, recent[0]];
  const result = orderedRows(input);
  assert.deepEqual(result, [first, last, ...recent.slice(0, 100)]);
  assert.equal(result[0], first);
  assert.deepEqual(orderedRows(input, { limit: false }), [first, last, ...recent]);
});

function fixture({ self = false, owners = self ? [42] : [], status = self ? 'idle' : 'notLoaded' } = {}) {
  const calls = [];
  const row = { id, section: null, status: { type: status } };
  const options = {
    client: {
      pid: 42,
      async request(method, params) {
        calls.push([method, params]);
        row.section = params.sectionId === null ? null : { id: params.sectionId, position: 0 };
      },
    },
    id,
    pinned: true,
    authorize: async () => {},
    rowFor: async () => row,
    host: { running: async () => false, owners: async () => owners },
    loaded: new Set(self ? [id] : []),
    active: new Map(),
  };
  return { row, options, calls };
}

test('official moves are read back and setting the current pin again sends no move', async () => {
  const { options, calls } = fixture();
  let reads = 0;
  const rowFor = options.rowFor;
  options.rowFor = async target => {
    assert.equal(target, id);
    reads++;
    return rowFor(target);
  };
  assert.deepEqual(await setOwnerPin(options), { state: 'confirmed', pinned: true });
  assert.equal(reads, 2);
  assert.deepEqual(await setOwnerPin(options), { state: 'confirmed', pinned: true });
  assert.deepEqual(await setOwnerPin({ ...options, pinned: false }), { state: 'confirmed', pinned: false });
  assert.deepEqual(calls, [
    ['thread/section/move', { threadId: id, sectionId: pinnedSection }],
    ['thread/section/move', { threadId: id, sectionId: null }],
  ]);
});

test('a verified idle owner can change the pin while any external writer blocks the move', async () => {
  const own = fixture({ self: true });
  assert.deepEqual(await setOwnerPin(own.options), { state: 'confirmed', pinned: true });
  for (const scenario of [{ owners: [7] }, { owners: [42] }, { self: true, owners: [42, 7] }]) {
    const { options, calls } = fixture(scenario);
    await assert.rejects(setOwnerPin(options), { statusCode: 409 });
    assert.deepEqual(calls, []);
  }
});

test('missing ownership, changed login, running Desktop, an active turn and custom sections block the move', async () => {
  const absent = Object.assign(new Error('Not found'), { statusCode: 404 });
  const changed = Object.assign(new Error('Login changed'), { statusCode: 409 });
  for (const configure of [
    options => { options.rowFor = async () => { throw absent; }; },
    options => {
      let checks = 0;
      options.authorize = async () => { if (++checks === 2) throw changed; };
    },
    options => { options.host.running = async () => true; },
    options => { options.host.owners = () => { throw new Error('Lock state unavailable'); }; },
    options => { options.active.set(id, 'turn'); },
    (_options, row) => { row.section = { id: 'custom' }; },
  ]) {
    const { options, row, calls } = fixture();
    configure(options, row);
    await assert.rejects(setOwnerPin(options));
    assert.deepEqual(calls, []);
  }
});

test('the resulting state must be read back even when the move interrupted the response', async () => {
  const { options, row } = fixture();
  options.client.request = async () => {};
  assert.deepEqual(await setOwnerPin(options), { state: 'unknown', pinned: true, message: '暂未确认置顶结果，请刷新会话列表核对。' });
  options.client.request = async () => {
    row.section = { id: pinnedSection, position: 0 };
    throw new Error('Connection closed');
  };
  assert.deepEqual(await setOwnerPin(options), { state: 'confirmed', pinned: true });
});

test('unpin tolerates a stale section read without repeating the move', async () => {
  const { options, row, calls } = fixture();
  row.section = { id: pinnedSection, position: 0 };
  const before = { ...row };
  let reads = 0;
  options.rowFor = async () => ++reads <= 2 ? before : row;
  assert.deepEqual(await setOwnerPin({ ...options, pinned: false }), { state: 'confirmed', pinned: false });
  assert.equal(calls.length, 1);
  assert.equal(reads, 3);
});

test('owner pin reports definitive errors without exposing RPC details', async () => {
  for (const [error, statusCode] of [[{ rpcCode: -32602 }, 409], [{ rpcCode: -32601 }, 503], [{ dispatched: false }, 503]]) {
    const { options } = fixture();
    options.client.request = async () => { throw Object.assign(new Error('private'), error); };
    await assert.rejects(setOwnerPin(options), e => e.statusCode === statusCode && !e.publicMessage.includes('private'));
  }
});
