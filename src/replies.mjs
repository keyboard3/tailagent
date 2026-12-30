const dayMs = 24 * 60 * 60 * 1000;
const cacheMs = 1500;
const overlapMs = 2000;
const retryMs = 4000;
const parallelReads = 4;

export function createReplyFeed({ listThreads, readReply }) {
  let entries = new Map();
  let checkedAt;
  let cacheUntil = 0;
  let pending;

  async function refresh() {
    const now = Date.now();
    const earliest = now - dayMs;
    const threads = await listThreads();
    const refreshed = new Map();
    const candidates = [];
    for (const { thread, revision, imageContext } of threads) {
      const updatedAt = thread.updatedAt * 1000;
      if (updatedAt < earliest || refreshed.has(thread.id)) continue;
      const previous = entries.get(thread.id);
      const changed = !previous || previous.thread.updatedAt !== thread.updatedAt || previous.revision !== revision;
      const overlap = !changed && !previous.overlapChecked && checkedAt !== undefined &&
        updatedAt >= checkedAt - overlapMs;
      const entry = changed
        ? {
          thread, revision, overlapChecked: false,
          retryAt: previous || updatedAt >= now - retryMs ? now + retryMs : Infinity
        }
        : { ...previous, thread, overlapChecked: previous.overlapChecked || overlap };
      refreshed.set(thread.id, entry);
      const retry = entry.retryAt <= now;
      if (changed || overlap || retry) candidates.push({ entry, imageContext, retry });
    }

    // A lagging or oversized thread should leave room for the rest of the page.
    for (let offset = 0; offset < candidates.length; offset += parallelReads) {
      await Promise.all(candidates.slice(offset, offset + parallelReads).map(async ({ entry, imageContext, retry }) => {
        try {
          entry.reply = await readReply(entry.thread.id, earliest, imageContext);
          if (retry) entry.retryAt = Infinity;
        } catch {
          entry.reply = undefined;
          entry.retryAt = Date.now() + retryMs;
        }
      }));
    }
    entries = refreshed;
    checkedAt = now;
    cacheUntil = Date.now() + cacheMs;
  }

  return async function replies(details) {
    if (Date.now() >= cacheUntil) {
      pending ??= refresh().finally(() => { pending = undefined; });
      await pending;
    }
    const now = Date.now();
    const replies = [...entries.values()]
      .filter(({ reply }) => reply && reply.at >= now - dayMs)
      .map(({ thread, reply: { preview, ...reply } }) =>
        details === true ? { thread, ...reply, preview } : { thread, ...reply })
      .sort((a, b) => b.at - a.at);
    return { now, replies };
  };
}
