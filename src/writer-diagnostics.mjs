import { execFile } from 'node:child_process';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { windowsWriters } from './windows-writer-diagnostics.mjs';

const exec = promisify(execFile);
const maxHolders = 32;
const maxDepth = 12;
const validPid = pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff;
const macApps = new Map([
  ['Alma', 'Alma'],
  ['Cursor', 'Cursor'],
  ['Visual Studio Code', 'Visual Studio Code'],
  ['Windsurf', 'Windsurf'],
  ['Antigravity', 'Antigravity'],
  ['Terminal', 'Terminal'],
  ['iTerm', 'iTerm']
]);

function macApp(executable) {
  const match = /^\/(?:Applications|System\/Applications\/Utilities|Users\/[^/]+\/Applications)\/([^/]+)\.app\/Contents\/MacOS\/[^/]+$/.exec(executable);
  return macApps.get(match?.[1]);
}

async function macProcesses(run, uid) {
  const { stdout, stderr } = await run('/bin/ps', ['-ww', '-axo', 'pid=,ppid=,uid=,lstart=,comm='], {
    timeout: 1200, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' }
  });
  if (stderr) throw new Error('Process snapshot unavailable');
  const rows = new Map();
  for (const line of stdout.trim().split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.+)$/.exec(line);
    if (!match || Number(match[3]) !== uid) continue;
    const pid = Number(match[1]);
    if (rows.has(pid)) throw new Error('Ambiguous PID');
    rows.set(pid, { parent: Number(match[2]), start: match[4], executable: match[5] });
  }
  return rows;
}

async function macWriters(pids, scope, run, uid) {
  const first = await macProcesses(run, uid);
  const second = await macProcesses(run, uid);
  const results = new Map();
  for (const pid of pids) {
    let current = pid;
    let childTime = Infinity;
    for (let depth = 0; depth < maxDepth && current > 1; depth++) {
      const row = first.get(current);
      const next = second.get(current);
      if (!row || !next || row.start !== next.start || row.parent !== next.parent ||
          row.executable !== next.executable) break;
      const time = Date.parse(row.start);
      if (!Number.isFinite(time) || time > childTime) break;
      if (current === pid) {
        if ((pid === scope?.serverPid && row.start === scope.serverStart) ||
            (pid === scope?.daemonPid && row.start === scope.daemonStart)) {
          results.set(pid, { desktop: true });
          break;
        }
        results.set(pid, {});
      }
      const app = macApp(row.executable);
      if (app) {
        results.set(pid, { app });
        break;
      }
      childTime = time;
      current = row.parent;
    }
  }
  return results;
}

// IDs are for internal history lookup only. A descriptor is evidence of
// occupancy, regardless of whether the owner's last turn has ended.
export async function writerDiagnostics({ platform, held, scope, instance }, {
  run = exec, uid, windows = windowsWriters
} = {}) {
  const unknown = ids => ({ kind: 'unknown', locks: ids.length, ids });
  const byPid = new Map();
  const fallback = () => [unknown([...held.keys()])];
  for (const [id, owners] of held) {
    if (!Array.isArray(owners) || !owners.length || owners.length > maxHolders) return fallback();
    for (const pid of new Set(owners)) {
      if (!validPid(pid)) return fallback();
      if (!byPid.has(pid)) byPid.set(pid, []);
      byPid.get(pid).push(id);
      if (byPid.size > maxHolders) return fallback();
    }
  }
  if (!byPid.size) return [];
  const pids = [...byPid.keys()];
  try {
    const writers = platform === 'darwin' ? await macWriters(pids, scope, run, uid ?? userInfo().uid)
      : platform === 'win32' ? await windows(pids, instance, run) : new Map();
    const results = [];
    const missing = new Set();
    for (const [pid, ids] of byPid) {
      const writer = writers.get(pid);
      if (!writer) {
        for (const id of ids) missing.add(id);
      } else if (!writer.desktop) {
        results.push(writer.app
          ? { kind: 'app', pid, app: writer.app, locks: ids.length, ids }
          : { ...unknown(ids), pid });
      }
    }
    if (missing.size) results.push(unknown([...missing]));
    return results;
  } catch {
    return fallback();
  }
}
