import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../src/gateway.mjs';

const start = 1_800_000_000_500;
const day = 86400;
const id = index => `00000000-0000-7000-8000-${String(index).padStart(12, '0')}`;
const startSeconds = Math.floor(start / 1000);
const thread = (index, fields) => ({
  id: id(index), name: '外部会话', source: 'vscode', ephemeral: false, cwd: '/private/project',
  updatedAt: startSeconds - 60, path: 'PRIVATE_PATH', preview: 'PRIVATE_PREVIEW', ...fields
});
const answer = (itemId, fields) => ({
  type: 'agentMessage', phase: 'final_answer', id: itemId, text: 'PRIVATE_BODY', ...fields
});
const turn = (turnId, items, fields) => ({
  id: turnId, status: 'completed', completedAt: startSeconds - 90, items, ...fields
});
const page = (data, nextCursor = null) => ({ data, nextCursor });

function fixture(t) {
  const calls = [];
  const state = { now: start, threads: page([]), histories: new Map(), failure: false };
  t.mock.method(Date, 'now', () => state.now);
  const transport = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'thread/list') {
        if (state.failure) throw new Error('list unavailable');
        return state.threads;
      }
      assert.equal(method, 'thread/turns/list');
      const response = state.histories.get(params.threadId);
      if (response instanceof Error) throw response;
      return typeof response === 'function' ? response(params) : response ?? page([]);
    },
    close() {}
  };
  const gateway = createGateway({
    transport,
    guard: () => assert.fail('reply feed must not call the Desktop guard'),
    wake: () => assert.fail('reply feed must not wake the Desktop')
  });
  t.after(() => gateway.close());
  return {
    gateway, calls, state,
    readIds: () => calls.filter(call => call.method === 'thread/turns/list').map(call => call.params.threadId)
  };
}

test('discovers the latest completed visible reply and returns metadata only', async t => {
  const { gateway, calls, state, readIds } = fixture(t);
  state.threads = page([
    thread(1), thread(2, { archived: true }), thread(3, { ephemeral: true }),
    thread(4, { parentThreadId: id(1) }), thread(5, { source: { subAgent: 'review' } }),
    thread(6, { attachedToThreadId: id(1) }), thread(7, { updatedAt: startSeconds - day - 1 }),
    thread(8)
  ], 'older-threads');
  state.histories.set(id(1), page([
    turn('running', [answer('premature')], { status: 'inProgress' }),
    turn('finished', [
      answer('older-message'), answer('reply', { completedAtMs: start - 900, text: 'PRIVATE_VISIBLE' }),
      answer('progress', { phase: 'commentary' }),
      answer('hidden', { moderation: { display: { mode: 'hide' } } }),
      { id: 'command', type: 'commandExecution', status: 'completed', aggregatedOutput: 'PRIVATE_TOOL' }
    ], { completedAt: startSeconds - 1 })
  ]));
  state.histories.set(id(8), page([
    turn('recent-tools', [answer('commentary', { phase: 'commentary' })]),
    turn('failed', [answer('failed-reply')], { status: 'failed' }),
    turn('older-turn', [answer('legacy-answer', { phase: null, completedAtMs: start - 181_000 })])
  ]));
  const result = await gateway.replies();
  assert.equal(result.now, start);
  assert.deepEqual(result.replies.map(({ thread: { id }, turnId, itemId, at }) => [id, turnId, itemId, at]), [
    [id(1), 'finished', 'reply', start - 900],
    [id(8), 'older-turn', 'legacy-answer', (startSeconds - 90) * 1000]
  ]);
  assert.deepEqual(Object.keys(result.replies[0]), ['thread', 'turnId', 'itemId', 'at']);
  assert.equal((await gateway.replies(true)).replies[0].preview, 'PRIVATE_VISIBLE');
  assert.equal((await gateway.replies()).replies[0].preview, undefined);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|\/private/);
  assert.deepEqual(readIds(), [id(1), id(8)]);
  assert.deepEqual(calls[0], {
    method: 'thread/list',
    params: {
      cursor: null, limit: 24, includedThreadIds: undefined, useStateDbOnly: true,
      projectId: undefined, cwd: undefined, sourceKinds: ['vscode', 'cli', 'exec'], currentAccountOnly: true,
      modelProviders: [], archived: false, sortKey: 'updated_at', sortDirection: 'desc'
    }
  });
});

