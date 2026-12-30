import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { createGateway } from '../src/gateway.mjs';

const id = '01234567-89ab-7000-8000-000000000001';
const secondId = '01234567-89ab-7000-8000-000000000002';
const thirdId = '01234567-89ab-7000-8000-000000000003';
const pinnedSection = { id: '01984de2-8f74-7c91-a3b2-5c5e937cf318' };
const customSection = { id: '01234567-89ab-7000-8000-000000000005' };
const seed = {
  id, ephemeral: false, source: 'vscode', status: { type: 'notLoaded' },
  section: null, parentThreadId: null,
  name: '隔离会话', cwd: '/private/full/project', updatedAt: 1_798_000_000,
  path: '/private/rollout', preview: 'PRIVATE_PREVIEW'
};
const older = { id: 'older', status: 'completed', items: [] };
const latest = { id: 'latest', status: 'completed', items: [] };
const page = (data, nextCursor = null) => ({ data, nextCursor });
const input = { clientId: 'submit-1', text: '  换行\n保留原文  ' };

async function fixture(t, options = {}) {
  const root = resolve('.tmp');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'g-'));
  const socket = join(dir, 'socket');
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const calls = [];
  const wakes = [];
  const modes = { listings: [seed], thread: seed, turns: [latest], queue: [], ack: 'normal', pinAck: 'normal' };
  const gateway = createGateway({
    socket, windows: options.windows ?? false, timeoutMs: options.timeoutMs ?? 500,
    uploadStore: options.uploadStore, sharedGuard: options.sharedGuard, sharedAvailable: options.sharedAvailable,
    guard: options.guard ?? (async () => ({ ok: true })),
    wake: async thread => {
      wakes.push(thread);
      await options.wake?.(thread);
    }
  });
  t.after(async () => {
    gateway.close();
    for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve => wss.close(resolve));
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  wss.on('connection', ws => ws.on('message', raw => {
    const request = JSON.parse(raw.toString());
    calls.push(request);
    const ok = result => ws.send(JSON.stringify({ id: request.id, result }));
    const reject = code => ws.send(JSON.stringify({ id: request.id, error: { code, message: 'PRIVATE_RPC_ERROR' } }));
    const { method, params } = request;
    switch (method) {
      case 'initialize': return ok({ userAgent: 'Codex/0.177.1' });
      case 'initialized': return;
      case 'model/list': {
        if (modes.onModelList) return modes.onModelList(ws);
        if (modes.modelRejected) return reject(-32601);
        return ok(modes.modelPages?.get(params.cursor) ?? page([]));
      }
      case 'project/list': return ok(modes.projectPages?.get(params.cursor) ?? page([]));
      case 'thread/list': {
        if (modes.listFailure === 'close') return ws.terminate();
        if (modes.listFailure === 'timeout') return;
        if (params.sectionId) return ok(page(modes.pins ?? [], modes.pinCursor ?? null));
        if (modes.discovery) return ok(params.includedThreadIds ? page([{ ...seed, id: secondId }]) :
          modes.discovery.get(params.cursor) ?? page([]));
        if (params.includedThreadIds) {
          return ok(page(modes.listings.filter(value => value.id === params.includedThreadIds[0] && !value.archived)));
        }
        if (params.projectId === null && modes.legacyThreadPages) {
          return ok(modes.legacyThreadPages.get(params.cursor) ?? page([]));
        }
        if (params.projectId && modes.assignedThreadPages) {
          return ok(modes.assignedThreadPages.get(params.cursor) ?? page([]));
        }
        return ok(page(modes.listings, modes.listCursor ?? null));
      }
      case 'thread/section/move': {
        if (modes.pinAck === 'reject') return reject(-32602);
        if (modes.pinAck === 'unsupported') return reject(-32601);
        if (modes.pinAck === 'unknown') return ws.terminate();
        if (modes.pinAck === 'noMove') return ok({});
        modes.listings = modes.listings.map(thread => thread.id === params.threadId
          ? { ...thread, section: params.sectionId === null ? null : { id: params.sectionId } }
          : thread);
        if (modes.pinAck === 'lost') return;
        return ok({});
      }
      case 'thread/read': return modes.readRejected ? reject(-32601) : ok({ thread: modes.thread });
      case 'thread/turns/list': {
        const result = modes.turnPage?.(params) ?? (params.cursor ? page(modes.olderTurns ?? [older])
          : page(modes.turns.slice(0, params.limit), modes.turnCursor ?? null));
        if (modes.onTurnList) return modes.onTurnList(() => ok(result), ws);
        return ok(result);
      }
      case 'thread/items/read': {
        const turn = [...modes.turns, ...(modes.olderTurns ?? [])].find(turn => turn.id === params.turnId);
        const items = turn?.items.filter(item => params.itemIds.includes(item.id)) ?? [];
        return ok({ data: items.map(item => ({ turnId: turn.id, item })) });
      }
      case 'thread/resume':
        if (modes.onResume) return modes.onResume(ws, ok);
        modes.thread.status = { type: 'idle' };
        if (Object.hasOwn(modes, 'afterResume')) modes.thread.canAcceptDirectInput = modes.afterResume;
        return ok({ thread: modes.thread });
      case 'thread/revert':
        modes.turns.shift();
        if (modes.loseRevertAck) return ws.terminate();
        return ok({ thread: modes.thread });
      case 'turn/start':
        if (modes.rejectStart) return reject(-32602);
        return ok({ turn: { id: 'next' } });
      case 'turn/interrupt': return ok({});
      case 'turn/steer': return ok({ turnId: params.expectedTurnId });
      case 'thread/queue/list':
        modes.onQueueList?.();
        return ok(page(modes.queue));
      case 'thread/queue/add': {
        const queuedSubmission = { id: 'submission', clientUserMessageId: params.clientUserMessageId };
        if (modes.ack === 'reject') return reject(-32600);
        if (modes.ack === 'unknown') return ws.terminate();
        if (modes.ack === 'consumed') {
          modes.turns = [{ ...latest, items: [{ id: 'persisted', type: 'userMessage', clientId: params.clientUserMessageId }] }];
          return ws.terminate();
        }
        modes.queue = [queuedSubmission];
        if (modes.ack === 'queued') return ws.terminate();
        if (modes.ack === 'lost') return;
        if (modes.onQueueAdd) return modes.onQueueAdd(() => ok({ queuedSubmission }));
        return ok({ queuedSubmission });
      }
      default: throw new Error(`Unexpected method ${method}`);
    }
  }));
  server.listen(socket);
  await once(server, 'listening');
  return { gateway, calls, dir, modes, wakes };
}

const submissions = calls => calls.filter(call => call.method === 'thread/queue/add');
const moves = calls => calls.filter(call => call.method === 'thread/section/move');

async function editFixture(t) {
  const { gateway, calls, modes } = await fixture(t, {sharedGuard: async () => ({ok:true})});
  modes.thread = { ...seed, status: { type: 'idle' }, canAcceptDirectInput: true };
  modes.listings = [modes.thread];
  const user = { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'old' }] };
  const answer = { id: 'a', type: 'agentMessage', phase: 'final_answer', text: 'answer' };
  modes.turns = [{ ...latest, items: [user, answer] }, older];
  const send = (expectedTurnId = latest.id) => gateway.send(id, {
    sharedAction: 'edit', expectedTurnId, editItemId: user.id, text: 'new', clientId: 'fresh'
  }, async () => {});
  const writes = () => calls.filter(call => ['thread/revert', 'turn/start', 'thread/queue/add'].includes(call.method));
  return { gateway, calls, modes, user, send, writes };
}

test('editing the last text turn verifies the retained turn before starting once in the same thread', async t => {
  const { calls, modes, send, writes } = await editFixture(t);
  assert.equal((await send()).state, 'accepted');
  assert.deepEqual(modes.turns, [older]);
  const [revert, start] = writes();
  assert.deepEqual(writes().map(call => call.method), ['thread/revert', 'turn/start']);
  assert.deepEqual(revert.params, { threadId: id, beforeTurnId: latest.id });
  assert.ok(calls.slice(calls.indexOf(revert) + 1, calls.indexOf(start))
    .some(call => call.method === 'thread/turns/list'));
  assert.deepEqual(calls.filter(call => call.method === 'thread/turns/list')
    .map(({ params }) => [params.limit, params.itemsView]), [[12, 'full'], [2, 'full'], [1, 'notLoaded']]);
  assert.equal(start.params.threadId, id);
  assert.deepEqual(start.params.input.map(item => [item.type, item.text]), [['text', 'new']]);
});

for (const reason of ['stale turn', 'multiple users', 'attachment', 'queued input']) {
  test('editing rejects ' + reason + ' before any write', async t => {
    const { modes, user, send, writes } = await editFixture(t);
    if (reason === 'multiple users') modes.turns[0].items.splice(1, 0, { ...user, id: 'u2' });
    if (reason === 'attachment') user.content.push({ type: 'image', url: 'https://example.invalid/image' });
    if (reason === 'queued input') modes.queue = [{ id: 'pending', clientUserMessageId: 'pending' }];
    await assert.rejects(send(reason === 'stale turn' ? older.id : latest.id), { statusCode: 409 });
    assert.deepEqual(writes(), []);
  });
}

test('editing never starts a turn after losing the revert acknowledgement', async t => {
  const { modes, send, writes } = await editFixture(t);
  modes.loseRevertAck = true;
  assert.equal((await send()).state, 'unknown');
  assert.deepEqual(writes().map(call => call.method), ['thread/revert']);
});

test('editing never retries a rejected start after reverting', async t => {
  const { modes, send, writes } = await editFixture(t);
  modes.rejectStart = true;
  assert.equal((await send()).state, 'rejected');
  assert.deepEqual(writes().map(call => call.method), ['thread/revert', 'turn/start']);
});

test('projects the active discovery page and rejects a repeated cursor', async t => {
  const { gateway, calls, modes } = await fixture(t);
  modes.listings = [seed, { ...seed, id: secondId, source: { subAgent: 'review' } }];
  modes.listCursor = 'next-page';
  const result = await gateway.list();
  assert.match(result.threads[0].projectKey, /^[\w-]{22}$/);
  assert.deepEqual(result, {
    threads: [{
      id, title: '隔离会话', project: 'project', projectKey: result.threads[0].projectKey,
      pinned: false, canPin: true, updatedAt: seed.updatedAt
    }],
    nextCursor: 'next-page'
  });
  assert.deepEqual(calls.map(call => call.method), ['initialize', 'initialized', 'thread/list', 'thread/list']);
  assert.deepEqual(calls.at(-2).params, {
    limit: 24, cursor: null, archived: false, currentAccountOnly: true, sourceKinds: ['vscode', 'cli', 'exec'],
    sortKey: 'updated_at', sortDirection: 'desc', modelProviders: []
  });
  await assert.rejects(gateway.list('next-page'), { statusCode: 502 });
  await assert.rejects(gateway.list('\u0000'), { statusCode: 400 });
});

