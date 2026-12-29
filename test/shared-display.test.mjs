import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../src/gateway.mjs';
import { sharedTitle, temporaryDirectory } from '../src/shared-display.mjs';

test('explicit names win, preview titles are single-line and Unicode-safe', () => {
  const name = '标题'.repeat(40);
  assert.equal(sharedTitle('  ' + name + ' ', 'hidden'), name);
  assert.equal(sharedTitle('  ', '  共享审批测试。\n\t请使用   工具  '), '共享审批测试。 请使用 工具');
  assert.equal(sharedTitle(null, 'a'.repeat(60)), 'a'.repeat(60));
  for (const suffix of ['😀ab', 'e\u0301ab']) {
    assert.equal(sharedTitle('', 'a'.repeat(58) + suffix), 'a'.repeat(58) + '…');
  }
  assert.equal(sharedTitle(undefined, '\n'), '未命名会话');
});

test('use the actual request without sender, delegation, attachment or IDE metadata', () => {
  for (const preview of [
    '# Files mentioned by the user:\n/private/example.txt\n## My request:\r\n检查文件',
    '# Context from my IDE setup:\nfoo\n## My request for Codex: 检查文件',
    '<codex_multi_user_message><email>private</email><body>检查文件</body></codex_multi_user_message>',
    '<codex_delegation><source_thread_id>private</source_thread_id><input>检查文件</input></codex_delegation>',
    '<codex_delegation><input><codex_delegation_content version="1"><task>检查文件</task></codex_delegation_content></input></codex_delegation>',
    '[from: private]\n检查文件', '检查文件\n\n[Codex Mobile 文件附件]\n/private/upload'
  ]) assert.equal(sharedTitle('', preview), '检查文件');
  assert.equal(sharedTitle('', '<codex_multi_user_message><body>A &amp; B</body></codex_multi_user_message>'), 'A & B');
  assert.equal(sharedTitle('', '# Files mentioned by the user:\n/private/file'), '文件附件');
  assert.equal(sharedTitle('', '# Files mentioned by the user:\nImage attachment: true\n## My request:\n'), '图片消息');
  assert.equal(sharedTitle('', '[Codex Mobile 文件附件]\n/private'), '文件附件');
  for (const preview of ['<codex_delegation><source_thread_id>private', '<codex_multi_user_message><email>private']) {
    assert.equal(sharedTitle('', preview), '未命名会话');
  }
});

test('recognize scratch roots without masking real projects with similar names', () => {
  const hash = 'a_B-'.repeat(10) + '123';
  assert.ok(temporaryDirectory(join(homedir(), 'MobiDesk Chats', hash)));
  assert.ok(temporaryDirectory(join(homedir(), 'TailAgent Chats', hash)));
  for (const dir of ['/tmp', '/private/tmp']) assert.ok(temporaryDirectory(dir));
  for (const dir of [join(homedir(), 'work', hash), '/private/tmp/project', '/code/tmp', undefined]) {
    assert.equal(temporaryDirectory(dir), false);
  }
});

test('shared projections respect pin order, project metadata and a compatible recent sort', async t => {
  const projectId = randomUUID();
  const row = (cwd, preview) => ({ id: randomUUID(), cwd, preview, source: 'vscode',
    ephemeral: false, parentThreadId: null, updatedAt: 11, recencyAt: 15 });
  const project = { ...row(join(homedir(), 'work'), '摘要'), projectId, createdAt: 7 };
  const temp = row('/private/tmp', '共享连接测试');
  const pin = { ...row('/tmp', '先置顶'), section: { id: '01984de2-8f74-7c91-a3b2-5c5e937cf318' } };
  const sorts = [];
  const transport = {
    close() {},
    async request(method, params) {
      if (method === 'project/list') return { data: [{ id: projectId, name: '项目名称' }], nextCursor: null };
      sorts.push(params.sortKey);
      if (params.sortKey === 'recency_at') throw Object.assign(Error(), { rpcCode: -32602 });
      return { data: params.sectionId ? [pin] : [project, temp], nextCursor: null };
    }
  };
  const gateway = createGateway({ transport });
  t.after(() => gateway.close());
  const { threads } = await gateway.list(null, { chatsOnly: true });
  assert.deepEqual(sorts.filter(sort => sort !== 'section_position'), ['recency_at', 'updated_at']);
  assert.equal(sorts.filter(sort => sort === 'section_position').length, 1);
  assert.deepEqual(threads.map(r => r.title), ['先置顶', '摘要', '共享连接测试']);
  assert.equal(threads[1].project, '项目名称');
  assert.equal(threads[1].updatedAt, 11);
  assert.equal(threads[1].createdAt, 7);
  assert.equal(threads[1].recencyAt, 15);
  assert.equal(threads[2].project, '临时会话');
  assert.equal(threads[2].projectKey, undefined);
  assert.equal(threads[2].preview, undefined);
  assert.equal((await gateway.list()).threads[0].title, '未命名会话');
});
