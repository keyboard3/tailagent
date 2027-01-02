import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { localPath } from './install-root.mjs';

// Opt in at startup with .local/approval-trace.json containing threadId and turnId.
// The configuration's age, not process uptime, limits the observation window.
export function openApprovalTrace() {
  try {
    const path = localPath('approval-trace.json');
    const { mtimeMs, size } = statSync(path);
    if (size > 512 || mtimeMs > Date.now() || Date.now() - mtimeMs >= 600000) return;
    const target = JSON.parse(readFileSync(path, 'utf8'));
    if (![target.threadId, target.turnId].every(id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))) return;
    const file = localPath('approval-trace-' + randomBytes(8).toString('hex') + '.jsonl');
    let queue = Promise.resolve();
    return approvalTrace(target, mtimeMs + 600000, row => {
      queue = queue.then(() => appendFile(file, JSON.stringify(row) + '\n', { mode: 0o600 })).catch(() => {});
    });
  } catch { return; }
}

export function approvalTrace(target, until, write) {
  const key = randomBytes(32);
  let remaining = 256, replayUntil = 0;
  return (event, threadId, turnId, method, id) => {
    const at = Date.now();
    if (at >= until || remaining <= 0) return;
    if (threadId !== target.threadId && !(threadId == null && at < replayUntil && method)) return;
    if (event === 'resume' && turnId === target.turnId) replayUntil = at + 5000;
    const tag = typeof id === 'string' || typeof id === 'number'
      ? createHmac('sha256', key).update(JSON.stringify(id)).digest('hex').slice(0, 12) : undefined;
    remaining--;
    write({ at, event, scope: threadId == null ? 'unscoped' : turnId == null ? 'thread'
      : turnId === target.turnId ? 'turn' : 'other-turn',
      method: typeof method === 'string' && /^[a-zA-Z][a-zA-Z0-9_./-]{0,95}$/.test(method) ? method : undefined, tag });
  };
}