test('returns full ordered, deduplicated and allowlisted items and preserves latest access on older pages', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const user = { id: 'user', type: 'userMessage', clientId: input.clientId, content: [
    { type: 'text', text: input.text, text_elements: [{ path: 'PRIVATE_PATH' }] },
    { type: 'localImage', path: 'PRIVATE_PATH' }
  ] };
  modes.turnCursor = 'older-page';
  modes.turns = [{ ...latest, items: [
    user, user,
    { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '阶段进度' },
    { id: 'reasoning', type: 'reasoning', summary: ['PRIVATE_REASONING'] },
    { id: 'private-command', type: 'commandExecution', command: 'PRIVATE_COMMAND', aggregatedOutput: 'PRIVATE_OUTPUT' },
    { id: 'private-tool', type: 'mcpToolCall', arguments: { input: 'PRIVATE_ARGUMENT' }, result: 'PRIVATE_RESULT' },
    { id: 'hidden', type: 'agentMessage', text: 'PRIVATE_ANSWER', phase: 'final_answer', moderation: { display: { mode: 'hide' } } },
    { id: 'answer', type: 'agentMessage', text: '最终回复', phase: 'final_answer', memoryCitation: 'PRIVATE_CITATION' }
  ] }, older, older];
  const requests = [gateway.history(id), gateway.history(id)];
  const [result, duplicate] = await Promise.all(requests);
  assert.deepEqual(result, duplicate);
  assert.deepEqual(result, { nextCursor: 'older-page', writable: true, reason: '',
    settings: { model: null, reasoningEffort: null }, turns: [
    older,
    { ...latest, items: [
      { id: 'user', kind: 'user', text: input.text, clientId: input.clientId },
      { id: 'progress', kind: 'progress', text: '阶段进度' },
      { id: 'answer', kind: 'answer', text: '最终回复' }
    ] }
  ] });
  assert.equal(calls.filter(call => call.method === 'thread/turns/list').length, 1);
  const historical = await gateway.history(id, 'older-page');
  assert.equal(historical.writable, true);
  assert.deepEqual(historical.turns, [older]);
  assert.ok(calls.filter(call => call.method === 'thread/turns/list').every(call => call.params.itemsView === 'full'));
});

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+p1WQAAAAASUVORK5CYII=';
const imageKey = image => image.url.split('/').at(-1);

test('reads inline images at the combined upload limit in both history and item responses', async t => {
  const { gateway, modes } = await fixture(t, { timeoutMs: 4_000 });
  const imageBytes = Buffer.alloc(8 * 1024**2);
  Buffer.from(pixel, 'base64').copy(imageBytes);
  const otherImage = Buffer.from(imageBytes);
  otherImage[otherImage.length - 1] = 1;
  const image = bytes => ({ type: 'image', url: `data:image/png;base64,${bytes.toString('base64')}` });
  modes.turns = [{ ...latest, items: [{ id: 'large-images', type: 'userMessage', content: [
    image(imageBytes), image(otherImage), image(imageBytes.subarray(0, 4 * 1024**2))
  ] }] }];
  const { turns } = await gateway.history(id);
  const [entry] = turns[0].items;
  assert.equal(entry.images.length, 3);
  assert.doesNotMatch(JSON.stringify(turns), /base64/);
  const result = await gateway.image(id, imageKey(entry.images[0]));
  assert.equal(result.mime, 'image/png');
  assert.ok(result.bytes.equals(imageBytes));
});

test('halves an oversized history page at the same cursor while a write waits for its acknowledgement', async t => {
  const { gateway, modes, calls } = await fixture(t, { timeoutMs: 4_000 });
  const inFlight = new Promise(resolve => { modes.onQueueAdd = resolve; });
  const sending = gateway.send(id, input);
  const acknowledge = await inFlight;
  const privateResult = 'x'.repeat(13 * 1024**2);
  const turns = [latest, older, { ...older, id: 'earliest' }].map(turn => ({ ...turn, items: [
    { id: 'tool', type: 'mcpToolCall', result: privateResult }
  ] }));
  modes.turnPage = ({ cursor, limit }) => {
    const start = Number(cursor?.slice('offset-'.length) ?? 0);
    const next = start + limit;
    return page(turns.slice(start, next), next < turns.length ? `offset-${next}` : null);
  };
  const first = await gateway.history(id, 'offset-0');
  assert.deepEqual(first.turns.map(turn => turn.id), [latest.id]);
  assert.equal(first.nextCursor, 'offset-1');
  assert.deepEqual(calls.filter(call => call.method === 'thread/turns/list').slice(-4)
    .map(({ params }) => [params.cursor, params.limit]), [
    ['offset-0', 12], ['offset-0', 6], ['offset-0', 3], ['offset-0', 1]
  ]);
  const rest = await gateway.history(id, first.nextCursor);
  assert.deepEqual(rest.turns.map(turn => turn.id), ['earliest', older.id]);
  assert.equal(rest.nextCursor, null);
  acknowledge();
  assert.deepEqual(await sending, { state: 'accepted' });
  assert.equal(submissions(calls).length, 1);
});

test('does not shrink history or dispatch a write after a read connection closes without a payload error', async t => {
  const { gateway, modes, calls } = await fixture(t);
  modes.onTurnList = (_respond, ws) => ws.terminate();
  await assert.rejects(gateway.send(id, input), { statusCode: 503, notDispatched: true });
  assert.deepEqual(calls.filter(call => call.method === 'thread/turns/list').map(call => call.params.limit), [12]);
  assert.equal(submissions(calls).length, 0);
});

test('projects inline and generated images without exposing payloads and rechecks persisted visibility', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const dataUrl = `data:image/png;base64,${pixel}`;
  const user = { id: 'image-user', type: 'userMessage', content: [{ type: 'image', url: dataUrl }] };
  const generated = { id: 'generated', type: 'imageGeneration', status: 'completed', failure: null, result: pixel };
  const unavailableImage = { id: 'invalid-user', type: 'userMessage', content: [
    { type: 'image', url: `data:image/jpeg;base64,${pixel}` },
    { type: 'image', url: `data:image/svg+xml;base64,${pixel}` },
    { type: 'image', url: 'https://example.invalid/image.png' }
  ] };
  modes.turnCursor = 'older-page';
  modes.olderTurns = [{ ...older, items: [user] }];
  modes.turns = [{ ...latest, items: [
    generated, unavailableImage,
    { ...generated, id: 'hidden-image', moderation: { display: { mode: 'hide' } } },
    { ...generated, id: 'failed-image', status: 'failed' },
    { id: 'tool', type: 'mcpToolCall', result: dataUrl }
  ] }];
  const result = await gateway.history(id);
  const [generation, invalid] = result.turns[0].items;
  assert.deepEqual(invalid, { id: unavailableImage.id, kind: 'user', text: '' });
  assert.equal(result.turns[0].items.length, 2);
  assert.equal(generation.kind, 'answer');
  assert.equal(generation.text, '');
  assert.equal(generation.images[0].alt, '生成的图片');
  assert.doesNotMatch(JSON.stringify(result), /base64|iVBORw0KGgo/);
  assert.deepEqual(await gateway.history(id), result);

  const history = await gateway.history(id, 'older-page');
  const [entry] = history.turns[0].items;
  assert.equal(entry.kind, 'user');
  assert.equal(entry.text, '');
  assert.equal(entry.images[0].alt, '用户图片');
  assert.ok(entry.images[0].url.startsWith(`/api/threads/${id}/images/`));
  assert.match(imageKey(entry.images[0]), /^[A-Za-z0-9_-]{32}$/);
  const key = imageKey(entry.images[0]);
  await assert.rejects(gateway.image(secondId, key), { statusCode: 404 });
  await assert.rejects(gateway.image(id, '/private/file.png'), { statusCode: 404 });
  assert.deepEqual(await gateway.image(id, key), { mime: 'image/png', bytes: Buffer.from(pixel, 'base64') });
  assert.deepEqual(calls.slice(-2).map(call => call.method), ['thread/list', 'thread/items/read']);
  assert.deepEqual(calls.at(-1).params, { threadId: id, turnId: older.id, itemIds: [user.id] });

  modes.olderTurns[0].items = [{ ...user, moderation: { display: { mode: 'hide' } } }];
  await assert.rejects(gateway.image(id, key), { statusCode: 404 });
  modes.olderTurns[0].items = [user];
  modes.listings = [{ ...seed, archived: true }];
  await assert.rejects(gateway.image(id, key), { statusCode: 404 });
  assert.equal(calls.at(-1).method, 'thread/list');
});

test('serves only visible Markdown, attachments and saved images from a confirmed project', {
  skip: process.platform !== 'darwin'
}, async t => {
  const { gateway, dir, modes } = await fixture(t);
  const project = join(dir, 'project');
  const cwd = join(project, 'nested');
  await mkdir(cwd, { recursive: true });
  const bytes = Buffer.from(pixel, 'base64');
  await Promise.all(['one.png', 'two words.png', 'hidden.png', 'code.png'].map(path => writeFile(join(cwd, path), bytes)));
  await writeFile(join(cwd, 'fake.png'), '<svg onload="alert(1)"/>');
  const projectId = '01234567-89ab-7000-8000-000000000006';
  modes.thread = { ...seed, cwd, projectId };
  modes.projectPages = new Map([[null, page([{ id: projectId, name: 'test', roots: [{ path: project }] }])]]);
  const text = [
    '![相对](./one.png)',
    `[打开截图](<${join(cwd, 'two words.png')}>)`,
    '![空](./fake.png)',
    '![站外](https://example.invalid/one.png)',
    '`![示例](./code.png)`',
    '```\n![代码](./code.png)\n```',
    '\n    ![缩进代码](./code.png)',
    '[非图片链接](./missing.txt)'
  ].join('\n\n');
  modes.turns = [{ ...latest, items: [
    { id: 'attachment', type: 'userMessage', content: [{ type: 'localImage', path: join(cwd, 'one.png') }] },
    { id: 'markdown', type: 'agentMessage', phase: 'final_answer', text },
    { id: 'hidden', type: 'agentMessage', text: '![秘密](./hidden.png)', moderation: { moderated: true } },
    { id: 'tool', type: 'imageView', path: join(cwd, 'hidden.png') },
    { id: 'generation', type: 'imageGeneration', status: 'completed', savedPath: join(cwd, 'two words.png') }
  ] }];
  const history = await gateway.history(id);
  const items = history.turns[0].items;
  assert.deepEqual(items.map(item => item.id), ['attachment', 'markdown', 'generation']);
  assert.deepEqual(items.map(item => item.images.map(image => image.alt)), [['用户图片'], ['相对', '打开截图'], ['生成的图片']]);
  for (const item of items) {
    for (const image of item.images) {
      assert.deepEqual(await gateway.image(id, imageKey(image)), { mime: 'image/png', bytes });
    }
  }
  modes.turns[0].items[1].text = '![相对](./hidden.png)';
  await assert.rejects(gateway.image(id, imageKey(items[1].images[0])), { statusCode: 404 });
  modes.thread = { ...modes.thread, projectId: null };
  await assert.rejects(gateway.image(id, imageKey(items[0].images[0])), { statusCode: 404 });
  modes.thread = { ...modes.thread, cwd: '/' };
  await assert.rejects(gateway.image(id, imageKey(items[2].images[0])), { statusCode: 404 });
});

