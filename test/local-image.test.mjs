import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, open, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readLocalImage } from '../src/local-image.mjs';

const threadId = '01234567-89ab-7000-8000-000000000008';
const otherThread = '01234567-89ab-7000-8000-000000000009';
const payload = Buffer.from('image fixture');
const maxImageBytes = 12 * 1024 * 1024;
const denied = /无法读取此会话引用的本地图片/;
const macOS = { skip: process.platform !== 'darwin' };

async function fixture(t) {
  const fixtures = fileURLToPath(new URL('../.tmp/', import.meta.url));
  await mkdir(fixtures, { recursive: true });
  const sandbox = await mkdtemp(join(fixtures, 'local-image-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, 'home');
  const projectRoot = join(home, 'work', 'project');
  const generated = join(home, '.codex', 'generated_images');
  await mkdir(join(projectRoot, 'screenshots'), { recursive: true });
  await mkdir(join(generated, threadId), { recursive: true });
  await mkdir(join(generated, otherThread));
  t.mock.method(os, 'homedir', () => home);
  return { home, projectRoot, generated };
}

test('reads an explicitly referenced project image or an image generated in this thread', macOS, async (t) => {
  const { projectRoot, generated } = await fixture(t);
  const projectImage = join(projectRoot, 'screenshots', 'capture.PNG');
  const generatedImage = join(generated, threadId, 'image.webp');
  await writeFile(projectImage, payload);
  await writeFile(generatedImage, payload);

  for (const path of ['screenshots/capture.PNG', './screenshots/capture.PNG', projectImage]) {
    assert.deepEqual(await readLocalImage({ path, projectRoot, threadId }), payload);
  }
  assert.deepEqual(await readLocalImage({ path: generatedImage, projectRoot: null, threadId }), payload);
});

test('denies unregistered paths, parent traversal, broad roots and images from another thread', macOS, async (t) => {
  const { home, projectRoot, generated } = await fixture(t);
  const projectImage = join(projectRoot, 'capture.png');
  const outside = join(home, 'capture.png');
  const otherImage = join(generated, otherThread, 'image.webp');
  await writeFile(projectImage, payload);
  await writeFile(outside, payload);
  await writeFile(otherImage, payload);

  for (const options of [
    { path: projectImage, projectRoot: null },
    { path: 'capture.png', projectRoot: null },
    { path: outside, projectRoot },
    { path: 'screenshots/../capture.png', projectRoot },
    { path: '/Users/capture.png', projectRoot: '/' },
    { path: outside, projectRoot: home },
    { path: projectImage, projectRoot: join(home, 'work') },
    { path: otherImage, projectRoot: join(generated, otherThread) },
    { path: otherImage, projectRoot },
    { path: projectImage, projectRoot, threadId: '../thread' }
  ]) {
    await assert.rejects(readLocalImage({ threadId, ...options }), denied);
  }
});

test('denies symbolic links, hard links and non-regular files', macOS, async (t) => {
  const { home, projectRoot } = await fixture(t);
  const outside = join(home, 'capture.png');
  await writeFile(outside, payload);
  await symlink(outside, join(projectRoot, 'file-link.png'));
  await symlink(home, join(projectRoot, 'dir-link'));
  await link(outside, join(projectRoot, 'hard-link.png'));
  await mkdir(join(projectRoot, 'directory.png'));
  const linkedRoot = join(home, 'work', 'linked-project');
  await symlink(projectRoot, linkedRoot);
  await writeFile(join(projectRoot, 'capture.png'), payload);

  for (const path of ['file-link.png', 'dir-link/capture.png', 'hard-link.png', 'directory.png']) {
    await assert.rejects(readLocalImage({ path, projectRoot, threadId }), denied);
  }
  await assert.rejects(readLocalImage({ path: 'capture.png', projectRoot: linkedRoot, threadId }), denied);
});

test('enforces image extensions and the inclusive size limit', macOS, async (t) => {
  const { projectRoot } = await fixture(t);
  const path = join(projectRoot, 'capture.jpg');
  await writeFile(path, payload);
  await writeFile(join(projectRoot, 'vector.svg'), payload);
  await truncate(path, maxImageBytes);
  assert.equal((await readLocalImage({ path, projectRoot, threadId })).length, maxImageBytes);
  await truncate(path, maxImageBytes + 1);
  await assert.rejects(readLocalImage({ path, projectRoot, threadId }), denied);
  await assert.rejects(readLocalImage({ path: 'vector.svg', projectRoot, threadId }), denied);
});

test('reads an image while unrelated entries in the same directory change', macOS, async (t) => {
  const { projectRoot } = await fixture(t);
  const path = join(projectRoot, 'capture.png');
  await writeFile(path, payload);
  const probe = await open(path);
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const originalStat = prototype.stat;
  let checks = 0;
  t.mock.method(prototype, 'stat', async function (...args) {
    const stat = await originalStat.apply(this, args);
    await writeFile(join(projectRoot, `unrelated-${++checks}.txt`), 'concurrent update');
    return stat;
  });

  assert.deepEqual(await readLocalImage({ path, projectRoot, threadId }), payload);
  assert.equal(checks, 2);
});

test('rejects a directory replacement before reading from the opened descriptor', macOS, async (t) => {
  const { projectRoot } = await fixture(t);
  const directory = join(projectRoot, 'screenshots');
  const path = join(directory, 'capture.png');
  await writeFile(path, payload);
  const probe = await open(path);
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const originalStat = prototype.stat;
  t.mock.method(prototype, 'stat', async function (...args) {
    const stat = await originalStat.apply(this, args);
    await rename(directory, join(projectRoot, 'old-screenshots'));
    await mkdir(directory);
    await writeFile(path, payload);
    return stat;
  });
  const read = t.mock.method(prototype, 'read');
  await assert.rejects(readLocalImage({ path, projectRoot, threadId }), denied);
  assert.equal(read.mock.callCount(), 0);
});
