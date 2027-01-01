import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexPreview, filePreview } from '../src/file-preview.mjs';

test('preview binds the link to an assistant message and confirms outside the workspace', async () => {
  const cwd = join(tmpdir(), 'workspace');
  const path = join(tmpdir(), 'notes.md');
  const thread = { id: 'current', cwd };
  const data = { threadId: thread.id, path: '../notes.md:3' };
  const page = async () => ({ data: [{ items: [{ type: 'agentMessage', text: '[notes](../notes.md#L3)' }] }] });
  assert.deepEqual(await codexPreview(data, thread, page, 'workspace-write'), { confirm: true, path });
  await assert.rejects(codexPreview({ ...data, confirmed: true }, thread, page));
  await assert.rejects(codexPreview(data, { ...thread, id: 'other' }, page));
  await assert.rejects(codexPreview(data, thread, async () => ({
    data: [{ items: [{ type: 'userMessage', text: '[notes](../notes.md)' }] }]
  })));
  for (const text of ['`[notes](../notes.md)`', '![notes](../notes.md)', '[notes](../other.md)']) {
    await assert.rejects(filePreview({ ...data, cwd, answers: [text] }));
  }
});

test('only supported regular files are returned', { skip: process.platform !== 'darwin' }, async t => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'file-preview-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const path = join(cwd, 'notes.md');
  const input = { path, cwd, answers: ['[notes](notes.md:3:1)'] };
  await writeFile(path, '# 内容');
  assert.deepEqual(await filePreview(input), { confirm: true, path });
  const expected = { name: 'notes.md', kind: 'markdown', mime: 'text/plain; charset=utf-8',
    data: Buffer.from('# 内容').toString('base64') };
  assert.deepEqual(await filePreview({ ...input, access: 'workspace-write' }), expected);
  assert.deepEqual(await filePreview({ ...input, confirmed: true }), expected);
  await symlink(path, join(cwd, 'link.md'));
  await assert.rejects(filePreview({ ...input, path: 'link.md', answers: ['[link](link.md)'], access: 'danger-full-access' }));
  await writeFile(path, Buffer.alloc(5));
  await assert.rejects(filePreview({ ...input, confirmed: true }));
});
