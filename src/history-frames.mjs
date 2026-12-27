// One baseline per live thread. A new connection always receives a full page.
const frame = json => 'data: ' + json + '\n\n';

export function createHistoryFrames() {
  let revision = 0;
  let full = null;
  let latest = null;
  let patch = null;
  let previousTurns = [];

  function current(delta) {
    if (!delta || !full) return full;
    // Prefix the revision without copying the whole object through JSON again.
    latest ??= full.replace(/^data: \{/, 'data: {"revision":' + revision + ',');
    return latest;
  }

  function update(page) {
    const next = frame(JSON.stringify(page));
    if (full === next) return false;
    const baseRevision = revision++;
    full = next;
    latest = null;
    patch = null;
    const turns = Array.isArray(page.turns) ? page.turns : [];
    // Pages slide as turns arrive. Compare immutable wire values, not object references.
    const encoded = turns.map(turn => JSON.stringify(turn));
    const offset = encoded.length ? previousTurns.indexOf(encoded[0]) : -1;
    if (offset >= 0) {
      let keep = 1;
      while (keep < encoded.length && previousTurns[keep + offset] === encoded[keep]) keep++;
      const delta = frame(JSON.stringify({ ...page, revision, baseRevision, offset, keep, turns: turns.slice(keep) }));
      if (delta.length < full.length) patch = delta;
    }
    previousTurns = encoded;
    return true;
  }

  return { update, current, next: delta => delta && patch ? patch : current(delta) };
}
