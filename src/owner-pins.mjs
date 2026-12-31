import { setTimeout as delay } from 'node:timers/promises';

// codex-rs/state/src/lib.rs PINNED_THREAD_SECTION_ID
export const pinnedSection = '01984de2-8f74-7c91-a3b2-5c5e937cf318';
const rowLimit = 100;

function pinState(row) {
  if (row?.section === null) return false;
  if (row?.section?.id === pinnedSection) return true;
}

function sectionPosition(row) {
  return Number.isFinite(row.section.position) ? row.section.position : Number.MAX_VALUE;
}

export function orderedRows(rows, { limit = true } = {}) {
  const seen = new Set();
  const pinned = [];
  const recent = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    (pinState(row) === true ? pinned : recent).push(row);
  }
  pinned.sort((a, b) => sectionPosition(a) - sectionPosition(b));
  return limit ? [...pinned.slice(0, rowLimit), ...recent.slice(0, rowLimit)] : [...pinned, ...recent];
}

function conflict(publicMessage) {
  return Object.assign(new Error(publicMessage), { publicMessage, statusCode: 409 });
}

export async function moveAndConfirmPin({ client, id, pinned, authorize, rowFor, beforeThreadId, orderMatches }) {
  try {
    await client.request('thread/section/move', { threadId: id, sectionId: pinned ? pinnedSection : null,
      ...(beforeThreadId !== undefined && { beforeThreadId }) });
  } catch (error) {
    if (error?.dispatched === false && error.statusCode) throw error;
    if (error?.dispatched === false || error?.rpcCode === -32601) {
      throw Object.assign(conflict('当前官方服务无法更新置顶。'), { statusCode: 503 });
    }
    if ([-32600, -32602].includes(error?.rpcCode)) {
      throw conflict('官方服务拒绝更新置顶，请检查会话后再试。');
    }
    // A lost response may follow a successful move. Never replay the write.
  }
  for (const wait of [0, 100, 300]) {
    if (wait) await delay(wait);
    await authorize?.();
    if (beforeThreadId !== undefined) {
      const matches = await orderMatches().catch(() => false);
      await authorize?.();
      if (matches) return { state: 'confirmed', pinned };
      continue;
    }
    const row = await rowFor(id).catch(() => null);
    await authorize?.();
    if (row?.id !== id || row.attachedToThreadId != null || pinState(row) === undefined) break;
    if (pinState(row) === pinned) return { state: 'confirmed', pinned };
    // The state DB can still show the previous section immediately after a move.
  }
  return { state: 'unknown', pinned, message: '暂未确认置顶结果，请刷新会话列表核对。' };
}

export async function setOwnerPin({ client, id, pinned, authorize, rowFor, host, loaded, active, webAllowed }) {
  if (typeof pinned !== 'boolean') throw conflict('置顶状态无效。');
  await authorize();
  const row = await rowFor(id);
  const current = pinState(row);
  if (row?.id !== id || row.attachedToThreadId != null || current === undefined) {
    throw conflict('无法确认会话分组，或会话已属于其他分组。');
  }
  if (active.has(id)) throw conflict('会话仍在执行，请等待本轮结束。');

  let running;
  let owners;
  try {
    running = webAllowed ? !(await webAllowed()) : host.running ? await host.running() : (await host.inspect()).running;
    if (running === false) owners = await host.owners(id);
  } catch {
    throw conflict('无法确认当前会话允许更新置顶。');
  }
  if (running !== false) throw conflict('电脑端可能已打开，请先确认控制权。');
  const ownsThread = loaded.has(id);
  const status = row.status?.type;
  const eligible = Array.isArray(owners) && (ownsThread
    ? Number.isSafeInteger(client.pid) && client.pid > 0 && owners.length === 1 && owners[0] === client.pid &&
      ['idle', 'notLoaded'].includes(status)
    : owners.length === 0 && status === 'notLoaded');
  if (!eligible) throw conflict('无法确认当前会话允许更新置顶。');
  await authorize();
  if (active.has(id) || loaded.has(id) !== ownsThread) throw conflict('会话的控制权已变化，请刷新。');
  if (current === pinned) return { state: 'confirmed', pinned };

  return moveAndConfirmPin({ client, id, pinned, authorize, rowFor });
}
