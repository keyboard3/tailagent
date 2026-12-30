import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import test from 'node:test';
import * as zlib from 'node:zlib';
import { readWindowsHeader, readWindowsEvent, readContextUsage } from '../src/windows-rollout.mjs';
import { createContextUsage } from '../src/context-usage.mjs';

const id = '01234567-89ab-cdef-0123-456789abcdef';
const other = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const expected = { userId: 'user', accountId: 'account' };
const name = 'rollout-2026-12-21T10-20-30-' + id + '.jsonl';

function meta(overrides = {}, type = 'session_meta') {
  const payload = { id, creator_user_id: 'user', creator_account_id: 'account', ...overrides };
  return JSON.stringify({ type, payload }) + '\n';
}

async function fixture(t) {
  const home = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'windows-rollout-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const path = join(home, '.codex', 'sessions', '2026', '12', '21', name);
  await fs.mkdir(dirname(path), { recursive: true });
  return { home, path, id };
}

test('context usage follows the last measurement, compaction and verified rollout identity', async t => {
  const args = await fixture(t);
  const row = (type, payload) => JSON.stringify({ type, payload }) + '\n';
  const token = info => row('event_msg', { type: 'token_count', info });
  const usage = token({ last_token_usage: { total_tokens: 123 }, model_context_window: 400,
    total_token_usage: { total_tokens: 65000 } });
  const end = row('event_msg', { type: 'task_complete', turn_id: 'turn' });
  for (const [suffix, expected] of [
    [end, { used: 123, size: 400 }],
    [row('response_item', { output: 'x'.repeat(70000) }), { used: 123, size: 400 }],
    [row('compacted', {}), null],
    [row('compacted', {}) + token({ last_token_usage: { total_tokens: 40 }, model_context_window: 400 }), { used: 40, size: 400 }],
    [token({ total_token_usage: { total_tokens: 3000 }, model_context_window: 400 }), null],
    [token({ last_token_usage: { total_tokens: 12 }, model_context_window: 0 }), null],
    ['incomplete', null]
  ]) {
    await fs.writeFile(args.path, meta() + usage + suffix);
    assert.deepEqual(await readContextUsage(args), expected);
  }
  await fs.writeFile(args.path, meta({ id: other }) + usage);
  assert.equal(await readContextUsage(args), null);
  if (zlib.zstdCompressSync) {
    await fs.unlink(args.path);
    await fs.writeFile(args.path + '.zst', zlib.zstdCompressSync(Buffer.from(meta() + usage + end)));
    assert.deepEqual(await readContextUsage(args), { used: 123, size: 400 });
  }
});

test('live context measurements are scoped to thread and turn, invalidated on compaction and close', () => {
  const usage = createContextUsage();
  const p = { threadId: id, turnId: 'a', tokenUsage: { last: { totalTokens: 0 }, total: { totalTokens: 999 }, modelContextWindow: 80 } };
  usage.receive('thread/tokenUsage/updated', p);
  assert.deepEqual(usage.get(id, 'a'), { used: 0, size: 80 });
  assert.equal(usage.get(id, 'b'), undefined);
  assert.equal(usage.get(other, 'a'), undefined);
  usage.receive('thread/compacted', p);
  assert.equal(usage.get(id, 'a'), null);
  usage.receive('thread/tokenUsage/updated', { ...p, tokenUsage: { modelContextWindow: 80, total: { totalTokens: 9 } } });
  assert.equal(usage.get(id, 'a'), null);
  usage.receive('thread/closed', p);
  assert.equal(usage.get(id, 'a'), undefined);
});

test('old task starts are not proof of ongoing activity, confirmed aborts remain valid', async t => {
  const args = { ...await fixture(t), requireRecentStart: true };
  for (const type of ['task_started', 'turn_aborted']) {
    const row = JSON.stringify({type:'event_msg',payload:{type,turn_id:'turn-1'}});
    await fs.writeFile(args.path, meta() + row + '\n');
    const expected = { type, turnId:'turn-1' };
    assert.deepEqual(await readWindowsEvent(args), expected);
    await fs.utimes(args.path, 1000, 1000);
    assert.deepEqual(await readWindowsEvent(args), type === 'task_started' ? null : expected);
    assert.deepEqual(await readWindowsEvent({...args,requireRecentStart:false}), expected);
  }
});

