const cacheMs = 15_000;
const terminalCacheMs = 60_000;
const updateOverlapMs = 2_000;
const parallelReads = 2;
const terminalStatuses = new Set(['completed', 'failed', 'interrupted']);

export function activeStatus(flags) {
  if (!Array.isArray(flags)) return 'running';
  const answer = flags.includes('waitingOnUserInput');
  const approval = flags.includes('waitingOnApproval');
  if (answer && approval) return 'waitingBoth';
  if (answer) return 'waitingAnswer';
  if (approval) return 'waitingApproval';
  return 'running';
}

export function createTaskFeed({ listThreads, readTurn }) {
  let entries = new Map();
  let snapshot;
  let pending;

  async function refresh() {
    const threads = await listThreads();
    const refreshed = new Map();
    const candidates = [];
    const now = Date.now();
    for (const { thread, runtime, revision, observedAt } of threads) {
      const type = runtime?.type;
      const task = { thread, status: type === 'active' ? activeStatus(runtime.activeFlags) : 'unknown', observedAt };
      const entry = { task, type, revision, validUntil: 0 };
      refreshed.set(thread.id, entry);
      if (type !== 'idle' && type !== 'notLoaded') continue;

      const previous = entries.get(thread.id);
      if (previous?.validUntil > now && previous.type === type && previous.revision === revision &&
          previous.task.thread.updatedAt === thread.updatedAt) {
        entry.task = { ...previous.task, thread };
        entry.validUntil = previous.validUntil;
      } else {
        candidates.push(entry);
      }
    }

    const remaining = candidates.values();
    await Promise.all(Array.from({ length: parallelReads }, async () => {
      for (const entry of remaining) {
        const turn = await readTurn(entry.task.thread.id).catch(() => undefined);
        // A cached turn keeps its original observation time across list refreshes.
        entry.task.observedAt = Date.now();
        if (!turn || !terminalStatuses.has(turn.status)) continue;
        if (!turn.silent) {
          entry.task.status = turn.status;
          entry.task.turnId = turn.id;
        }
        // A writer in another process can still be active when this daemon
        // reports a reconstructed turn as interrupted. Recheck the next refresh.
        if (turn.status !== 'interrupted' && entry.task.thread.updatedAt * 1000 < now - updateOverlapMs) {
          entry.validUntil = Date.now() + terminalCacheMs;
        }
      }
    }));
    entries = refreshed;
    snapshot = { now: Date.now(), tasks: [...entries.values()].map(({ task }) => task) };
  }

  return async function tasks() {
    if (!snapshot || Date.now() >= snapshot.now + cacheMs) {
      pending ??= refresh().finally(() => { pending = undefined; });
      await pending;
    }
    return snapshot;
  };
}
