import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createUploadStore, validateFiles } from '../src/uploads.mjs';

const thread = '01234567-89ab-7000-8000-000000000008';
const otherThread = '01234567-89ab-7000-8000-000000000009';
const client = '125a86d3-88ea-4b6a-a9e1-be26f5c07cad';
const otherClient = '125a86d3-88ea-4b6a-a9e1-be26f5c07cae';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+px0sAAAAASUVORK5CYII=', 'base64');
const MiB = 1024 ** 2;
const textFile = new File(['hello'], 'notes.txt');
const status = statusCode => ({ statusCode });

async function fixture(t) {
  const tmp = fileURLToPath(new URL('../.tmp/', import.meta.url));
  await mkdir(tmp, { recursive: true });
  const sandbox = await mkdtemp(join(tmp, 'uploads-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, 'uploads');
  return { sandbox, root, store: createUploadStore({ root }) };
}

test('validates names, supported extensions and inclusive attachment limits', () => {
  assert.doesNotThrow(() => validateFiles([]));
  assert.doesNotThrow(() => validateFiles([
    new File([new Uint8Array(8 * MiB)], '预览.PNG'),
    new File([new Uint8Array(12 * MiB)], '資料.zip')
  ]));
  assert.doesNotThrow(() => validateFiles([new File([new Uint8Array(16 * MiB)], 'file.ts')]));
  assert.throws(() => validateFiles(Array(7).fill(textFile)), status(413));
  assert.throws(() => validateFiles([new File([new Uint8Array(8 * MiB + 1)], 'image.gif')]), status(413));
  assert.throws(() => validateFiles([new File([new Uint8Array(16 * MiB + 1)], 'file.pdf')]), status(413));
  assert.throws(() => validateFiles([
    new File([new Uint8Array(16 * MiB)], 'large.docx'), new File([new Uint8Array(4 * MiB + 1)], 'large.pdf')
  ]), status(413));

  for (const name of ['../file.txt', '..\\file.txt', '.hidden.txt', 'link/part.txt', 'name\n.txt',
    'run`id`.txt', 'run$(id).txt', 'line%0A.txt', 'bad\u200d.txt', 'bad\u202e.txt', `${'长'.repeat(61)}.txt`]) {
    assert.throws(() => validateFiles([new File(['x'], name)]), status(400), name);
  }
  for (const name of ['picture.svg', 'movie.mp4', 'program.exe', 'file']) {
    assert.throws(() => validateFiles([new File(['x'], name)]), status(415), name);
  }
  assert.throws(() => validateFiles([new Blob(['file'])]), status(400));
});

test('writes private inert files and separates clients and threads', async (t) => {
  const { root, store } = await fixture(t);
  const bytes = Buffer.from('#!/bin/sh\nprintf test');
  const result = await store.save(thread, client, [
    new File([png], '截图 (1).PNG', { type: 'application/octet-stream' }),
    new File([bytes], 'report.sh'), new File(['duplicate name'], 'report.sh')
  ]);
  assert.deepEqual(result.attachments.map(({ name, image }) => ({ name, image })), [
    { name: '截图 (1).PNG', image: true }, { name: 'report.sh', image: false }, { name: 'report.sh', image: false }
  ]);
  const [image, script, duplicate] = result.attachments.map(file => file.path);
  assert.equal(dirname(image), join(root, thread, client));
  assert.match(basename(image), /^[\p{L}\p{N}._-]+\.png$/u);
  assert.notEqual(script, duplicate);
  assert.deepEqual(await readFile(image), png);
  assert.deepEqual(await readFile(script), bytes);
  for (const path of [root, join(root, thread), join(root, thread, client)]) {
    assert.equal((await lstat(path)).mode & 0o7777, 0o700);
  }
  for (const path of [image, script, duplicate]) {
    const stat = await lstat(path);
    assert.equal(stat.mode & 0o7777, 0o600);
    assert.equal(stat.nlink, 1);
  }
  const next = await store.save(thread, otherClient, [textFile]);
  const parallel = await store.save(otherThread, client, [textFile]);
  assert.equal(dirname(next.attachments[0].path), join(root, thread, otherClient));
  assert.equal(dirname(parallel.attachments[0].path), join(root, otherThread, client));
  await assert.rejects(store.save(thread, client, [textFile]), status(409));

  await Promise.all([result.discard(), result.discard()]);
  await assert.rejects(lstat(image), { code: 'ENOENT' });
  assert.equal(await readFile(next.attachments[0].path, 'utf8'), 'hello');
  assert.equal(await readFile(parallel.attachments[0].path, 'utf8'), 'hello');
});

test('checks image signatures, cleans a partial save, and allows reuse after cleanup', async (t) => {
  const { root, store } = await fixture(t);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00]);
  const gif = Buffer.from('GIF89a');
  const webp = Buffer.from('RIFF    WEBPVP8 ');
  const images = await store.save(otherThread, client, [
    new File([jpeg], 'picture.jpg'), new File([gif], 'picture.gif'), new File([webp], 'picture.webp')
  ]);
  assert.deepEqual(images.attachments.map(file => file.image), [true, true, true]);
  for (const file of [new File(['html'], 'image.png', { type: 'image/png' }),
    new File([png], 'image.jpeg'), new File([png], 'text.txt')]) {
    await assert.rejects(store.save(thread, client, [textFile, file]), status(415));
    await assert.rejects(lstat(join(root, thread, client)), { code: 'ENOENT' });
  }

  class UnreadableFile extends File {
    async arrayBuffer() { throw new Error('private path should not appear in a response'); }
  }

  await assert.rejects(store.save(thread, client, [textFile, new UnreadableFile(['x'], 'file.txt')]), {
    statusCode: 500, message: '暂时无法保存或清理附件。'
  });
  assert.deepEqual(await readdir(root), [otherThread]);
  await store.save(thread, client, [textFile]);
});