test('reads only the first line and accepts either UUID in the filename', async t => {
  const args = await fixture(t);
  for (const ids of [id, id + '_' + other, other + '_' + id]) {
    const path = args.path.replace(id, ids);
    await fs.writeFile(path, meta({ account_scoped: false, data: '中'.repeat(3000) }) + 'invalid');
    assert.deepEqual(await readWindowsHeader({ ...args, path }), expected);
  }
  if (process.platform === 'win32') {
    assert.deepEqual(await readWindowsHeader({ ...args, path: '\\\\?\\' + args.path }), expected);
  }
});

test('rejects missing, malformed, oversized, unmarked and mismatched headers', async t => {
  const args = await fixture(t);
  assert.equal(await readWindowsHeader(args), null);
  const invalid = [
    meta({ id: other }), meta({ creator_user_id: '' }), meta({ creator_account_id: ' a' }),
    meta({ creator_user_id: 'u ' }), meta({ creator_account_id: null }), meta({ account_scoped: 1 }),
    meta({}, 'message') + meta(), meta().trimEnd(), 'bad\n', meta({ data: 'x'.repeat(1024 ** 2) }),
    Buffer.from(meta().replace('"user"', '"\u00ff"'), 'latin1')
  ];
  for (const data of invalid) {
    await fs.writeFile(args.path, data);
    assert.equal(await readWindowsHeader(args), null);
  }
});

test('rejects paths outside the exact dated sessions tree and unrelated filenames', async t => {
  const args = await fixture(t);
  await fs.writeFile(args.path, meta());
  const paths = [
    args.path.replace('sessions', 'sessions-other'), args.path.replace('12-21', '12-20'),
    args.path.replace(id, other), args.path.replace(id, id + '_' + other + '_' + id),
    args.path.replace(name, '..' + sep + '21' + sep + name),
    '\\\\server\\share\\' + name, '\\\\?\\UNC\\server\\share\\' + name, '\\\\.\\C:\\' + name,
    args.path + '.zst', args.path + ':stream'
  ];
  for (const invalidName of [name.replace(id, other), name.replace(id, id + '_' + other + '_' + id),
    name.replace('12-21', '12-20')]) {
    await fs.writeFile(join(dirname(args.path), invalidName), meta());
  }
  for (const path of paths) {
    assert.equal(await readWindowsHeader({ ...args, path }), null);
  }
  assert.equal(await readWindowsHeader({ ...args, id: other }), null);
});

test('rejects hard links, redirected directories and files', async t => {
  const args = await fixture(t);
  const target = join(args.home, 'target');
  await fs.writeFile(target, meta());
  await fs.link(target, args.path);
  assert.equal(await readWindowsHeader(args), null);
  await fs.unlink(args.path);
  if (process.platform !== 'win32') {
    await fs.symlink(target, args.path);
    assert.equal(await readWindowsHeader(args), null);
    await fs.unlink(args.path);
  }
  const day = dirname(args.path);
  const redirected = join(args.home, 'redirected');
  await fs.rename(day, redirected);
  await fs.writeFile(join(redirected, name), meta());
  await fs.symlink(redirected, day, 'junction');
  try { assert.equal(await readWindowsHeader(args), null); }
  finally { await fs.unlink(day); }
});