test('binds relative image keys to the confirmed thread working directory', {
  skip: process.platform !== 'darwin'
}, async t => {
  const { gateway, calls, dir, modes } = await fixture(t);
  const project = join(dir, 'project');
  const firstCwd = join(project, 'first');
  const secondCwd = join(project, 'second');
  await mkdir(firstCwd, { recursive: true });
  await mkdir(secondCwd);
  const first = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const second = Buffer.from(first);
  second[13] = 0xff;
  await writeFile(join(firstCwd, 'capture.gif'), first);
  await writeFile(join(secondCwd, 'capture.gif'), second);
  const projectId = '01234567-89ab-7000-8000-000000000006';
  modes.thread = { ...seed, cwd: firstCwd, projectId };
  modes.projectPages = new Map([[null, page([{ id: projectId, name: 'test', roots: [{ path: project }] }])]]);
  modes.turns = [{ ...latest, items: [
    { id: 'markdown', type: 'agentMessage', phase: 'final_answer', text: '![截图](./capture.gif)' }
  ] }];
  const firstHistory = await gateway.history(id);
  const firstKey = imageKey(firstHistory.turns[0].items[0].images[0]);
  assert.deepEqual(await gateway.image(id, firstKey), { mime: 'image/gif', bytes: first });

  modes.thread = { ...modes.thread, cwd: secondCwd };
  await assert.rejects(gateway.image(id, firstKey), { statusCode: 404 });
  const secondHistory = await gateway.history(id);
  const secondKey = imageKey(secondHistory.turns[0].items[0].images[0]);
  assert.notEqual(secondKey, firstKey);
  const beforeRead = calls.length;
  assert.deepEqual(await gateway.image(id, secondKey), { mime: 'image/gif', bytes: second });
  const metadata = calls.slice(beforeRead).map(call => call.method)
    .filter(method => method === 'thread/read' || method === 'project/list');
  assert.deepEqual(metadata, ['thread/read', 'project/list']);
});

test('reads current thread settings for read-only history and degrades safely without metadata', async t => {
  const guardCalls = [];
  const { gateway, calls, modes } = await fixture(t, {
    guard: async thread => {
      guardCalls.push(thread);
      const reads = calls.filter(call => call.method === 'thread/read');
      assert.equal(reads.length, 1);
      return { ok: false, reason: '其他进程持有会话。' };
    }
  });
  modes.thread = {
    ...seed, model: 'model-slug', reasoningEffort: 'xhigh', modelProvider: 'PRIVATE_PROVIDER',
    status: { type: 'idle' }
  };
  modes.turns = [{ ...latest, status: 'inProgress' }];
  const history = await gateway.history(id);
  assert.deepEqual(history.settings, { model: 'model-slug', reasoningEffort: 'xhigh' });
  assert.equal(history.writable, false);
  assert.deepEqual(guardCalls, []);
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE_PROVIDER|private\/rollout/);
  modes.turns = [latest];
  modes.readRejected = true;
  const fallback = await gateway.history(id);
  assert.equal(fallback.reason, '其他进程持有会话。');
  assert.deepEqual(fallback.settings, { model: null, reasoningEffort: null });
  assert.deepEqual(fallback.turns, [latest]);
  assert.deepEqual(guardCalls, [id]);
  assert.deepEqual(calls.filter(call => call.method === 'thread/read').map(call => call.params), [
    { threadId: id, includeTurns: false }, { threadId: id, includeTurns: false }
  ]);
  assert.deepEqual(calls.map(call => call.method), [
    'initialize', 'initialized', 'thread/list', 'initialize', 'initialized', 'thread/turns/list', 'thread/read',
    'thread/list', 'thread/turns/list', 'thread/queue/list', 'thread/read'
  ]);
});

test('lists visible model slugs and supported efforts across pages with an allowlisted projection', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const model = {
    id: 'PRIVATE_CATALOG_ID', model: 'slug', displayName: 'Model', hidden: false,
    defaultReasoningEffort: 'PRIVATE_DEFAULT', description: 'PRIVATE_DESCRIPTION',
    supportedReasoningEfforts: [
      { reasoningEffort: 'high', description: 'PRIVATE_EFFORT_DESCRIPTION' },
      { reasoningEffort: 'future-effort' }, { reasoningEffort: 'high' }
    ]
  };
  modes.modelPages = new Map([
    [null, page([
      model, { ...model, model: 'PRIVATE_HIDDEN', hidden: true },
      { ...model, model: 'PRIVATE_UNKNOWN_VISIBILITY', hidden: undefined }
    ], 'two')],
    ['two', { data: [model, { ...model, model: 'another', displayName: 'Another', supportedReasoningEfforts: [] }] }]
  ]);
  const [first, second] = await Promise.all([gateway.models(), gateway.models()]);
  assert.deepEqual(first, {
    models: [{ id: 'slug', displayName: 'Model', efforts: ['high', 'future-effort'] },
      { id: 'another', displayName: 'Another', efforts: [] }]
  });
  assert.deepEqual(second, first);
  assert.deepEqual(calls.filter(call => call.method === 'model/list').map(call => call.params), [
    { cursor: null, limit: 100, includeHidden: false }, { cursor: 'two', limit: 100, includeHidden: false }
  ]);
});

test('rejects model cursor cycles and bounds the catalog scan', async t => {
  const { gateway, calls, modes } = await fixture(t);
  modes.modelPages = new Map([
    [null, page([], 'a')], ['a', page([], 'b')], ['b', page([], 'c')], ['c', page([], 'd')],
    ['d', page([], 'e')], ['e', page([])]
  ]);
  await assert.rejects(gateway.models(), { statusCode: 502 });
  assert.equal(calls.filter(call => call.method === 'model/list').length, 5);
  modes.modelPages.set('b', page([], 'a'));
  await assert.rejects(gateway.models(), { statusCode: 502 });
  assert.equal(calls.filter(call => call.method === 'model/list').length, 8);
  modes.modelRejected = true;
  await assert.rejects(gateway.models(), { statusCode: 503, message: '暂时无法核对官方服务状态。' });
  assert.equal((await gateway.history(id)).writable, true);
});

test('a disconnected model catalog cannot cancel an in-flight history read', async t => {
  const { gateway, modes } = await fixture(t);
  const modelConnection = new Promise(resolve => { modes.onModelList = resolve; });
  const turnResponse = new Promise(resolve => { modes.onTurnList = resolve; });
  const models = assert.rejects(gateway.models(), { statusCode: 503 });
  const modelSocket = await modelConnection;
  const history = gateway.history(id);
  const finishTurns = await turnResponse;
  modelSocket.terminate();
  await models;
  finishTurns();
  assert.equal((await history).writable, true);
});

test('turns complete Desktop question-reply envelopes into ordinary user replies', async t => {
  const { gateway, modes } = await fixture(t);
  const first = { question: '使用哪个环境？', answer: '预发布' };
  const second = { question: '保留标记吗？', answer: '第一行\n## My request for Codex:\n保留原文' };
  const packet = payload => `<send_user_message_question_reply>\n${JSON.stringify(payload)}\n</send_user_message_question_reply>`;
  const single = ` \n${packet({ ...first, questionItemId: 'PRIVATE_ITEM', extra: { question: 'Ignore' } })}\n `;
  const batched = packet([
    { ...first, questionItemId: 'PRIVATE_ITEM' },
    { ...second, questionItemId: 'PRIVATE_ITEM_2' }
  ]);
  const ide = '# Context from my IDE setup:\n\n## Open tabs:\n- /private/work.md\n\n## My request for Codex:\n';
  modes.turns = [{ ...latest, items: [
    { id: 'single', type: 'userMessage', clientId: 'single-client', content: [{ type: 'text', text: single }] },
    { id: 'batch', type: 'userMessage', clientId: 'batch-client', content: [
      { type: 'skill', name: 'ignored', path: '/private/skill' },
      { type: 'text', text: ide + batched },
      { type: 'mention', name: 'ignored', path: '/private/mention' }
    ] }
  ] }];
  const history = await gateway.history(id);
  assert.deepEqual(history.turns[0].items, [
    { id: 'single', kind: 'user', clientId: 'single-client', replies: [first], text: '使用哪个环境？\n\n预发布' },
    { id: 'batch', kind: 'user', clientId: 'batch-client', replies: [first, second],
      text: '使用哪个环境？\n\n预发布\n\n保留标记吗？\n\n第一行\n## My request for Codex:\n保留原文' }
  ]);
});

test('preserves quoted, fenced, mixed, and malformed question-reply text verbatim', async t => {
  const { gateway, modes } = await fixture(t);
  const packet = json => `<send_user_message_question_reply>${json}</send_user_message_question_reply>`;
  const reply = '{"questionItemId":"id","question":"Question?","answer":"Answer"}';
  const valid = packet(reply);
  const text = value => ({ type: 'text', text: value });
  const preserved = [
    [text(`> ${valid}`)],
    [text(`\`\`\`xml\n${valid}\n\`\`\``)],
    [text(` ${valid}\n尾注 `)],
    [text('注释：' + valid)],
    [text('# Context from my IDE setup:\n## Other heading:\n' + valid)],
    [text('# Another IDE heading:\n## My request for Codex:\n' + valid)],
    [text(valid), text('额外消息')],
    [text(valid), text('')],
    [text(valid), { type: 'localImage', path: '/private/image' }],
    [text(packet('[]'))],
    [text(packet(`[${reply},null]`))],
    [text(packet('{"question":"Question?","answer":"Answer"}'))],
    [text(packet('{"questionItemId":"id","question":"Question?","answer":42}'))],
    [text(packet('{"questionItemId":"id","question":"Question?","answer":"\\uD800"}'))],
    [text(packet(reply.slice(0, -1) + ',"qu\\u0065stion":"Duplicate"}'))],
    [text(packet(reply.slice(0, -1)))]
  ];
  modes.turns = [{ ...latest, items: preserved.map((content, index) => ({
    id: `ordinary-${index}`, type: 'userMessage', content
  })) }];
  const history = await gateway.history(id);
  assert.deepEqual(history.turns[0].items, preserved.map((content, index) => ({
    id: `ordinary-${index}`, kind: 'user', text: content.filter(part => part.type === 'text').map(part => part.text).join('\n')
  })));
});

