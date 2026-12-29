import { execFile } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const pending = new Map();

async function inspect(cwd) {
  const git = async (...args) => (await run('git', args, {
    cwd, timeout: 1500, maxBuffer: 8192, windowsHide: true
  })).stdout.trimEnd();
  const root = await git('rev-parse', '--show-toplevel');
  if (!isAbsolute(root) || /[\r\n]/.test(root)) return;
  const branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD')
    .catch(async () => 'HEAD @ ' + await git('rev-parse', '--short', 'HEAD'));
  return { name: basename(root), branch };
}

export function worktreeInfo(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return;
  if (pending.has(cwd)) return pending.get(cwd);
  if (pending.size >= 12) return;
  const result = inspect(cwd).catch(() => undefined).finally(() => pending.delete(cwd));
  pending.set(cwd, result);
  return result;
}