test('rejects unsafe IDs, symbolic links and non-private store directories', async (t) => {
  const { sandbox, root, store } = await fixture(t);
  const outside = join(sandbox, 'outside');
  await mkdir(outside, { mode: 0o700 });
  await assert.rejects(store.save('../other', client, [textFile]), status(400));
  await assert.rejects(store.save(thread, `${client}\n`, [textFile]), status(400));
  await assert.rejects(store.save(thread, '../other', [textFile]), status(400));
  await symlink(outside, root, 'dir');
  await assert.rejects(store.save(thread, client, [textFile]), status(500));
  await rm(root);
  await mkdir(root, { mode: 0o755 });
  await chmod(root, 0o755); // Ensure a restrictive umask cannot make this fixture private.
  await assert.rejects(store.save(thread, client, [textFile]), status(500));
  await rm(root, { recursive: true });
  await mkdir(root, { mode: 0o700 });
  const threadPath = join(root, thread);
  await symlink(outside, threadPath, 'dir');
  await assert.rejects(store.save(thread, client, [textFile]), status(500));
  await rm(threadPath);
  await mkdir(threadPath, { mode: 0o700 });
  await symlink(outside, join(threadPath, client), 'dir');
  await assert.rejects(store.save(thread, client, [textFile]), status(500));
  assert.deepEqual(await readdir(outside), []);
});

test('enforces persistent capacity across concurrent stores and restores capacity on discard', async (t) => {
  const { root, store } = await fixture(t);
  const prior = await store.save(thread, client, [textFile]);
  const almostFull = 1024 * MiB - textFile.size;
  await truncate(prior.attachments[0].path, almostFull);
  const secondStore = createUploadStore({ root });
  const results = await Promise.allSettled([
    secondStore.save(thread, otherClient, [textFile]), store.save(otherThread, client, [textFile])
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[1].reason.statusCode, 507);
  assert.equal((await lstat(prior.attachments[0].path)).size, almostFull);
  await results[0].value.discard();
  await store.save(otherThread, client, [textFile]);
});

test('bounds waiting saves while duplicate submissions resolve to a conflict', async (t) => {
  const { root, store } = await fixture(t);
  const pending = Array.from({ length: 8 }, () => store.save(thread, client, [textFile]));
  const outcomes = Promise.allSettled(pending);
  await assert.rejects(store.save(thread, otherClient, [textFile]), status(503));
  const [first, ...duplicates] = await outcomes;
  assert.equal(first.status, 'fulfilled');
  assert.ok(duplicates.every(outcome => outcome.status === 'rejected' && outcome.reason.statusCode === 409));
  assert.equal(await readFile(first.value.attachments[0].path, 'utf8'), 'hello');
  assert.deepEqual(await readdir(join(root, thread)), [client]);
});

test('exclusive writes and cleanup leave an unrelated preexisting file untouched', async (t) => {
  const { root, store } = await fixture(t);
  const submission = join(root, thread, client);
  const collision = join(submission, '2-collision.txt');

  class ConcurrentFile extends File {
    async arrayBuffer() {
      await writeFile(collision, 'existing content', { mode: 0o600 });
      return super.arrayBuffer();
    }
  }

  await assert.rejects(store.save(thread, client, [textFile, new ConcurrentFile(['new'], 'collision.txt')]), status(500));
  assert.equal(await readFile(collision, 'utf8'), 'existing content');
  assert.deepEqual(await readdir(submission), [basename(collision)]);
});