test('projects Desktop question cards and keys matching replies across history pages', async t => {
  const { gateway, modes } = await fixture(t);
  const questionMessageId = 'call_desktop_history_questions';
  const selection = { title: '选择一个环境', options: ['预发布', '生产'] };
  const repeated = { title: '选择一个环境', options: null };
  const free = { title: '补充说明' };
  const reply = (title, answer, index) => ({
    question: title, answer, questionItemId: JSON.stringify(['request_user_input_async', questionMessageId, index])
  });
  const replies = [reply(free.title, '先做预发布验证。', 2), reply(selection.title, '预发布', 0), reply(free.title, '旧回复。', -1)];
  modes.turnCursor = 'older-page';
  modes.turns = [{ ...latest, items: [{
    type: 'userMessage', id: 'user-answer', clientId: 'reply-client', content: [{
      type: 'text', text: `<send_user_message_question_reply>${JSON.stringify(replies)}</send_user_message_question_reply>`
    }]
  }] }];
  modes.olderTurns = [{ ...older, items: [{
    type: 'agentMessage', id: questionMessageId, phase: 'final_answer', delivery: 'async',
    questions: [selection, repeated, free], text: '选择一个环境\n- 预发布\n- 生产\n\n选择一个环境\n\n补充说明'
  }] }];

  const firstPage = await gateway.history(id);
  const [user] = firstPage.turns[0].items;
  const olderPage = await gateway.history(id, firstPage.nextCursor);
  const [prompt] = olderPage.turns[0].items;
  const keys = prompt.questions.map(question => question.key);
  assert.equal(new Set(keys).size, 3);
  assert.ok(keys.every(key => /^[\w-]{22}$/.test(key)));
  assert.deepEqual(prompt, { id: questionMessageId, kind: 'answer', text: '', questions: [
    { key: keys[0], title: selection.title, options: selection.options },
    { key: keys[1], title: repeated.title, options: [] },
    { key: keys[2], title: free.title, options: [] }
  ] });
  assert.deepEqual(user, {
    id: 'user-answer', kind: 'user', clientId: 'reply-client', text: '补充说明\n\n先做预发布验证。\n\n选择一个环境\n\n预发布\n\n补充说明\n\n旧回复。',
    replies: [
      { question: free.title, answer: '先做预发布验证。', key: keys[2] },
      { question: selection.title, answer: '预发布', key: keys[0] },
      { question: free.title, answer: '旧回复。' }
    ]
  });
});

test('projects completed standalone turn questions and matches Desktop history replies by index', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const messageId = 'message-turn-questions';
  const firstQuestion = '选择一个环境';
  const secondQuestion = '补充说明';
  const directive = [
    `:::question_for_user{}\n\n${firstQuestion}\n\n1. 预发布\n2. 生产\n\n:::`,
    `:::question_for_user{}\n\n${secondQuestion}\n\n:::`
  ].join('\n\n');
  const question = { type: 'agentMessage', id: messageId, phase: 'final_answer', text: directive };
  const mixed = { ...question, id: 'mixed-question', text: `${directive}\n\n更多背景。` };
  const pending = { ...question, id: 'pending-question' };
  const reply = {
    questionItemId: JSON.stringify(['request_user_input_async', messageId, 1]),
    question: secondQuestion,
    answer: '先做预发布验证。'
  };
  modes.turns = [
    { ...latest, status: 'inProgress', items: [{
      type: 'userMessage', id: 'desktop-reply', content: [{
        type: 'text', text: `<send_user_message_question_reply>${JSON.stringify(reply)}</send_user_message_question_reply>`
      }]
    }, pending] },
    { id: 'mixed', status: 'completed', items: [mixed] },
    { ...older, items: [question] }
  ];

  const { turns } = await gateway.history(id);
  const [prompt] = turns[0].items;
  const [first, second] = prompt.questions;
  assert.notEqual(first.key, second.key);
  assert.deepEqual(prompt, { id: messageId, kind: 'answer', text: '', questions: [
    { key: first.key, title: firstQuestion, options: ['预发布', '生产'] },
    { key: second.key, title: secondQuestion, options: [] }
  ] });
  assert.deepEqual(turns[1].items, [{ id: mixed.id, kind: 'answer', text: mixed.text }]);
  assert.deepEqual(turns[2].items, [{
    id: 'desktop-reply', kind: 'user', text: `${secondQuestion}\n\n${reply.answer}`,
    replies: [{ key: second.key, question: secondQuestion, answer: reply.answer }]
  }, { id: pending.id, kind: 'answer', text: pending.text }]);
  assert.equal(submissions(calls).length, 0);
});

test('keeps async question prefaces and hides moderated or invalid question metadata', async t => {
  const { gateway, modes } = await fixture(t);
  const question = { title: '继续吗？', options: ['继续'] };
  const base = { type: 'agentMessage', phase: 'commentary', text: '请先确认。\n\n继续吗？\n- 继续' };
  const valid = { ...base, delivery: 'async', questions: [question] };
  const hidden = { ...valid, id: 'call_hidden', moderation: { display: { mode: 'hide' } } };
  const legacy = { ...base, id: 'call_plain', questions: [question] };
  const malformed = [
    [], [null], [{ title: 42 }], [{ title: ' ' }], [{ ...question, options: '继续' }],
    [question, { ...question, options: ['继续', 42] }], [{ ...question, toolArguments: 'PRIVATE' }]
  ].map((questions, index) => ({ ...valid, id: `call_malformed_${index}`, questions }));
  modes.turns = [{ ...latest, items: [{ ...valid, id: 'call_visible' }, hidden, legacy, ...malformed] }];
  const { turns } = await gateway.history(id);
  const key = turns[0].items[0].questions[0].key;
  assert.deepEqual(turns[0].items, [
    { id: 'call_visible', kind: 'progress', text: base.text, questions: [{ ...question, key }] },
    ...[legacy, ...malformed].map(({ id }) => ({ id, kind: 'progress', text: base.text }))
  ]);
});

test('keeps tool-only turns and uses their official status to decide whether to allow writing', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const items = [
    { id: 'private-command', type: 'commandExecution', command: 'PRIVATE_COMMAND' },
    { id: 'private-tool', type: 'dynamicToolCall', arguments: { secret: 'PRIVATE_ARGUMENT' } }
  ];
  modes.turns = [{ ...latest, status: 'inProgress', items }, older];
  assert.deepEqual(await gateway.history(id), {
    nextCursor: null, writable: false, reason: '须确认最近一轮已完成后才能发送。',
    settings: { model: null, reasoningEffort: null },
    turns: [older, { ...latest, status: 'inProgress' }]
  });
  await assert.rejects(gateway.send(id, input), { statusCode: 409 });
  assert.equal(submissions(calls).length, 0);

  modes.turns = [{ ...latest, items }, older];
  assert.deepEqual(await gateway.history(id), {
    nextCursor: null, writable: true, reason: '', turns: [older, latest],
    settings: { model: null, reasoningEffort: null }
  });
  assert.deepEqual(await gateway.send(id, input), { state: 'accepted' });
  assert.equal(submissions(calls).length, 1);
});

test('rejects archived, disallowed, external, loaded, busy and queued writes before dispatch', async t => {
  let allowed = true;
  const { gateway, calls, modes, wakes } = await fixture(t, {
    guard: async () => ({ ok: allowed, reason: '其他进程持有会话。' })
  });
  for (const restricted of [{ ...seed, archived: true }, { ...seed, source: 'appServer' }]) {
    modes.listings = [restricted];
    await assert.rejects(gateway.send(id, input), { statusCode: 404 });
    await assert.rejects(gateway.history(id), { statusCode: 404 });
  }
  assert.equal(calls.some(call => call.method === 'thread/turns/list'), false);
  modes.listings = [seed];
  allowed = false;
  await assert.rejects(gateway.send(id, input), { statusCode: 409, message: '其他进程持有会话。' });
  assert.equal((await gateway.history(id)).writable, false);
  allowed = true;
  modes.thread = { ...seed, status: { type: 'idle' } };
  await assert.rejects(gateway.send(id, input), { statusCode: 409 });
  modes.thread = seed;
  modes.turns = [{ ...latest, status: 'interrupted' }];
  await assert.rejects(gateway.send(id, input), { statusCode: 409 });
  modes.turns = [latest];
  modes.queue = [{ clientUserMessageId: 'other' }];
  await assert.rejects(gateway.send(id, input), { statusCode: 409 });
  assert.equal(submissions(calls).length, 0);
  assert.deepEqual(wakes, []);
});

test('sends text exactly once per active thread and reports a failed wake after acceptance', async t => {
  const { gateway, calls, wakes } = await fixture(t, { wake: async () => { throw new Error('PRIVATE_WAKE'); } });
  const sending = gateway.send(id, input);
  await assert.rejects(gateway.send(id, { ...input, clientId: 'second' }), { statusCode: 409 });
  const result = await sending;
  assert.equal(result.state, 'accepted');
  assert.ok(result.message.includes('暂未唤醒'));
  assert.deepEqual(submissions(calls).map(call => call.params), [{
    threadId: id, clientUserMessageId: input.clientId, input: [{ type: 'text', text: input.text, text_elements: [] }]
  }]);
  assert.deepEqual(wakes, [id]);
  assert.deepEqual(await gateway.send(id, input), { state: 'accepted' });
  assert.equal(submissions(calls).length, 1);
});

test('queues image and document attachments together and never saves a duplicate', async t => {
  const attachments = [
    { name: '图.png', path: '/private/uploads/image.png', image: true },
    { name: '研究.txt', path: '/private/uploads/document.txt', image: false }
  ];
  const files = attachments.map(({ name }) => new File(['bytes'], name));
  const saves = [];
  let discarded = 0;
  const { gateway, calls } = await fixture(t, { uploadStore: {
    async save(...args) {
      saves.push(args);
      return { attachments, discard: async () => { discarded++; } };
    }
  } });
  const message = { ...input, files };
  assert.deepEqual(await gateway.send(id, message), { state: 'accepted' });
  assert.deepEqual(await gateway.send(id, message), { state: 'accepted' });
  assert.deepEqual(saves, [[id, input.clientId, files]]);
  assert.equal(discarded, 0);
  const [submission] = submissions(calls);
  assert.equal(submissions(calls).length, 1);
  const [text, image] = submission.params.input;
  assert.equal(text.type, 'text');
  assert.ok(text.text.startsWith(input.text));
  assert.ok(text.text.includes(attachments[1].path));
  assert.deepEqual(image, { type: 'localImage', path: attachments[0].path });
});

