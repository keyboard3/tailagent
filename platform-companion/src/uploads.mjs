import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, rmdir, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {localPath} from './install-root.mjs'
import { windowsFile, windowsPath, rememberWindowsUpload } from './windows-files.mjs';

import { UploadError, describeFiles, fileContents } from './upload-validation.mjs';
export { validateFiles } from './upload-validation.mjs';

const defaultRoot = localPath('uploads');
const MiB = 1024 ** 2;
const capacity = 1024 * MiB;
const maxPending = 8;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const statOptions = { bigint: true };
const queues = new Map();
// Use Darwin's O_NOFOLLOW_ANY in place of O_NOFOLLOW to protect parent components.
const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
const createFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;

function storageFull() {
  return new UploadError(507, '附件存储空间不足。');
}

function publicError(error) {
  if (error instanceof UploadError) return error;
  if (error?.code === 'ENOSPC' || error?.code === 'EDQUOT') return storageFull();
  return new UploadError(500, '暂时无法保存或清理附件。');
}

function normalizeId(value) {
  if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value.toLowerCase())) {
    throw new UploadError(400, '会话或请求标识无效。');
  }
  return value.toLowerCase();
}

function sameIdentity(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.birthtimeNs === after.birthtimeNs;
}

function privateEntry(stat) {
  return (stat.mode & 0o7077n) === 0n && (process.getuid === undefined || stat.uid === BigInt(process.getuid()));
}

function privateFile(stat) {
  return stat.isFile() && stat.nlink === 1n && (stat.mode & 0o100n) === 0n && privateEntry(stat);
}

async function directory(path, confidential) {
  const stat = await lstat(path, statOptions);
  if (!stat.isDirectory() || (confidential && !privateEntry(stat))) throw new Error();
  return { path, stat, confidential };
}

async function verifyDirectories(directories) {
  for (const entry of directories) {
    const current = await directory(entry.path, entry.confidential);
    if (!sameIdentity(entry.stat, current.stat)) throw new Error();
  }
}

async function rootDirectories(root) {
  const paths = [root];
  while (dirname(paths[0]) !== paths[0]) paths.unshift(dirname(paths[0]));
  const directories = [];
  for (const path of paths) {
    const confidential = path === root;
    let entry;
    try {
      entry = await directory(path, confidential);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await verifyDirectories(directories);
      try {
        await mkdir(path, { mode: 0o700 });
      } catch (mkdirError) {
        if (mkdirError.code !== 'EEXIST') throw mkdirError;
      }
      entry = await directory(path, confidential);
    }
    directories.push(entry);
  }
  return directories;
}

async function createPrivateDirectory(path, parents, mustBeNew) {
  await verifyDirectories(parents);
  let created = false;
  try {
    await mkdir(path, { mode: 0o700 });
    created = true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (mustBeNew) throw new UploadError(409, '此请求已有附件。');
  }
  return { ...(await directory(path, true)), created };
}

async function usage(root, count) {
  const windows = process.platform === 'win32';
  const verify = path => windows ? windowsFile('directory', path, root) : directory(path, true);
  let bytes = 0;
  for await (const thread of await opendir(root)) {
    if (!uuid.test(thread.name) || thread.name.length !== 36) throw new Error();
    const threadPath = join(root, thread.name);
    await verify(threadPath);
    for await (const submission of await opendir(threadPath)) {
      if (!uuid.test(submission.name) || submission.name.length !== 36) throw new Error();
      const clientPath = join(threadPath, submission.name);
      await verify(clientPath);
      for await (const file of await opendir(clientPath)) {
        if (++count > 10000) throw storageFull();
        const name = join(clientPath, file.name);
        let size;
        if (windows) {
          size = BigInt((await windowsFile('stat', name, root)).split(':')[1]);
        } else {
          const stat = await lstat(name, statOptions);
          if (!privateFile(stat)) throw new Error();
          size = stat.size;
        }
        if (size > BigInt(capacity - bytes)) throw storageFull();
        bytes += Number(size);
      }
    }
  }
  return bytes;
}

function runExclusive(root, operation, cleanup = false) {
  const queue = queues.get(root) ?? { count: 0, tail: Promise.resolve() };
  if (!cleanup && queue.count >= maxPending) {
    throw new UploadError(503, '附件上传繁忙，请稍后再试。');
  }
  queues.set(root, queue);
  queue.count += 1;
  const finished = queue.tail.then(operation).catch(error => { throw publicError(error); });
  queue.tail = finished.catch(() => {});
  return finished.finally(() => {
    if (--queue.count === 0) queues.delete(root);
  });
}

async function removeEmpty(path) {
  try {
    await rmdir(path);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error;
  }
}

