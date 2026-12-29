import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const diffLimit = 512 * 1024;
const busy = new Set();

async function git(cwd, args, maxBuffer = 4 * 1024 * 1024) {
  const flags = ['--no-optional-locks', '--no-literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'color.ui=false', '-c', 'core.quotePath=true', '-c', 'diff.suppressBlankEmpty=false'];
  try {
    return (await run('git', [...flags, ...args], { cwd, timeout: 5000, maxBuffer, windowsHide: true })).stdout;
  } catch (error) {
    // git diff --no-index uses exit code 1 for a successful comparison with changes.
    if (args[args.indexOf('--') - 1] === '--no-index' && error.code === 1 && !error.stderr) return error.stdout;
    throw error;
  }
}

function parseStatus(root, raw) {
  const parts = raw.split('\0');
  const files = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const xy = parts[i].slice(0, 2);
    const path = parts[i].slice(3);
    const from = /[RC]/.test(xy) ? parts[++i] : undefined;
    const conflict = /U|AA|DD/.test(xy);
    const add = (staged, status, oldPath) => {
      const key = createHash('sha256').update(JSON.stringify([root, path, staged, status, oldPath])).digest('base64url');
      files.push({ key, path, staged, status, from: oldPath });
    };
    if (conflict) add(false, 'U');
    else if (xy === '??') add(false, '?');
    else {
      if (xy[0] !== ' ') add(true, xy[0], from);
      if (xy[1] !== ' ') add(false, xy[1]);
    }
  }
  return files;
}

// A full-context unified hunk contains both versions, including the EOF markers.
// This keeps Git's index, filters and symlink handling identical to the mobile view.
function versions(patch) {
  const lines = patch.split('\n');
  const start = lines.findIndex(line => line.startsWith('@@ '));
  if (start < 0) return { patch }; // mode-only change, empty file or pure rename
  let original = '', modified = '', last = '';
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('@@ ')) return { patch };
    if (line.startsWith('\\')) {
      if (last !== '+') original = original.slice(0, -1);
      if (last !== '-') modified = modified.slice(0, -1);
    } else if (line) {
      last = line[0];
      if (last !== '+') original += line.slice(1) + '\n';
      if (last !== '-') modified += line.slice(1) + '\n';
    }
  }
  return { original, modified };
}

async function preview(root, file, full) {
  const { staged, path, from, status } = file;
  if (status === 'U') return { notice: '此文件存在合并冲突，请在电脑上查看。' };
  const args = ['diff', '--submodule=short', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', full ? '--unified=1000000' : '--unified=3'];
  if (status === '?') {
    const target = join(root, path);
    const parent = relative(await realpath(root), await realpath(dirname(target)));
    if (isAbsolute(parent) || parent.split(/[\\/]/).includes('..') || !(await lstat(target)).isFile())
      return { notice: '不预览链接或特殊文件。' };
    args.push('--no-index', '--', '/dev/null', path);
  } else {
    if (staged) args.push('--cached');
    // Even literal Git pathspecs match descendants when a file becomes a directory.
    // A rename into its own former path must still include both endpoints.
    const paths = from ? [from, path] : [path];
    if (from) args.push('--find-renames', '--diff-filter=' + status);
    else args.push('--no-renames');
    args.push('--');
    for (const name of paths) {
      args.push(':(top,literal)' + name);
      // Git treats a gitlink (mode 160000) as matching "name/" too.
      // Exclude descendants only, keeping both the gitlink and regular files.
      if (!paths.some(other => other.startsWith(name + '/'))) {
        const escaped = name.replace(/[\\*?\[\]]/g, '\\$&');
        args.push(':(top,exclude,glob)' + escaped + '/**');
      }
    }
  }
  try {
    const patch = await git(root, args, diffLimit);
    if (!patch) return { notice: '此变更已更新，请刷新列表。' };
    if (patch.includes('\uFFFD')) return { notice: '文件编码不支持文本预览。' };
    if (/^Binary files /m.test(patch)) return { notice: '二进制文件不支持文本预览。' };
    if (full) {
      if (patch.split('\n').length > 20000) return preview(root, file, false);
      return versions(patch);
    }
    if (patch.split('\n').length > 5000) return { notice: '差异行数过多，请在电脑上查看。' };
    return { patch };
  } catch (error) {
    if (full && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return preview(root, file, false);
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { notice: '差异超过 512 KB，请在电脑上查看。' };
    throw error;
  }
}

export async function worktreeChanges(cwd, key = null, countOnly = false, full = false) {
  if (!cwd || !isAbsolute(cwd) || busy.size >= 6) throw Error('unavailable');
  const task = Symbol();
  busy.add(task);
  try {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '');
    if (!isAbsolute(root)) throw Error('invalid root');
    const raw = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--renames']);
    if (raw.includes('\uFFFD')) throw Error('unsupported filename');
    if (raw.split('\0', 10002).length > 10001) throw Error('too many paths');
    const files = parseStatus(root, raw);
    if (key !== null) {
      // Resolve against a fresh status, never a path supplied by the browser.
      const file = files.find(item => item.key === key);
      return file ? await preview(root, file, full) : { notice: '文件状态已变化，请刷新列表。' };
    }
    const count = new Set(files.map(item => item.path)).size;
    return countOnly ? { count } : { count, files };
  } finally {
    busy.delete(task);
  }
}