test('skips storage when blocked and discards uploads if the session changes during storage', async t => {
  let saves = 0, discarded = 0, markBusy;
  const { gateway, calls, modes } = await fixture(t, { uploadStore: {
    async save() {
      saves++;
      markBusy();
      return { attachments: [{ name: 'note.txt', path: '/private/uploads/note.txt', image: false }],
        discard: async () => { discarded++; } };
    }
  } });
  markBusy = () => { modes.turns = [{ ...latest, status: 'inProgress' }]; };
  const message = { ...input, text: '', files: [new File(['bytes'], 'note.txt')] };
  markBusy();
  await assert.rejects(gateway.send(id, message), { statusCode: 409 });
  assert.equal(saves, 0);
  modes.turns = [latest];
  await assert.rejects(gateway.send(id, message), { statusCode: 409 });
  assert.equal(saves, 1);
  assert.equal(discarded, 1);
  assert.equal(submissions(calls).length, 0);
});

test('retains images after unknown dispatch and discards uploads on confirmed rejection', async t => {
  let discarded = 0;
  const path = '/private/uploads/file.png';
  const { gateway, calls, modes } = await fixture(t, { uploadStore: {
    async save() {
      return { attachments: [{ name: 'file.png', path, image: true }], discard: async () => { discarded++; } };
    }
  } });
  const message = { ...input, text: '', files: [new File(['bytes'], 'file.png')] };
  modes.ack = 'unknown';
  assert.equal((await gateway.send(id, message)).state, 'unknown');
  assert.equal(discarded, 0);
  assert.deepEqual(submissions(calls).map(call => call.params.input), [[{ type: 'localImage', path }]]);
  modes.ack = 'reject';
  await assert.rejects(gateway.send(id, { ...message, clientId: 'rejected' }), { statusCode: 409 });
  assert.equal(discarded, 1);
});

for (const [mode, state, wakeCount] of [
  ['queued', 'accepted', 1], ['consumed', 'accepted', 0],
  ['unknown', 'unknown', 0], ['lost', 'accepted', 1]
]) {
  test(`reconciles ${mode} acknowledgement exactly once by reading a fresh connection`, async t => {
    const { gateway, calls, modes, wakes } = await fixture(t, { timeoutMs: 100 });
    modes.ack = mode;
    assert.equal((await gateway.send(id, input)).state, state);
    assert.equal(submissions(calls).length, 1);
    assert.equal(calls.filter(call => call.method === 'initialize').length, 3);
    assert.equal(wakes.length, wakeCount);
  });
}

test('sanitizes rejection, timeout and disconnect and reconnects only for a new read', async t => {
  const { gateway, calls, modes, wakes } = await fixture(t, { timeoutMs: 100 });
  modes.ack = 'reject';
  await assert.rejects(gateway.send(id, input), { statusCode: 409, message: '官方服务拒绝入队，请检查会话后再试。' });
  assert.equal(submissions(calls).length, 1);
  assert.deepEqual(wakes, []);
  for (const failure of ['timeout', 'close']) {
    const count = calls.filter(call => call.method === 'thread/list').length;
    modes.listFailure = failure;
    await assert.rejects(gateway.list(), { statusCode: 503, message: '暂时无法核对官方服务状态。' });
    assert.equal(calls.filter(call => call.method === 'thread/list').length, count + 1);
    modes.listFailure = '';
    assert.equal((await gateway.list()).threads.length, 1);
  }
  gateway.close();
  await assert.rejects(gateway.list(), { statusCode: 503 });
});

test('rejects a regular file in place of a Unix socket', async t => {
  const root = resolve('.tmp');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'g-'));
  const path = join(dir, 'file');
  const gateway = createGateway({ socket: path });
  t.after(async () => {
    gateway.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(path, 'private');
  await assert.rejects(gateway.list(), { statusCode: 503, message: '暂时无法核对官方服务状态。' });
});

test('first page merges official pinned order, validates section and keeps recent cursor', async t => {
  const { gateway, modes, calls } = await fixture(t);
  modes.pins = [
    { ...seed, id: secondId, updatedAt: 1, section: pinnedSection },
    { ...seed, section: pinnedSection },
    seed
  ];
  modes.listCursor = 'later';
  modes.pinCursor = 'more-pins';
  const firstPage = await gateway.list();
  assert.deepEqual(firstPage.threads.map(thread => [thread.id, thread.pinned]), [[secondId, true], [id, true]]);
  assert.equal(firstPage.nextCursor, 'later');
  assert.equal(firstPage.pinNotice, '当前仅展示前 100 条置顶。');
  assert.equal(calls.at(-1).params.sortKey, 'section_position');
  assert.equal(calls.at(-1).params.currentAccountOnly, true);
  modes.pins = [];
  assert.equal((await gateway.list()).threads[0].pinned, false);
  modes.listings = [{ ...seed, section: pinnedSection }];
  modes.listCursor = 'yet-later';
  assert.equal((await gateway.list('later')).threads[0].pinned, true);
  assert.equal(calls.at(-1).params.sortKey, 'updated_at');
});

test('uses project IDs and full cwd to distinguish same-name projects and disables uncertain pin actions', async t => {
  const { gateway, modes } = await fixture(t);
  modes.listings = [
    seed,
    { ...seed, id: secondId, cwd: '/other/project', section: customSection },
    { ...seed, id: thirdId, section: undefined, status: undefined }
  ];
  const { threads } = await gateway.list();
  assert.equal(threads[0].project, threads[1].project);
  assert.notEqual(threads[0].projectKey, threads[1].projectKey);
  assert.equal(threads[0].projectKey, threads[2].projectKey);
  assert.deepEqual(threads.map(thread => [thread.pinned, thread.canPin]), [[false, true], [false, false], [false, false]]);
  modes.listings = modes.listings.slice(0, 2).map(thread => ({ ...thread, projectId: 'project-a' }));
  const assigned = (await gateway.list()).threads;
  assert.equal(assigned[0].projectKey, assigned[1].projectKey);
  assert.notEqual(assigned[0].projectKey, threads[0].projectKey);
});

test('lists projects in official order and expands them using verified keys and project-scoped cursors', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const firstProject = { id: secondId, name: '项目甲', roots: [{ path: '/private/project' }], metadata: { key: 'private' } };
  const secondProject = { id: thirdId, name: '项目乙' };
  modes.projectPages = new Map([
    [null, page([firstProject], 'more-projects')],
    ['more-projects', page([secondProject, firstProject])]
  ]);
  const { projects } = await gateway.projects();
  assert.deepEqual(projects, [
    { key: projects[0].key, name: '项目甲' },
    { key: projects[1].key, name: '项目乙' }
  ]);
  assert.match(projects[0].key, /^[\w-]{22}$/);
  assert.notEqual(projects[0].key, projects[1].key);
  assert.deepEqual(calls.slice(2).map(call => [call.method, call.params]), [
    ['project/list', { cursor: null, limit: 100, sortKey: 'position' }],
    ['project/list', { cursor: 'more-projects', limit: 100, sortKey: 'position' }]
  ]);

  modes.listings = [
    { ...seed, projectId: firstProject.id, section: pinnedSection },
    { ...seed, id: secondId, projectId: secondProject.id }
  ];
  modes.assignedThreadPages = new Map([
    [null, page([], 'older')],
    ['older', page(modes.listings, 'more-threads')]
  ]);
  const firstPage = await gateway.projectThreads(projects[0].key);
  const result = await gateway.projectThreads(projects[0].key, firstPage.nextCursor);
  assert.deepEqual(result.threads.map(thread => [thread.id, thread.projectKey, thread.pinned, thread.canPin]), [
    [id, projects[0].key, true, true]
  ]);
  assert.equal(result.nextCursor, `${projects[0].key}:p:more-threads`);
  assert.deepEqual(calls.at(-1).params, {
    projectId: firstProject.id, cursor: 'older', limit: 24, archived: false, currentAccountOnly: true,
    sourceKinds: ['vscode', 'cli', 'exec'], modelProviders: [], sortKey: 'updated_at', sortDirection: 'desc'
  });
  const threadReads = calls.filter(call => call.method === 'thread/list').length;
  await assert.rejects(gateway.projectThreads(firstProject.id), { statusCode: 400 });
  await assert.rejects(gateway.projectThreads(projects[1].key, result.nextCursor), { statusCode: 400 });
  await assert.rejects(gateway.projectThreads('x'.repeat(22)), { statusCode: 404 });
  assert.equal(calls.filter(call => call.method === 'thread/list').length, threadReads);
});

test('appends unassigned exact-root members only after explicit project pagination', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const root = '/private/full/project';
  const extraRoot = '/private/extra/project';
  const sharedRoot = '/private/shared';
  modes.projectPages = new Map([[null, page([
    { id: secondId, name: '官方项目名', roots: [{ path: root }, { path: extraRoot }, { path: sharedRoot }] },
    { id: thirdId, name: '其他官方项目', roots: [{ path: sharedRoot }] }
  ])]]);
  modes.assignedThreadPages = new Map([
    [null, page([{ ...seed, projectId: secondId }], 'more-assigned')],
    ['more-assigned', page([{ ...seed, id: secondId, projectId: secondId }])]
  ]);
  const legacy = { ...seed, id: thirdId, projectId: null };
  const unexpected = { ...legacy, name: '错误关联' };
  modes.legacyThreadPages = new Map([
    [null, page([
      legacy, { ...unexpected, cwd: sharedRoot }, { ...unexpected, cwd: '/another/project' },
      { ...unexpected, cwd: `${root}/child` }, { ...unexpected, projectId: thirdId }, { ...unexpected, projectId: undefined }
    ], 'more-unassigned')],
    ['more-unassigned', page([{ ...legacy, id, cwd: extraRoot }])]
  ]);
  const [project] = (await gateway.projects()).projects;
  const first = await gateway.projectThreads(project.key);
  const second = await gateway.projectThreads(project.key, first.nextCursor);
  assert.deepEqual(first.threads.map(thread => thread.id), [id]);
  assert.deepEqual(second.threads.map(thread => thread.id), [secondId]);
  assert.equal(calls.filter(call => call.method === 'thread/list').length, 2);

  const third = await gateway.projectThreads(project.key, second.nextCursor);
  const fourth = await gateway.projectThreads(project.key, third.nextCursor);
  assert.deepEqual(third.threads.map(thread => [thread.id, thread.project, thread.projectKey]), [[thirdId, project.name, project.key]]);
  assert.equal(third.threads[0].title, seed.name);
  assert.deepEqual(fourth.threads.map(thread => [thread.id, thread.project, thread.projectKey]), [[id, project.name, project.key]]);
  assert.equal(fourth.nextCursor, null);
  assert.ok(!JSON.stringify([third, fourth]).includes('/private/'));
  const requests = calls.filter(call => call.method === 'thread/list').slice(-2);
  for (const [index, { params }] of requests.entries()) {
    assert.deepEqual(params, {
      projectId: null, cwd: [root, extraRoot], cursor: index ? 'more-unassigned' : null,
      limit: 24, archived: false, currentAccountOnly: true, sourceKinds: ['vscode', 'cli', 'exec'],
      modelProviders: [], sortKey: 'updated_at', sortDirection: 'desc'
    });
  }
});