async function cleanupSubmission(parents, thread, submission, written) {
  if (submission) {
    const directories = [...parents, thread, submission];
    for (const file of written) {
      await verifyDirectories(directories);
      try {
        const stat = await lstat(file.path, statOptions);
        if (file.stat && !sameIdentity(file.stat, stat)) throw new Error();
        await unlink(file.path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    await verifyDirectories(directories);
    await removeEmpty(submission.path);
  }
  if (thread?.created) {
    await verifyDirectories([...parents, thread]);
    await removeEmpty(thread.path);
  }
}

async function saveWindows(root, threadId, clientId, entries, total) {
  const thread = join(root, threadId);
  const submission = join(thread, clientId);
  const contents = await Promise.all(entries.map(({ file, size, format }) => fileContents(file, size, format)));
  const [, rootIdentity] = (await windowsFile('ensure', root, root)).split(':');
  if (total > capacity - await usage(root, entries.length)) throw storageFull();

  const written = [];
  const [created, threadIdentity] = (await windowsFile('mkdir', thread, root, rootIdentity)).split(':');
  let submissionIdentity;
  async function cleanup() {
    for (const { path, identity } of written) {
      await windowsFile('remove', path, root, identity);
      rememberWindowsUpload(path);
    }
    if (submissionIdentity) await windowsFile('rmdir', submission, root, submissionIdentity);
    if (created === 'new') {
      await windowsFile('rmdir', thread, root, threadIdentity);
    }
  }
  try {
    const [state, identity] = (await windowsFile('mkdir', submission, root, threadIdentity)).split(':');
    if (state !== 'new') throw new UploadError(409, '此请求已有附件。');
    submissionIdentity = identity;
    const attachments = [];
    for (const [i, { name, format, filename }] of entries.entries()) {
      const path = join(submission, filename);
      const id = await windowsFile('write', path, root, submissionIdentity, contents[i]);
      written.push({ path, identity: id });
      rememberWindowsUpload(path, id);
      attachments.push({ name, path, image: Boolean(format) });
    }
    for (const { path, identity } of written) await windowsFile('stat', path, root, identity);
    let discard;
    return { attachments, discard: () => discard ??= runExclusive(root, cleanup, true) };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function createUploadStore({ root = defaultRoot } = {}) {
  if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
    throw new UploadError(500, '附件存储目录配置无效。');
  }
  if (process.platform === 'win32') {
    try { root = windowsPath(root.replace(/[\\/]$/, '')); }
    catch { throw new UploadError(500, '附件存储目录配置无效。'); }
  }
  root = resolve(root);
  if (root === dirname(root)) throw new UploadError(500, '附件存储目录配置无效。');
  return {
    async save(threadId, clientId, files) {
      threadId = normalizeId(threadId);
      clientId = normalizeId(clientId);
      const entries = describeFiles(files);
      if (entries.length === 0) return { attachments: [], discard: async () => {} };
      const total = entries.reduce((sum, entry) => sum + entry.size, 0);

      if (process.platform === 'win32') {
        return runExclusive(root, () => saveWindows(root, threadId, clientId, entries, total));
      }
      return runExclusive(root, async () => {
        const parents = await rootDirectories(root);
        if (total > capacity - await usage(root, entries.length)) throw storageFull();

        let thread;
        let submission;
        const written = [];
        const attachments = [];
        try {
          thread = await createPrivateDirectory(join(root, threadId), parents, false);
          const threadDirectories = [...parents, thread];
          submission = await createPrivateDirectory(join(thread.path, clientId), threadDirectories, true);
          const directories = [...threadDirectories, submission];
          for (const { file, name, size, format, filename } of entries) {
            const bytes = await fileContents(file, size, format);

            const path = join(submission.path, filename);
            await verifyDirectories(directories);
            const handle = await open(path, createFlags, 0o600);
            const record = { path };
            written.push(record);
            try {
              record.stat = await handle.stat(statOptions);
              const named = await lstat(path, statOptions);
              if (!privateFile(record.stat) || !sameIdentity(record.stat, named)) throw new Error();
              await verifyDirectories(directories);
              await handle.writeFile(bytes);
              await handle.sync();
              const saved = await lstat(path, statOptions);
              if (!privateFile(saved) || !sameIdentity(record.stat, saved) || saved.size !== BigInt(size)) {
                throw new Error();
              }
            } finally {
              await handle.close();
            }
            attachments.push({ name, path, image: Boolean(format) });
          }
          await verifyDirectories(directories);
        } catch (error) {
          await cleanupSubmission(parents, thread, submission, written);
          throw error;
        }

        let discard;
        return {
          attachments,
          discard: () => discard ??= runExclusive(root, () => cleanupSubmission(parents, thread, submission, written), true)
        };
      });
    }
  };
}
