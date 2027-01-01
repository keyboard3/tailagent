import { uploadsRoot, isUploadedPath } from './attachment-text.mjs';
import { localPath } from './install-root.mjs';
import { constants } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { windowsPath, readWindowsFile } from './windows-files.mjs';
import { lstat, open, realpath } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, extname, isAbsolute, normalize, resolve, sep } from 'node:path';
import { isUtf8 } from 'node:buffer';

const maxImageBytes = 12 * 1024 * 1024;
const maxPreviewBytes = 8 * 1024 * 1024;
const previewsRoot = localPath('previews');
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const threadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const homeCollections = new Set([
  'applications', 'code', 'desktop', 'documents', 'downloads', 'library', 'movies',
  'music', 'pictures', 'projects', 'public', 'repos', 'work', 'workspace', 'workspaces'
]);
const statOptions = { bigint: true };

// Darwin's <sys/fcntl.h> defines O_NOFOLLOW_ANY, which Node 20 does not expose.
const noFollowAny = 0x20000000;

let clipboardDirectory;

export function clipboardFile(path) {
  if (process.platform !== 'darwin' || typeof path !== 'string' || !path.endsWith('.png')) return;
  const file = path.startsWith('/var/') ? '/private' + path : path;
  if (!/^\/private\/var\/folders\/[\w-]{2}\/[\w-]+\/T\/codex-clipboard-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/i.test(file)) return;
  if (clipboardDirectory === undefined) {
    try {
      const temp = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {
        encoding: 'utf8', timeout: 1000
      }).trimEnd().replace(/\/$/, '');
      clipboardDirectory = temp.startsWith('/var/') ? '/private' + temp : temp;
    } catch {
      clipboardDirectory = null;
    }
  }
  if (dirname(file) === clipboardDirectory) return file;
}

export async function readClipboardImage(path) {
  const file = clipboardFile(path);
  if (!file) throw new Error();
  return readMacImage(file, false, true);
}

function contains(root, path) {
  return path.startsWith(root + sep);
}

function validPath(path) {
  return typeof path === 'string' && path.length > 0
    && !path.includes('\0') && !path.split(sep).includes('..');
}

function eligibleProjectRoot(root, home) {
  if (!validPath(root) || !isAbsolute(root)) return undefined;
  root = resolve(root);
  const parts = root.split(sep).filter(Boolean);
  if (parts.length < 3 || parts[0] === 'System' || root === home || contains(root, home)) {
    return undefined;
  }
  if (contains(home, root)) {
    const [name, ...nested] = root.slice(home.length + 1).split(sep);
    if (name.startsWith('.') || (nested.length === 0 && homeCollections.has(name.toLowerCase()))) {
      return undefined;
    }
  }
  return root;
}

function sameIdentity(before, after) {
  return before.dev === after.dev && before.ino === after.ino
    && before.birthtimeNs === after.birthtimeNs;
}

function sameFile(before, after) {
  return sameIdentity(before, after) && before.size === after.size
    && before.ctimeNs === after.ctimeNs && before.mtimeNs === after.mtimeNs;
}

function eligibleFile(stat, limit = maxImageBytes) {
  return stat.isFile() && stat.nlink === 1n && stat.size <= BigInt(limit);
}

function previewPath(threadId, path) {
  if (typeof threadId !== 'string' || !threadIdPattern.test(threadId) ||
      !validPath(path) || !path.isWellFormed() || path.length > 4096 ||
      /[\x00-\x1f\x7f]/.test(path) || !imageExtensions.has(extname(path).toLowerCase())) {
    throw new Error();
  }
  const file = process.platform === 'win32' ? windowsPath(path) : path;
  const root = resolve(previewsRoot, threadId.toLowerCase());
  if (dirname(file) !== root || resolve(file) !== file) throw new Error();
  return file;
}

// Open each component without traversing even an intermediate symlink.
async function previewStat(path, directory = false) {
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | noFollowAny;
  const handle = await open(path, directory ? flags | constants.O_DIRECTORY : flags);
  try {
    return await handle.stat(statOptions);
  } finally {
    await handle.close();
  }
}

// Discovery only checks metadata. A later fetch must authorize and validate again.
export async function hasAssistantImage(threadId, path) {
  const file = previewPath(threadId, path);
  if (process.platform === 'win32') {
    const size = await readWindowsFile(file, '', false);
    return size > 0 && size <= maxPreviewBytes;
  }
  if (process.platform !== 'darwin') return false;
  const stat = await previewStat(file);
  return stat.size > 0n && eligibleFile(stat, maxPreviewBytes);
}

async function snapshotDirectories(path, statPath) {
  const directories = [];
  for (let current = dirname(path); ; current = dirname(current)) {
    directories.unshift(current);
    if (current === sep) break;
  }
  const snapshot = [];
  for (const directory of directories) {
    const stat = await statPath(directory, true);
    if (!stat.isDirectory()) throw new Error();
    snapshot.push([directory, stat]);
  }
  return snapshot;
}

async function verifyFile(handle, path, before, directories, statPath) {
  const opened = await handle.stat(statOptions);
  const named = await statPath(path);
  if (!eligibleFile(opened) || !eligibleFile(named)
    || !sameFile(before, opened) || !sameFile(opened, named)) {
    throw new Error();
  }
  for (const [directory, snapshot] of directories) {
    const current = await statPath(directory, true);
    if (!current.isDirectory() || !sameIdentity(snapshot, current)) throw new Error();
  }
}