test('fills an empty assigned page from an exact sole-owner root and does not infer ambiguous or unknown roots', async t => {
  const { gateway, calls, modes } = await fixture(t);
  const root = seed.cwd;
  const sharedRoot = '/private/shared';
  modes.projectPages = new Map([[null, page([
    { id, name: '唯一目录', roots: [{ path: root }] },
    { id: secondId, name: '共享目录甲', roots: [{ path: sharedRoot }] },
    { id: thirdId, name: '共享目录乙', roots: [{ path: sharedRoot }] },
    { id: '01234567-89ab-7000-8000-000000000007', name: '无目录' }
  ])]]);
  modes.assignedThreadPages = new Map();
  modes.legacyThreadPages = new Map([[null, page([{ ...seed, projectId: null }])]]);
  const { projects } = await gateway.projects();
  const result = await gateway.projectThreads(projects[0].key);
  assert.equal(result.threads[0].id, id);
  assert.equal(result.threads[0].projectKey, projects[0].key);
  assert.equal(result.nextCursor, null);
  for (const { key } of projects.slice(1)) {
    assert.deepEqual(await gateway.projectThreads(key), { threads: [], nextCursor: null });
  }
  assert.equal(calls.filter(call => call.method === 'thread/list' && call.params.projectId === null).length, 1);
});

test('labels legacy pages from same-name projects with the same sole root as shared', async t => {
  const { gateway, modes, calls } = await fixture(t);
  const roots = [{ path: seed.cwd }];
  const first = { id: secondId, name: '同名项目', roots };
  const second = { id: thirdId, name: '同名项目', roots };
  modes.projectPages = new Map([[null, page([first], 'more-projects')], ['more-projects', page([second])]]);
  modes.assignedThreadPages = new Map([[null, page([{ ...seed, projectId: first.id }])]]);
  modes.legacyThreadPages = new Map([[null, page([{ ...seed, id: thirdId, projectId: null }])]]);
  const { projects } = await gateway.projects();
  assert.notEqual(projects[0].key, projects[1].key);

  const assigned = await gateway.projectThreads(projects[0].key);
  assert.equal(assigned.sharedRoot, undefined);
  assert.equal(assigned.threads[0].id, id);
  const left = await gateway.projectThreads(projects[0].key, assigned.nextCursor);
  const right = await gateway.projectThreads(projects[1].key);
  for (const [index, result] of [left, right].entries()) {
    assert.equal(result.sharedRoot, true);
    assert.equal(result.threads[0].projectKey, projects[index].key);
    assert.equal(result.threads[0].project, '同名项目');
    assert.equal(result.threads[0].canPin, true);
    assert.equal(result.nextCursor, null);
  }
  const legacyReads = calls.filter(call => call.method === 'thread/list' && call.params.projectId === null).length;
  modes.projectPages.set('more-projects', page([second, { id, name: '另一个名称', roots }]));
  assert.equal((await gateway.projectThreads(projects[0].key)).nextCursor, null);
  assert.deepEqual(await gateway.projectThreads(projects[1].key), { threads: [], nextCursor: null });
  assert.equal(calls.filter(call => call.method === 'thread/list' && call.params.projectId === null).length, legacyReads);
});

test('bounds the official project scan and rejects a cursor cycle', async t => {
  const { gateway, calls, modes } = await fixture(t);
  modes.projectPages = new Map([
    [null, page([], 'a')], ['a', page([], 'b')], ['b', page([], 'c')],
    ['c', page([], 'd')], ['d', page([], 'e')], ['e', page([{ id, name: '项目' }])]
  ]);
  assert.deepEqual(await gateway.projects(), { projects: [] });
  assert.equal(calls.filter(call => call.method === 'project/list').length, 5);
  modes.projectPages.set('b', page([], 'a'));
  await assert.rejects(gateway.projects(), { statusCode: 502 });
});

test('pins and unpins once per desired state, reads authoritative membership and never uses runtime APIs', async t => {
  const guards = [];
  const { gateway, calls } = await fixture(t, { guard: async thread => {
    guards.push(thread);
    return { ok: true };
  } });
  await assert.rejects(gateway.pin(id, 'true'), { statusCode: 400 });
  await assert.rejects(gateway.pin('invalid', true), { statusCode: 400 });
  assert.deepEqual(await gateway.pin(id, false), { state: 'confirmed', pinned: false });
  assert.deepEqual(await gateway.pin(id, true), { state: 'confirmed', pinned: true });
  assert.deepEqual(await gateway.pin(id, true), { state: 'confirmed', pinned: true });
  assert.deepEqual(await gateway.pin(id, false), { state: 'confirmed', pinned: false });
  assert.deepEqual(moves(calls).map(call => call.params), [
    { threadId: id, sectionId: pinnedSection.id },
    { threadId: id, sectionId: null }
  ]);
  assert.deepEqual(guards, [id, id]);
  assert.deepEqual(calls.slice(2).map(call => call.method), [
    'thread/list',
    'thread/list', 'thread/list', 'thread/section/move', 'thread/list',
    'thread/list',
    'thread/list', 'thread/list', 'thread/section/move', 'thread/list'
  ]);
  for (const { params } of calls.filter(call => call.method === 'thread/list')) {
    assert.deepEqual(params, {
      limit: 1, cursor: null, includedThreadIds: [id], useStateDbOnly: true,
      archived: false, currentAccountOnly: true, sourceKinds: ['vscode', 'cli', 'exec'],
      sortKey: 'updated_at', sortDirection: 'desc', modelProviders: []
    });
  }
});

test('Windows unpin finds exact account rows despite ignored ID filters and nonterminal pages', async () => {
  const rows = [id, secondId].map(id => ({ ...seed, id, section: pinnedSection }));
  const writes = [], reads = [];
  const gateway = createGateway({ windows: true, sharedGuard: async () => ({ ok: true }), transport: {
    async request(method, params) {
      if (method === 'thread/section/move') {
        writes.push(params);
        rows.find(row => row.id === params.threadId).section = params.sectionId;
        return {};
      }
      reads.push(params);
      return params.cursor === 'older' ? page([rows[1]], 'more') : page([rows[0]], 'older');
    }
  } });
  for (const target of [id, secondId]) {
    assert.deepEqual(await gateway.pin(target, false, async () => {}), { state: 'confirmed', pinned: false });
  }
  assert.deepEqual(writes, [id, secondId].map(threadId => ({ threadId, sectionId: null })));
  assert.equal(reads.filter(p => p.cursor === 'older' && !p.includedThreadIds).length, 3);
  assert.ok(reads.every(p => p.currentAccountOnly && p.useStateDbOnly && p.archived === false));
});

test('rejects missing, grouped, loaded, or uncertain pin targets', async t => {
  const { gateway, calls, modes } = await fixture(t);
  for (const [patch, statusCode] of [
    [{ archived: true }, 404], [{ ephemeral: true }, 404], [{ id: secondId }, 404],
    [{ parentThreadId: secondId }, 404], [{ parentThreadId: undefined }, 404],
    [{ source: { subAgent: 'review' } }, 404], [{ section: customSection }, 409],
    [{ section: undefined }, 409], [{ section: {} }, 409],
    [{ status: { type: 'idle' } }, 409], [{ status: undefined }, 409]
  ]) {
    modes.listings = [{ ...seed, ...patch }];
    await assert.rejects(gateway.pin(id, true), { statusCode });
    await assert.rejects(gateway.pin(id, false), { statusCode });
  }
  assert.equal(moves(calls).length, 0);
});

test('guards before moving, blocks concurrent actions, and rejects newly grouped targets', async t => {
  let releaseGuard;
  let enterGuard;
  const guarded = new Promise(resolve => { releaseGuard = resolve; });
  const entered = new Promise(resolve => { enterGuard = resolve; });
  const { gateway, calls, modes } = await fixture(t, { guard: async () => {
    enterGuard();
    return guarded;
  } });
  const pending = gateway.pin(id, true);
  await entered;
  await assert.rejects(gateway.pin(id, true), { statusCode: 409 });
  await assert.rejects(gateway.pin(id, false), { statusCode: 409 });
  modes.listings = [{ ...seed, section: customSection }];
  releaseGuard({ ok: true });
  await assert.rejects(pending, { statusCode: 409 });
  assert.equal(moves(calls).length, 0);
});

test('reports guard refusal before the official pin update', async t => {
  const reason = '发现其他进程打开了会话写锁文件。';
  const { gateway, calls } = await fixture(t, { guard: async () => ({ ok: false, reason }) });
  await assert.rejects(gateway.pin(id, true), { statusCode: 409, message: reason });
  assert.equal(moves(calls).length, 0);
});

for (const [mode, state, connections] of [
  ['lost', 'confirmed', 2], ['unknown', 'unknown', 2], ['noMove', 'unknown', 1]
]) {
  test(`reconciles ${mode} pin acknowledgement using reads without retrying the move`, async t => {
    const { gateway, calls, modes } = await fixture(t, { timeoutMs: 100 });
    modes.pinAck = mode;
    const result = await gateway.pin(id, true);
    assert.equal(result.state, state);
    assert.equal(result.pinned, true);
    assert.equal(moves(calls).length, 1);
    assert.equal(calls.filter(call => call.method === 'initialize').length, connections);
    assert.equal(calls.at(-1).method, 'thread/list');
  });
}

