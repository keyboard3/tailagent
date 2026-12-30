export function contextUsage(used, size) {
  if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(size) && size > 0) return { used, size };
  return null;
}

// Use notifications only for the matching head turn. A compaction invalidates
// its preceding measurement until Codex publishes the next one.
export function createContextUsage() {
  const latest = new Map();
  return {
    receive(method, p) {
      if (method === 'thread/closed') return latest.delete(p.threadId);
      const measurement = method === 'thread/tokenUsage/updated';
      const compacted = method === 'thread/compacted' ||
        (method === 'item/started' || method === 'item/completed') && p.item?.type === 'contextCompaction';
      if ((!measurement && !compacted) || typeof p.turnId !== 'string' || !p.turnId) return false;
      const value = measurement ? contextUsage(p.tokenUsage?.last?.totalTokens, p.tokenUsage?.modelContextWindow) : null;
      latest.delete(p.threadId);
      if (latest.size >= 256) latest.delete(latest.keys().next().value);
      latest.set(p.threadId, { turnId: p.turnId, value });
      return true;
    },
    get(threadId, turnId) {
      const entry = latest.get(threadId);
      if (entry && entry.turnId === turnId) return entry.value;
    },
    forget(threadId) { latest.delete(threadId); },
    clear() { latest.clear(); }
  };
}
