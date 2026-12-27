import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { windowsPath, ensureWindowsPrivateRoot } from '../src/windows-files.mjs';
import { readLocalImage } from '../src/local-image.mjs';
import { createImageRegistry, messageImageSources } from '../src/images.mjs';

const windows = { skip: process.platform !== 'win32' };
const threadId = randomUUID();
const clientId = randomUUID();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+px0sAAAAASUVORK5CYII=', 'base64');

test('Windows paths reject aliases, device names, UNC, traversal and streams before normalization', () => {
  assert.equal(windowsPath('d:/研发 项目/./截图.PNG'), 'd:\\研发 项目\\截图.PNG');
  assert.equal(windowsPath('images/截图.png', true), 'images\\截图.png');
  for (const path of ['C:\\', '/foo.png', 'C:foo.png', 'C:/foo.png:stream', 'C:/file.png::$DATA',
    'C:/a./foo.png', 'C:/a /foo.png', 'C:/folder/../foo.png', '..\\file.png', 'C:/con.png',
    '//server/share/foo.png', '\\\\?\\C:\\foo.png', '\\\\.\\C:\\foo.png', 'C:/bad\0.png']) {
    assert.throws(() => windowsPath(path, true), path);
  }
});

async function fixture(t) {
  const home = await mkdtemp(join(os.homedir(), 'relay 文件 '));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const root = join(home, 'work', '项目 1');
  await mkdir(root, { recursive: true });
  return { home, root };
}

test('Windows project and generated images are scoped and cannot be replaced after publication', windows, async t => {
  const { home, root } = await fixture(t);
  const file = join(root, '图 1.PNG');
  await writeFile(file, png);
  const generated = join(home, '.codex', 'generated_images', threadId);
  await mkdir(generated, { recursive: true });
  const saved = join(generated, 'image.png');
  await writeFile(saved, png);
  assert.deepEqual(await readLocalImage({ path: saved, threadId }), png);
  await assert.rejects(readLocalImage({ path: saved, threadId: randomUUID(), projectRoot: generated }));
  assert.deepEqual(await readLocalImage({ path: file.toLowerCase(), projectRoot: root, threadId }), png);
  const registry = createImageRegistry();
  const project = async () => ({ root, cwd: root });
  const sources = messageImageSources({ type: 'agentMessage' }, { text: '![图](图%201.PNG)' });
  const view = await registry.publish({ id: threadId, turnId: 'turn', itemId: 'item', source: sources[0], project });
  const ref = registry.reference(threadId, view.url.split('/').at(-1));
  assert.deepEqual((await registry.read(ref, sources, project)).bytes, png);
  await rename(file, join(root, 'old.png'));
  await writeFile(file, png);
  assert.equal(await registry.read(ref, sources, project), undefined);
  for (const projectRoot of [home, join(home, 'work'), win32.parse(root).root]) {
    await assert.rejects(readLocalImage({ path: file, projectRoot, threadId }));
  }
});

test('Windows rejects Junctions, hard links and symbolic links inside a project', windows, async t => {
  const { home, root } = await fixture(t);
  const file = join(home, 'outside.png');
  await writeFile(file, png);
  await link(file, join(root, 'hard.png'));
  await symlink(home, join(root, 'junction'), 'junction');
  const paths = ['junction/outside.png', 'hard.png'];
  try {
    await symlink(file, join(root, 'link.png'), 'file');
    paths.push('link.png');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.diagnostic('Symbolic link creation requires Developer Mode or SeCreateSymbolicLinkPrivilege.');
  }
  for (const path of paths) await assert.rejects(readLocalImage({ path, projectRoot: root, threadId }));
});

test('Windows creates a private root, rejects inherited ACLs and never adopts Junctions', windows, async t => {
  const { home, root } = await fixture(t);
  const records = join(root, '.local', 'submissions');
  await ensureWindowsPrivateRoot(records);
  await ensureWindowsPrivateRoot(records);
  const inherited = join(root, 'inherited');
  await mkdir(inherited);
  await assert.rejects(ensureWindowsPrivateRoot(inherited));
  await assert.rejects(ensureWindowsPrivateRoot(inherited));
  const junction = join(root, 'redirect');
  await symlink(home, junction, 'junction');
  await assert.rejects(ensureWindowsPrivateRoot(join(junction, 'uploads')));
});

test('Windows saves, verifies and cleans only the originating upload in an isolated module tree', windows, async t => {
  const { root } = await fixture(t);
  // Put the default .local path under the fixture, even when the test is run in a live checkout.
  const src = join(root, 'src');
  await mkdir(src);
  for (const file of ['uploads.mjs', 'upload-validation.mjs', 'windows-files.mjs', 'attachment-text.mjs', 'local-image.mjs', 'install-root.mjs']) {
    await copyFile(new URL('../src/' + file, import.meta.url), join(src, file));
  }
  const load = name => import(pathToFileURL(join(src, name + '.mjs')).href);
  const { createUploadStore } = await load('uploads');
  const { showAttachments, withFiles } = await load('attachment-text');
  const { readLocalImage } = await load('local-image');
  const store = createUploadStore();
  const files = [new File([png], '图 (1).PNG'), new File(['hello'], '文档 1.txt')];
  const result = await store.save(threadId, clientId, files);
  const [image, document] = result.attachments;
  assert.deepEqual([image.image, document.image], [true, false]);
  assert.equal(await readFile(document.path, 'utf8'), 'hello');
  assert.deepEqual(await readLocalImage({ path: image.path, threadId, uploadClientId: clientId }), png);
  await assert.rejects(readLocalImage({ path: image.path, threadId, uploadClientId: randomUUID(), projectRoot: root }));
  await assert.rejects(readLocalImage({ path: image.path, threadId: randomUUID(), uploadClientId: clientId }));
  const entry = { kind: 'user', clientId, text: withFiles('说明', [document]) };
  await showAttachments(entry, threadId);
  assert.deepEqual(entry.files, ['文档 1.txt']);
  assert.equal(entry.text, '说明');
  await assert.rejects(store.save(threadId, clientId, files), { statusCode: 409 });
  await Promise.all([result.discard(), result.discard()]);
  await assert.rejects(readFile(image.path), { code: 'ENOENT' });
  await assert.rejects(readFile(document.path), { code: 'ENOENT' });

  const replacement = await store.save(threadId, clientId, [files[0]]);
  await rename(image.path, image.path + '.old');
  await writeFile(image.path, png);
  await assert.rejects(readLocalImage({ path: image.path, threadId, uploadClientId: clientId }));
  await assert.rejects(replacement.discard(), { statusCode: 500 });
  assert.deepEqual(await readFile(image.path), png);
});