test('reports definitive RPC refusal and sanitizes server details', async t => {
  const { gateway, calls, modes } = await fixture(t);
  modes.pinAck = 'reject';
  await assert.rejects(gateway.pin(id, true), { statusCode: 409, message: '官方服务拒绝更新置顶，请检查会话后再试。' });
  modes.pinAck = 'unsupported';
  await assert.rejects(gateway.pin(id, true), { statusCode: 503 });
  assert.equal(moves(calls).length, 2);
  assert.equal(calls.at(-1).method, 'thread/section/move');
});

test('heartbeat projection hides quiet records and preserves ordinary XML and quoted samples', async t => {
  const {gateway,modes}=await fixture(t)
  const quiet='<heartbeat>\n<automation_id>a</automation_id>\n<decision>DONT_NOTIFY</decision>\n<message>检查完成</message>\n</heartbeat>'
  const notify=quiet.replace('DONT_NOTIFY','NOTIFY')
  const prompt='<heartbeat><automation_id>a</automation_id><current_time_iso>2026-01-01T12:00:00Z</current_time_iso><instructions>检查</instructions></heartbeat>'
  const user={id:'u',type:'userMessage',content:[{type:'text',text:prompt}]}
  const answer=text=>({id:'a',type:'agentMessage',text,phase:'final_answer'})
  const examples=['示例 '+quiet,'```xml\n'+quiet+'\n```',quiet+notify,quiet.replace('DONT_NOTIFY','OTHER'),'<message>hello</message>']
  modes.turns=[{...latest,items:[user,answer(quiet)]},{...older,items:[user,answer(notify)]},
    ...examples.map((text,i)=>({...older,id:String(i),items:[answer(text)]})),
    {...older,id:'manual',items:[{...user,clientId:'manual'},answer('ok')]}]
  const {turns}=await gateway.history(id)
  assert.deepEqual(turns.at(-1).items,[])
  assert.deepEqual(turns.at(-2).items,[{id:'a',kind:'answer',automation:true,text:'检查完成'}])
  assert.equal(turns[0].items[0].text,prompt)
  assert.deepEqual(turns.slice(1,-2).reverse().map(t=>t.items[0].text),examples)
})

test('renders standalone planning and browser titles without stripping examples', async t=>{
  const {gateway,modes}=await fixture(t)
  modes.turns=[{...latest,items:[
    {type:'agentMessage',phase:'commentary',id:'progress',text:'::browser-complete{title="已检查页面"}'},
    {type:'agentMessage',phase:'final_answer',id:'plan',text:'<proposed_plan>\n## 修改建议\n</proposed_plan>'}
  ]}]
  assert.deepEqual((await gateway.history(id)).turns[0].items.map(item=>item.text),['已检查页面','## 修改建议'])
})

test('workspace merges subscribed tool starts with history without exposing private call data', async t => {
  const {gateway,modes}=await fixture(t,{sharedGuard:async()=>({ok:true}),sharedAvailable:async()=>true});
  modes.thread={...seed,status:{type:'active'},canAcceptDirectInput:true};
  modes.listings=[modes.thread];
  const turn={...latest,status:'inProgress',items:[{id:'intro',type:'agentMessage',phase:'commentary',text:'开始'}]};
  modes.turns=[turn];
  const item={id:'private-call',type:'mcpToolCall',server:'cua_repl',tool:'js',status:'inProgress',
    arguments:{title:'核对计算器状态',code:'PRIVATE_CODE'}};
  modes.onResume=(ws,ok)=>{
    ws.send(JSON.stringify({method:'item/started',params:{threadId:id,turnId:turn.id,item}}));
    ok({thread:modes.thread});
  };
  const read=()=>gateway.history(id,null,{currentOnly:true,verify:async()=>{},loadSettings:true});
  await read();
  const live=await read();
  assert.deepEqual(live.turns[0].steps.map(s=>[s.after,s.state,s.title]),[['intro','running','核对计算器状态']]);
  assert.doesNotMatch(JSON.stringify(live),/private-call|PRIVATE_CODE/);
  assert.equal((await gateway.history(id)).turns[0].steps,undefined);
  turn.items.push({...item,status:'completed',result:{content:['PRIVATE_RESULT']}});
  const done=await read();
  assert.deepEqual(done.turns[0].steps.map(s=>s.state),['done']);
  assert.doesNotMatch(JSON.stringify(done),/private-call|PRIVATE_CODE|PRIVATE_RESULT/);
});

test('shared pin requires control and current authorization for idle and active targets', async t => {
  let allowed = false;
  const { gateway, modes, calls } = await fixture(t, { sharedGuard: async () => ({ ok: allowed }) });
  const idle = { ...seed, status: { type: 'idle' } };
  const verify = async () => {};
  modes.listings = [idle];
  await assert.rejects(gateway.pin(id, true, verify), { statusCode: 409 });
  allowed = true;
  await assert.rejects(gateway.pin(id, true, async () => { throw Error('revoked'); }), /revoked/);
  for (const patch of [{status:{type:'unknown'}}, {status:{type:'systemError'}},
    {attachedToThreadId:secondId}, {section:customSection}]) {
    modes.listings = [idle];
    await assert.rejects(gateway.pin(id, true, async () => {
      modes.listings = [{ ...idle, ...patch }];
    }), { statusCode: 409 });
    await assert.rejects(gateway.pin(id, true, verify), { statusCode: 409 });
  }
  assert.equal(moves(calls).length, 0);
  modes.listings = [idle];
  assert.deepEqual(await gateway.pin(id, true, verify), { state:'confirmed', pinned:true });
  assert.deepEqual(moves(calls).map(c => c.params), [{threadId:id, sectionId:pinnedSection.id}]);
  modes.listings = [{ ...idle, status:{type:'active'}, section:pinnedSection }];
  await assert.rejects(gateway.pin(id, false), {statusCode:409});
  assert.deepEqual(await gateway.pin(id, false, verify), { state:'confirmed', pinned:false });
  assert.deepEqual(await gateway.pin(id, true, verify), { state:'confirmed', pinned:true });
  assert.deepEqual(moves(calls).map(c => c.params.sectionId), [pinnedSection.id, null, pinnedSection.id]);
});

test('shared exec pin supports history and guarded sends, and leaves the list when unpinned', async t => {
  const { gateway, modes, calls } = await fixture(t, { sharedGuard: async () => ({ ok: true }) });
  const pin = { ...seed, source: 'exec', section: pinnedSection };
  modes.pins = modes.listings = [pin];
  modes.thread = { ...pin, status: { type: 'idle' }, canAcceptDirectInput: true };
  const list = () => gateway.list(null, { chatsOnly: true });
  assert.deepEqual((await list()).threads.map(row => row.id), [id]);
  const verify = async () => {};
  const history = await gateway.history(id, null, { currentOnly: true, verify });
  assert.deepEqual(history.shared, { turnId: latest.id, active: false });
  const message = { ...input, sharedAction: 'start', expectedTurnId: latest.id };
  assert.equal((await gateway.send(id, message, verify)).state, 'accepted');
  assert.equal(calls.filter(c => c.method === 'turn/start').length, 1);
  modes.listings = modes.pins = [modes.thread];
  assert.equal((await list()).threads[0].canPin, true);
  assert.deepEqual(await gateway.pin(id, false, verify), { state: 'confirmed', pinned: false });
  assert.deepEqual(moves(calls).map(c => c.params), [{ threadId: id, sectionId: null }]);
  modes.pins = [];
  assert.deepEqual((await list()).threads, []);
});

test('shared Desktop resumes idle history, sends, steers and stops without queue or wake', async t => {
  const { gateway, modes, calls, wakes } = await fixture(t, {
    guard: async () => ({ ok: false }), sharedGuard: async () => ({ ok: true })
  });
  modes.thread = { ...seed, canAcceptDirectInput: true };
  modes.turns = [{ ...latest, status: 'interrupted' }];
  const page = await gateway.history(id);
  assert.deepEqual(page.shared, { turnId: latest.id, active: false });
  assert.equal(page.writable, true);
  const message = { clientId: 'first', text: 'hello', sharedAction: 'start', expectedTurnId: latest.id };
  assert.equal((await gateway.send(id, message)).state, 'accepted');
  modes.turns = [{ ...latest, status: 'inProgress', id: 'next' }];
  modes.thread.status = { type: 'active' };
  assert.deepEqual((await gateway.history(id)).shared, { turnId: 'next', active: true });
  await assert.rejects(gateway.interrupt(id, 'stale'), { statusCode: 409 });
  await assert.rejects(gateway.send(id, message), { statusCode: 409 });
  await gateway.send(id, { ...message, sharedAction: 'steer', clientId: 'second', expectedTurnId: 'next' });
  await gateway.interrupt(id, 'next');
  assert.deepEqual(calls.filter(c => /^(turn\/|thread\/resume|thread\/queue\/add)/.test(c.method))
    .map(c => [c.method, c.params.expectedTurnId ?? c.params.turnId]), [
    ['thread/resume', undefined], ['turn/start', undefined], ['turn/steer', 'next'], ['turn/interrupt', 'next']
  ]);
  assert.deepEqual(wakes, []);
});

test('shared resume starts empty input only for the latest interrupted idle turn', async t => {
  let allowed = true;
  const { gateway, modes, calls } = await fixture(t, { sharedGuard: async () => ({ ok: allowed }) });
  modes.thread = { ...seed, status: { type: 'idle' }, canAcceptDirectInput: true };
  const input = { sharedAction: 'resume', expectedTurnId: latest.id, clientId: 'resume-once' };
  const resume = () => gateway.send(id, input);
  for (const status of ['completed', 'failed', 'inProgress']) {
    modes.turns = [{ ...latest, status }];
    await assert.rejects(resume(), { statusCode: 409 });
  }
  modes.turns = [{ ...latest, status: 'interrupted' }];
  await assert.rejects(gateway.send(id, { ...input, expectedTurnId: 'stale' }), { statusCode: 409 });
  await assert.rejects(gateway.send(id, { ...input, text: 'continue' }), { statusCode: 400 });
  modes.queue = [{ clientUserMessageId: 'other' }];
  await assert.rejects(resume(), { statusCode: 409 });
  modes.queue = [];
  allowed = false;
  await assert.rejects(resume(), { statusCode: 409 });
  allowed = true;
  let verified = 0;
  assert.deepEqual(await gateway.send(id, input, async () => { verified++; }), { state: 'accepted' });
  assert.equal(verified, 1);
  assert.deepEqual(calls.filter(c => c.method === 'turn/start').map(c => c.params), [
    { threadId: id, clientUserMessageId: input.clientId, input: [] }
  ]);
  modes.turns = [{ ...latest, status: 'inProgress', items: [{ type: 'userMessage', clientId: input.clientId }] }];
  assert.deepEqual(await resume(), { state: 'accepted' });
  assert.equal(calls.filter(c => c.method === 'turn/start').length, 1);
  assert.equal(calls.some(c => c.method === 'thread/queue/add'), false);
});