test('rejects replacement between open and read', async t => {
  const args = await fixture(t);
  await fs.writeFile(args.path, meta());
  const open = fs.open;
  t.after(() => {
    fs.open = open;
    syncBuiltinESMExports();
  });
  fs.open = async (...params) => {
    const file = await open(...params);
    try {
      await fs.rename(args.path, args.path + '.old');
      await fs.writeFile(args.path, meta());
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  };
  syncBuiltinESMExports();
  assert.equal(await readWindowsHeader(args), null);
  assert.equal(await fs.readFile(args.path + '.old', 'utf8'), meta());
});

test('uses zstd only when the plain file is absent and the runtime supports it', async t => {
  const args = await fixture(t);
  const compressed = args.path + '.zst';
  const data = meta({ account_scoped: true }) + 'x'.repeat(3 * 1024 ** 2);
  await fs.writeFile(compressed, zlib.zstdCompressSync?.(data) ?? 'unsupported');
  assert.deepEqual(await readWindowsHeader(args), zlib.createZstdDecompress ? expected : null);
  assert.deepEqual(await readWindowsHeader({...args,path:compressed}), zlib.createZstdDecompress ? expected : null);
  await fs.writeFile(args.path, 'invalid\n');
  assert.equal(await readWindowsHeader(args), null);
  await fs.writeFile(args.path, meta({ creator_user_id: 'plain' }));
  assert.equal(await readWindowsHeader(args), null);
});

test('rejects broken, truncated and oversized compressed headers', {
  skip: !zlib.createZstdDecompress
}, async t => {
  const args = await fixture(t);
  const compressed = args.path + '.zst';
  const data = zlib.zstdCompressSync(meta());
  for (const bytes of [Buffer.from('invalid'), data.subarray(0, 8),
    zlib.zstdCompressSync(meta({ data: 'x'.repeat(1024 ** 2) }))]) {
    await fs.writeFile(compressed, bytes);
    assert.equal(await readWindowsHeader(args), null);
  }
});

function event(type, turn_id = 'turn-1') {
  return JSON.stringify({ type:'event_msg', payload:{type, turn_id} }) + '\n';
}

test('oversized tool output only blocks lifecycle evidence older than itself', async t => {
  const args = await fixture(t);
  const tool = JSON.stringify({type:'response_item',payload:{output:'x'.repeat(1667311)}}) + '\n';
  await fs.writeFile(args.path, meta() + tool + event('task_complete') + event('token_count'));
  assert.deepEqual(await readWindowsEvent(args), {type:'task_complete',turnId:'turn-1'});
  await fs.writeFile(args.path, meta() + event('task_complete') + tool);
  assert.equal(await readWindowsEvent(args), null);
});

test('reports the last lifecycle event and ignores unrelated records in the bounded tail', async t => {
  const args = await fixture(t);
  const large = JSON.stringify({type:'response_item', payload:{data:'x'.repeat(5 * 1024 ** 2)}}) + '\n';
  for (const type of ['task_started', 'turn_aborted', 'task_complete']) {
    const data = meta() + large + event('task_complete') + event(type, 'turn-2') + event('token_count');
    await fs.writeFile(args.path, data);
    assert.deepEqual(await readWindowsEvent(args), {type, turnId:'turn-2'});
  }
  await fs.writeFile(args.path, meta() + event('task_complete') + large);
  assert.equal(await readWindowsEvent(args), null);
});

test('rejects a partial, invalid or ambiguous tail and mismatched session metadata', async t => {
  const args = await fixture(t);
  for (const tail of [
    '', event('task_complete').trimEnd(), event('task_complete') + '{',
    event('task_complete') + '\n', event('task_complete') + 'invalid\n',
    event('task_complete') + event('task_started', null),
    event('task_complete') + event('turn_aborted', ' '),
    event('task_complete') + event('task_complete', 1),
    event('task_complete') + JSON.stringify({type:'event_msg',payload:{}}) + '\n'
  ]) {
    await fs.writeFile(args.path, meta() + tail);
    assert.equal(await readWindowsEvent(args), null);
  }
  await fs.writeFile(args.path, meta({id:other}) + event('task_complete'));
  assert.equal(await readWindowsEvent(args), null);
  await fs.writeFile(args.path, meta() + event('task_complete'));
  await fs.writeFile(args.path + '.zst', 'conflict');
  assert.equal(await readWindowsEvent(args), null);
  await fs.unlink(args.path + '.zst');
  await fs.link(args.path, args.path + '.alias');
  assert.equal(await readWindowsEvent(args), null);
});

test('rejects a rollout that changes between reading its header and tail', async t => {
  const args = await fixture(t);
  await fs.writeFile(args.path, meta() + event('task_complete'));
  const open = fs.open;
  t.after(() => {
    fs.open = open;
    syncBuiltinESMExports();
  });
  fs.open = async (...params) => {
    const file = await open(...params);
    const read = file.read.bind(file);
    file.read = async (...options) => {
      const part = await read(...options);
      if (options[2] === 4096) await fs.appendFile(args.path, event('task_started', 'turn-2'));
      return part;
    };
    return file;
  };
  syncBuiltinESMExports();
  assert.equal(await readWindowsEvent(args), null);
});

test('uses a complete bounded zstd frame and rejects short or trailing data', {
  skip: !zlib.createZstdDecompress
}, async t => {
  const args = await fixture(t);
  const path = args.path + '.zst';
  const rows = meta() + event('task_started') + event('task_complete');
  const data = zlib.zstdCompressSync(rows, {params:{[zlib.constants.ZSTD_c_checksumFlag]:1}});
  await fs.writeFile(path, data);
  const expected = {type:'task_complete', turnId:'turn-1'};
  assert.deepEqual(await readWindowsEvent(args), expected);
  assert.deepEqual(await readWindowsEvent({...args,path}), expected);
  for (const invalid of [data.subarray(0,-1), Buffer.concat([data,data]),
    Buffer.concat([data,Buffer.from('junk')]), zlib.zstdCompressSync(rows.trimEnd())]) {
    await fs.writeFile(path, invalid);
    assert.equal(await readWindowsEvent(args), null);
  }
});