test('recognizes a validated generated image as a reply and rejects unavailable images', async t => {
  const { gateway, state } = fixture(t);
  state.threads = page([thread(1), thread(2), thread(3)]);
  const png = 'iVBORw0KGgo=';
  state.histories.set(id(1), page([turn('image-turn', [
    { id: 'image', type: 'imageGeneration', status: 'completed', failure: null, result: png },
    { id: 'failed-image', type: 'imageGeneration', status: 'completed', failure: {}, result: png },
    { id: 'bad-image', type: 'imageGeneration', status: 'completed', result: 'bm90IGFuIGltYWdl' }
  ])]));
  state.histories.set(id(2), page([turn('not-visible', [
    { id: 'tool-image', type: 'imageView', status: 'completed', result: png },
    { id: 'hidden-image', type: 'imageGeneration', status: 'completed', result: png, moderation: { moderated: true } }
  ])]));
  state.histories.set(id(3), page([turn('no-time', [answer('unknown-time')], { completedAt: null })]));
  const { replies } = await gateway.replies();
  assert.equal(replies.length, 1);
  assert.equal(replies[0].itemId, 'image');
  assert.doesNotMatch(JSON.stringify(replies), /iVBOR|image\/png/);
});

test('coalesces concurrent refreshes and only rereads changed thread metadata', async t => {
  const { gateway, calls, state, readIds } = fixture(t);
  state.threads = { ...page([thread(1), thread(2)]), readStates: { [id(1)]: { revision: 'old' } } };
  state.histories.set(id(1), page([turn('older', [answer('old')])]));
  const results = await Promise.all([gateway.replies(), gateway.replies(), gateway.replies()]);
  assert.deepEqual(results[0], results[2]);
  assert.deepEqual(readIds(), [id(1), id(2)]);
  state.now += 500;
  assert.equal((await gateway.replies()).now, state.now);
  assert.equal(calls.filter(call => call.method === 'thread/list').length, 1);

  state.now += 1500;
  await gateway.replies();
  assert.deepEqual(readIds(), [id(1), id(2)]);
  state.now += 2000;
  state.threads.readStates[id(1)].revision = 'new';
  state.threads.data[1].updatedAt += 1;
  state.histories.set(id(1), page([turn('next', [answer('new')], { completedAt: startSeconds })]));
  assert.equal((await gateway.replies()).replies[0].itemId, 'new');
  assert.deepEqual(readIds(), [id(1), id(2), id(1), id(2)]);
});

test('overlaps same-second updates, retries lagging turns and drops missing threads', async t => {
  const { gateway, state, readIds } = fixture(t);
  state.threads = page([thread(1, { updatedAt: startSeconds }), thread(2)]);
  state.histories.set(id(2), page([turn('other', [answer('other')])]));
  assert.equal((await gateway.replies()).replies.length, 1);
  state.now += 1600;
  assert.equal((await gateway.replies()).replies.length, 1);
  assert.deepEqual(readIds(), [id(1), id(2), id(1)]);

  state.histories.set(id(1), page([turn('late', [answer('late')], { completedAt: startSeconds + 1 })]));
  state.threads.data.pop();
  state.now += 2500;
  const { replies } = await gateway.replies();
  assert.deepEqual(replies.map(reply => reply.itemId), ['late']);
  assert.deepEqual(readIds(), [id(1), id(2), id(1), id(1)]);
});

test('isolates failed thread reads, bounds turn paging and allows a later list retry', async t => {
  const { gateway, calls, state, readIds } = fixture(t);
  state.threads = page([thread(1), thread(2), thread(3)]);
  state.histories.set(id(1), new Error('oversized'));
  state.histories.set(id(2), ({ cursor }) => page([], cursor === null ? '1' : String(Number(cursor) + 1)));
  state.histories.set(id(3), page([turn('healthy', [answer('healthy')])]));
  assert.deepEqual((await gateway.replies()).replies.map(reply => reply.itemId), ['healthy']);
  assert.deepEqual(calls.filter(call => call.params.threadId === id(2)).map(call => call.params.cursor), [null, '1', '2']);
  state.now += 4100;
  state.failure = true;
  await assert.rejects(gateway.replies(), { statusCode: 503 });
  state.failure = false;
  state.histories.set(id(1), page([turn('recovered', [answer('recovered')])]));
  assert.deepEqual((await gateway.replies()).replies.map(reply => reply.itemId), ['recovered', 'healthy']);
  assert.equal(readIds().filter(threadId => threadId === id(3)).length, 1);
});

test('quiet heartbeats never produce alerts or replace the last genuine reply', async t=>{
  const {gateway,state}=fixture(t)
  const quiet=answer('quiet',{text:'<heartbeat><automation_id>a</automation_id><decision>DONT_NOTIFY</decision><message>skip</message></heartbeat>'})
  state.threads=page([thread(1),thread(2),thread(3)])
  state.histories.set(id(1),page([turn('a',[quiet])]))
  state.histories.set(id(2),page([turn('b',[quiet]),turn('c',[answer('real')])]))
  state.histories.set(id(3),page([turn('d',[answer('notice',{text:quiet.text.replace('DONT_NOTIFY','NOTIFY')})])]))
  assert.deepEqual((await gateway.replies()).replies.map(r=>r.itemId).sort(),['notice','real'])
})