test('shared sends overlap readiness checks and scan recent turns for duplicate messages once', { timeout: 2000 }, async t => {
  const guard = Promise.withResolvers();
  const { gateway, modes, calls } = await fixture(t, { sharedGuard: () => guard.promise });
  modes.thread = { ...seed, status: { type: 'idle' }, canAcceptDirectInput: true };
  modes.turns = [latest, { ...older, items: [{ type: 'userMessage', clientId: 'already-sent' }] }];
  const message = { clientId: 'fresh', text: 'hello', sharedAction: 'start', expectedTurnId: latest.id };
  const checkedReads = Promise.withResolvers();
  modes.onQueueList = () => checkedReads.resolve();

  const sending = gateway.send(id, message);
  await Promise.race([checkedReads.promise, sending]);
  assert.ok(calls.some(call => call.method === 'thread/read'));
  assert.ok(calls.some(call => call.method === 'thread/queue/list'));
  assert.equal(calls.some(call => call.method === 'turn/start'), false);
  await assert.rejects(gateway.send(id, message), { statusCode: 409 });
  guard.resolve({ ok: true });
  assert.deepEqual(await sending, { state: 'accepted' });
  assert.equal(calls.filter(call => call.method === 'thread/turns/list').length, 1);

  const before = calls.length;
  assert.deepEqual(await gateway.send(id, { ...message, clientId: 'already-sent' }), { state: 'accepted' });
  assert.deepEqual(calls.slice(before).map(call => call.method), ['thread/list', 'thread/turns/list']);
});

test('queued shared input permits steering and stopping only the verified active turn', async t => {
  let allowed = true;
  const { gateway, modes, calls } = await fixture(t, {
    guard: async () => ({ ok: false }), sharedGuard: async () => ({ ok: allowed })
  });
  modes.thread = { ...seed, status: { type: 'active' }, canAcceptDirectInput: true };
  modes.turns = [{ ...latest, status: 'inProgress' }];
  modes.queue = [{ clientUserMessageId: 'other' }];
  const page = await gateway.history(id, null, { currentOnly: true });
  assert.equal(page.writable, true);
  assert.equal(page.reason, '');
  assert.match(page.shared.queueNotice, /排队.*当前轮次/);
  assert.equal(page.shared.active, true);
  const steer = (expectedTurnId = latest.id) => gateway.send(id, { clientId: 'x', text: 'hi', sharedAction: 'steer', expectedTurnId });
  await assert.rejects(steer('stale'), { statusCode: 409 });
  await assert.rejects(gateway.interrupt(id, 'stale'), { statusCode: 409 });
  allowed = false;
  await assert.rejects(steer(), { statusCode: 409 });
  await assert.rejects(gateway.interrupt(id, latest.id), { statusCode: 409 });
  allowed = true;
  assert.deepEqual(await steer(), { state: 'accepted' });
  await gateway.interrupt(id, latest.id);
  assert.deepEqual(calls.filter(c => c.method.startsWith('turn/') || c.method === 'thread/queue/add')
    .map(c => [c.method, c.params.expectedTurnId ?? c.params.turnId]), [['turn/steer', latest.id], ['turn/interrupt', latest.id]]);
  assert.deepEqual(modes.queue, [{ clientUserMessageId: 'other' }]);
  modes.thread.status.type = 'idle';
  modes.turns = [latest];
  const idle = await gateway.history(id);
  assert.equal(idle.shared, undefined);
  assert.equal(idle.writable, false);
  assert.match(idle.reason, /队列清空/);
  await assert.rejects(steer(), { statusCode: 409 });
  await assert.rejects(gateway.interrupt(id, latest.id), { statusCode: 409 });
  modes.queue = [];
  assert.equal((await gateway.history(id)).writable, true);
});

test('shared actions fail closed on scope, queue, permission and connection changes', async t => {
  let allowed = true;
  const { gateway, modes, calls } = await fixture(t, {
    guard: async () => ({ ok: false }), sharedGuard: async () => ({ ok: allowed })
  });
  modes.thread = { ...seed, status: { type: 'idle' }, canAcceptDirectInput: false };
  const submit = () => gateway.send(id, { clientId: 'x', text: 'hi', sharedAction: 'start', expectedTurnId: latest.id });
  await assert.rejects(submit(), { statusCode: 409 });
  modes.thread.canAcceptDirectInput = true;
  modes.queue = [{ clientUserMessageId: 'other' }];
  await assert.rejects(submit(), { statusCode: 409 });
  modes.queue = [];
  allowed = false;
  await assert.rejects(submit(), { statusCode: 409 });
  modes.listings = [];
  await assert.rejects(submit(), { statusCode: 404 });
  assert.equal(calls.some(c => c.method.startsWith('turn/') || c.method === 'thread/queue/add'), false);
});

test('unloaded shared history defers null input permission until resume and checks it again', async t => {
  const { gateway, modes, calls } = await fixture(t, {
    guard: async () => ({ ok: false }), sharedGuard: async () => ({ ok: true })
  });
  const message = { clientId: 'shared', text: 'hello', sharedAction: 'start', expectedTurnId: latest.id };
  modes.thread = { ...seed, canAcceptDirectInput: false };
  assert.equal((await gateway.history(id)).writable, false);
  await assert.rejects(gateway.send(id, message), { statusCode: 409 });
  for (const permission of [null, false, true]) {
    modes.thread = { ...seed, canAcceptDirectInput: null };
    modes.afterResume = permission;
    const before = calls.length;
    assert.equal((await gateway.history(id)).writable, true);
    assert.equal(calls.slice(before).some(c => c.method === 'thread/resume'), false);
    if (permission) assert.equal((await gateway.send(id, message)).state, 'accepted');
    else await assert.rejects(gateway.send(id, message), { statusCode: 409 });
    assert.equal(calls.slice(before).some(c => c.method === 'turn/start'), permission === true);
  }
  assert.equal(calls.filter(c => c.method === 'thread/resume').length, 3);
});

test('shared history reports current activity without disclosing reasoning or tool input', async t => {
  const {gateway, modes} = await fixture(t);
  modes.turns = [{...latest, status:'inProgress',items:[
    {id:'r', type:'reasoning', status:'inProgress', text:'PRIVATE_REASONING'},
    {id:'e', type:'fileChange', status:'inProgress', input:'PRIVATE_INPUT'}
  ]}];
  const page = await gateway.history(id, undefined, {currentOnly:true});
  const activity = page.turns.at(-1).activity;
  assert.equal(activity.thinking, true);
  assert.equal(activity.groups[0].kind, 'edit');
  assert.equal(activity.running, 1);
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE_/);
});

test('shared transcript identifies only a completed final reply for collapsing activity', async t => {
  const {gateway, modes} = await fixture(t);
  for (const [status, phase, expected] of [
    ['completed','final_answer','result'], ['completed','partial_answer',undefined],
    ['completed','commentary',undefined], ['interrupted','final_answer',undefined],
    ['inProgress','final_answer',undefined]
  ]) {
    modes.turns = [{...latest, status, items:[{id:'result',type:'agentMessage',text:'Visible',phase}]}];
    const page = await gateway.history(id, undefined, {currentOnly:true,verify:async()=>{}});
    assert.equal(page.turns.at(-1).finalId, expected);
  }
});

test('only the most recent eligible message is offered for editing, including a single-turn thread', async t => {
  const {gateway,modes,send,writes}=await editFixture(t);
  modes.turns.length=1;
  const page=await gateway.history(id,undefined,{currentOnly:true,verify:async()=>{}});
  assert.equal(page.turns[0].editItemId,'u');
  assert.equal((await send()).state,'accepted');
  assert.deepEqual(writes().map(c=>c.method),['thread/revert','turn/start']);
});

test('Windows history verifies a missed lookup against fresh account pages', async t => {
  const { gateway, modes, calls } = await fixture(t, { windows: true });
  modes.discovery = new Map([[null, page([{...seed,id:secondId}], 'older')], ['older', page([seed])]]);
  const result = await gateway.history(id, null, {currentOnly:true});
  assert.equal(result.turns[0].id, latest.id);
  for (const call of calls.filter(c => c.method === 'thread/list')) {
    assert.equal(call.params.currentAccountOnly, true);
    assert.equal(call.params.archived, false);
  }
  for (const rows of [[], [{...seed,archived:true}], [{...seed,ephemeral:true}], [{...seed,parentThreadId:secondId}]]) {
    modes.discovery.set('older', page(rows));
    await assert.rejects(gateway.history(id, null, {currentOnly:true}), {statusCode:404});
  }
});

test('only opening a shared detail resumes idle settings and rechecks input permission', async t => {
  const { gateway, modes, calls } = await fixture(t, {
    sharedGuard: async () => ({ ok: true }), sharedAvailable: async () => true
  });
  const options = { currentOnly: true, verify: async () => {} };
  for (const permission of [true, false]) {
    modes.thread = { ...seed, status: { type: 'notLoaded' }, canAcceptDirectInput: null };
    modes.afterResume = permission;
    const before = calls.length;
    await gateway.history(id, undefined, options);
    assert.equal(calls.slice(before).some(call => call.method === 'thread/resume'), false);
    const result = await gateway.history(id, undefined, { ...options, loadSettings: true });
    assert.equal(!!result.shared?.version, permission);
    assert.equal(result.writable, permission);
  }
  assert.equal(calls.some(call => call.method === 'turn/start'), false);
});

test('conversation links only resolve visible current-account summaries without opening history', async t => {
  const { gateway, modes, calls } = await fixture(t, {
    sharedGuard: async () => ({ ok: true }), sharedAvailable: async () => true
  });
  assert.equal((await gateway.shared.resolveThread(id)).id, id);
  modes.listings = [];
  assert.equal(await gateway.shared.resolveThread(id), null);
  assert.ok(!calls.some(c => ['thread/resume', 'thread/turns/list', 'thread/read'].includes(c.method)));
});

test('changes resolve the current thread directory and reject inaccessible threads', async t => {
  const { execFileSync } = await import('node:child_process');
  const { gateway, dir, modes } = await fixture(t);
  execFileSync('git', ['init', '-q', dir]);
  modes.thread = { ...seed, cwd: dir };
  await writeFile(join(dir, 'local.txt'), 'preview');
  const verify = async () => {};
  const result = await gateway.changes(id, null, false, verify);
  const file = result.files.find(f => f.path === 'local.txt');
  assert.match((await gateway.changes(id, file.key, false, verify)).patch, /\+preview/);
  modes.listings = [];
  await assert.rejects(gateway.changes(id, file.key, false, verify), { statusCode:404 });
});