export async function readWindowsImage({ path, threadId, projectRoot, uploadClientId }) {
  if (typeof threadId !== 'string' || !threadIdPattern.test(threadId) ||
      !imageExtensions.has(extname(path).toLowerCase())) throw new Error();
  const home = windowsPath(os.homedir());
  const generated = resolve(home, '.codex', 'generated_images');
  const requested = windowsPath(path, true);
  const file = isAbsolute(requested) ? requested : resolve(windowsPath(projectRoot), requested);
  if (contains(previewsRoot.toLowerCase(), file.toLowerCase())) throw new Error();
  if (isAbsolute(requested) && isUploadedPath(file, threadId, uploadClientId)) {
    return readWindowsFile(file, uploadsRoot, true);
  }
  const lower = file.toLowerCase();
  if (contains(uploadsRoot.toLowerCase(), lower)) throw new Error();
  if (contains(generated.toLowerCase(), lower)) {
    if (!isAbsolute(requested) || !contains(resolve(generated, threadId).toLowerCase(), lower)) throw new Error();
  } else {
    const root = eligibleProjectRoot(windowsPath(projectRoot).toLowerCase(), home.toLowerCase());
    if (!root || !contains(root, lower) || /^[a-z]:\\(?:windows|program files(?: \(x86\))?|programdata)\\/i.test(root)) {
      throw new Error();
    }
  }
  return readWindowsFile(file, '', true);
}

// An uploaded patch must never resolve via a project or generated image root.
export async function readUploadedDiff({ path, threadId, uploadClientId }) {
  if (!isUploadedPath(path, threadId, uploadClientId) ||
      !/^[1-6]-[^\\/:\x00-\x1f]+\.(diff|patch)$/.test(basename(path))) throw new Error();
  let bytes;
  if (process.platform === 'win32') {
    bytes = (await readWindowsFile(windowsPath(path), uploadsRoot, true)).bytes;
  } else if (process.platform === 'darwin') {
    bytes = (await readMacImage(path, false, true)).bytes;
  }
  if (!bytes?.length || bytes.length > 1024 * 1024 || bytes.includes(0) || !isUtf8(bytes)) throw new Error();
  return bytes;
}

export async function readLocalImage({ path, threadId, projectRoot, uploadClientId, assistant = false } = {}) {
  try {
    if (assistant === true) {
      path = previewPath(threadId, path);
      if (process.platform === 'win32') {
        if (!await hasAssistantImage(threadId, path)) throw new Error();
        const { bytes } = await readWindowsFile(path, '', true);
        if (!bytes.length || bytes.length > maxPreviewBytes) throw new Error();
        return bytes;
      }
      if (process.platform !== 'darwin') throw new Error();
      return await readMacImage(path, true);
    }
    if (process.platform === 'win32') {
      return (await readWindowsImage({ path, threadId, projectRoot, uploadClientId })).bytes;
    }
    if (process.platform !== 'darwin' || !validPath(path) || path.endsWith(sep)
      || !imageExtensions.has(extname(path).toLowerCase())
      || typeof threadId !== 'string' || threadId.length !== 36 || !threadIdPattern.test(threadId)) {
      throw new Error();
    }

    const home = await realpath(os.homedir());
    const generatedRoot = resolve(home, '.codex', 'generated_images', threadId.toLowerCase());
    const absolute = isAbsolute(path);
    const requested = normalize(path);
    const root = absolute && isUploadedPath(requested, threadId, uploadClientId)
      ? resolve(uploadsRoot, threadId, uploadClientId)
      : absolute && contains(generatedRoot, requested)
      ? generatedRoot
      : eligibleProjectRoot(projectRoot, home);
    if (!root || await realpath(root) !== root) throw new Error();

    const file = resolve(root, requested);
    if (!contains(root, file)) throw new Error();
    if (contains(previewsRoot.toLowerCase(), file.toLowerCase())) throw new Error();
    // Access to uploads is never implied by a parent project registration.
    if (contains(uploadsRoot.toLowerCase(), file.toLowerCase()) &&
        !isUploadedPath(file, threadId, uploadClientId)) throw new Error();
    return await readMacImage(file, false);
  } catch {
    throw new Error('无法读取此会话引用的本地图片。');
  }
}

export async function readPreviewFile(file) {
  if (process.platform === 'win32') return (await readWindowsFile(file, '', true)).bytes;
  if (process.platform !== 'darwin') throw new Error();
  return readMacImage(file, true);
}

async function readMacImage(file, assistant, clipboard = false) {
  const statPath = assistant || clipboard ? previewStat : path => lstat(path, statOptions);
  const directories = await snapshotDirectories(file, statPath);
  const before = await statPath(file);
  if (clipboard) {
    const parent = directories.at(-1)[1];
    const uid = BigInt(process.getuid());
    if (parent.uid !== uid || (parent.mode & 0o077n) ||
        before.uid !== uid || (before.mode & 0o077n) || !before.size) throw new Error();
  }
  if (!eligibleFile(before, assistant ? maxPreviewBytes : maxImageBytes) ||
      (assistant && !before.size)) throw new Error();

  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | noFollowAny);
  try {
    await verifyFile(handle, file, before, directories, statPath);
    const contents = Buffer.allocUnsafe(Number(before.size));
    for (let offset = 0; offset < contents.length;) {
      const { bytesRead } = await handle.read(contents, offset, contents.length - offset, offset);
      if (bytesRead === 0) throw new Error();
      offset += bytesRead;
    }
    await verifyFile(handle, file, before, directories, statPath);
    if (clipboard) {
      const identity = [before.dev, before.ino, before.birthtimeNs, before.ctimeNs].join(':');
      return { bytes: contents, identity };
    }
    return contents;
  } finally {
    await handle.close();
  }
}
