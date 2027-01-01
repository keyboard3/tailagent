import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile, access, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { hashProjectKey } from './shared-display.mjs';
import { fillSharedTitles } from './shared-titles.mjs';
import { validateFiles } from './uploads.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url');
const rejected = { state: 'rejected', message: '未创建会话，请重新确认项目和设置。' };
const unknown = { state: 'unknown', message: '操作结果待核对，请刷新会话。' };
const pendingPrefix = 'shared-pending-';

export async function hasPendingShared(records) {
  try {
    return (await readdir(records)).some(name => name.startsWith(pendingPrefix));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function requireState(value, message, statusCode = 409) {
  if (!value) throw Object.assign(new Error(message), { statusCode, publicMessage: message });
}

function requestView({ key, questions, kind, title, detail, canAccept, desktopOnly, cancelOnly, elicitation }) {
  return {
    id: key, kind: kind ?? (questions ? 'question' : 'approval'), title, detail: detail ?? '',
    canAccept: !desktopOnly && canAccept, desktopOnly, cancelOnly, elicitation,
    questions: questions?.map(q => ({
      id: q.id, question: q.question, other: q.isOther, options: q.options
    }))
  };
}

export function createSharedWorkspace({ gateway, records, platform = process.platform }) {
  const shared = gateway.shared;
  // A single durable cutover for all viewers, including those who log in later.
  // Exclusive creation leaves the timestamp unchanged across service restarts.
  if (shared.startPinUnread) {
    const marker = join(records, 'pin-unread-since');
    const since = (async () => {
      await mkdir(records, { recursive: true, mode: 0o700 });
      await writeFile(marker, '', { flag: 'wx', mode: 0o600 }).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      const stat = await lstat(marker);
      return stat.isFile() ? stat.mtimeMs : Infinity;
    })();
    shared.startPinUnread(since.catch(() => {
      console.warn('无法初始化共享置顶未读时间，暂停共享置顶提醒。');
      return Infinity;
    }));
  }
  const accounts = new WeakMap();
  const removing = new Set();
  const confirmations = new Map();
  const removedDirectory = scope => join(records, 'removed-projects-' + scope);
  async function removeProject(body, session, verify) {
    const { key, confirmation } = body ?? {};
    const { scope, generation } = session;
    requireState(typeof key === 'string' && /^[\w-]{22}$/.test(key), '项目标识无效。', 400);
    if (confirmation === undefined) {
      const view = await shared.removeProject(key, null, verify);
      const token = randomUUID();
      if (confirmations.size >= 32) confirmations.delete(confirmations.keys().next().value);
      confirmations.set(token, { key, generation, view, until: performance.now() + 120000 });
      return { ...view, confirmation: token };
    }
    const entry = confirmations.get(confirmation);
    confirmations.delete(confirmation);
    requireState(entry && entry.key === key && entry.generation === generation && performance.now() < entry.until,
      '请重新确认要移除的项目。');
    const dir = removedDirectory(scope);
    requireState(!removing.has(scope), '正在移除项目，请稍后重新确认。');
    removing.add(scope);
    const created = [];
    let dispatched = false;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const root of entry.view.roots) {
        const path = join(dir, hashProjectKey('cwd:' + root));
        try {
          await writeFile(path, '', { flag: 'wx', mode: 0o600 });
          created.push(path);
        } catch (error) {
          if (error.code !== 'EEXIST' || !(await lstat(path)).isFile()) throw error;
        }
      }
      await shared.removeProject(key, entry.view, verify, () => { dispatched = true; });
      return { removed: true };
    } catch (error) {
      // Once dispatched, a lost reply may mean deletion succeeded. Registered roots
      // still take precedence over these markers if the project remains present.
      if (!dispatched) await Promise.all(created.map(path => unlink(path)));
      throw error;
    } finally {
      removing.delete(scope);
    }
  }
  const lists = new Map();
  // Only server-selected candidates, never client-supplied thread IDs or titles.
  const tickets = new Map();
  function deferUnread(generation, rows) {
    const now = performance.now();
    for (const [key, value] of tickets) if (value.until <= now) tickets.delete(key);
    if (!rows.length) return {};
    const ticket = randomUUID();
    const candidates = rows.map(({ id, updatedAt, running }) => ({ id, updatedAt, running }));
    if (tickets.size >= 128) tickets.delete(tickets.keys().next().value);
    tickets.set(ticket, { generation, candidates, until: now + 60000 });
    return { unreadTicket: ticket, unreadPending: candidates.map(row => row.id) };
  }
  let writes = 0;
  async function status() {
    const unavailable = { host: platform === 'win32' ? 'Windows' : 'Mac', available: false, canChooseAccess: false };
    try {
      if (!await shared.available()) return unavailable;
      const account = await shared.identity();
      const scope = digest([account.userId, account.accountId]);
      const session = {
        ...unavailable, available: true, scope,
        generation: digest([scope, account.sessionId, shared.epoch])
      };
      accounts.set(session, account);
      return session;
    } catch {
      return unavailable;
    }
  }

  async function detail(id, cursor, { scope, generation }, verify, historyOnly) {
    const page = await gateway.history(id, cursor, {
      currentOnly: true, includeSharedPins: true,
      ownsSubmission: clientId => uuid.test(clientId) &&
        access(join(records, digest([scope, clientId]))).then(() => true, () => false),
      verify, loadSettings: !cursor, includeUnread: !cursor, generation, historyOnly
    });
    const { shared: state, turns, nextCursor, settings, approvals } = page;
    const unreadReply = !cursor && page.unreadReply?.itemId && await receiptMissing(scope, id, page.unreadReply)
      ? page.unreadReply : undefined;
    if (page.sharedPin && !page.sharedPinSession) {
      const enabled = page.sharedPinWritable === true;
      const history = { turns, nextCursor, sharedPin: true, ...(enabled && { sharedPinWritable: true }) };
      if (historyOnly) return history;
      return {
        ...history, ...(unreadReply && { unreadReply }), requests: [], activeId: enabled && state?.active ? state.turnId : null,
        blocked: !enabled ? '其他账号的置顶会话仅供查看。'
          : page.reason || (page.writable === true ? '' : '暂时无法确认共享会话可写。'),
        ...(enabled && state?.access && { fullAccess: state.access === 'danger-full-access' }), settings: {}
      };
    }
    const pinFlags = page.sharedPinSession ? { sharedPin: true, sharedPinWritable: true, sharedPinSession: true } : {};
    const requests = approvals
      ? (await shared.action(id, { action: 'pending', turnId: approvals.turnId }, verify)).requests.map(requestView)
      : [];
    for (const turn of turns) {
      for (const item of turn.items) {
        for (const image of item.images ?? []) {
          image.url = '/api/shared/workspace' + image.url.slice('/api'.length) + '?generation=' + generation;
        }
      }
    }
    if (historyOnly) return { ...pinFlags, turns, nextCursor };
    return {
      ...pinFlags, turns, nextCursor, requests,
      ...(page.waitingStatus && { waitingStatus: page.waitingStatus }),
      ...(page.contextUsage && { contextUsage: page.contextUsage }),
      ...(unreadReply && { unreadReply }),
      ...(!page.sharedPinSession && page.worktree ? { worktree: page.worktree } : {}),
      activeId: state?.active ? state.turnId : approvals?.turnId ?? null,
      blocked: page.reason || (state ? '' : '暂时无法确认共享会话可写。'),
      ...(state?.queueNotice && { queueNotice: state.queueNotice }),
      fullAccess: state?.access === 'danger-full-access',
      settings: { ...settings, version: state?.version, access: state?.access, approval: state?.approval }
    };
  }

  async function transcript(id, verify, generation) {
    const turns = [];
    const cursors = new Set();
    const seen = new Set();
    let cursor;
    let bytes = 0;
    do {
      requireState(!cursors.has(cursor) && cursors.size < 500, '无法完整读取会话。');
      cursors.add(cursor);
      await verify();
      const page = await gateway.history(id, cursor, {
        currentOnly: true, includeSharedPins: !!shared.resolveSessionPin, generation, verify, historyOnly: !!cursor
      });
      for (const turn of page.turns.toReversed()) {
        if (seen.has(turn.id)) continue;
        seen.add(turn.id);
        const items = turn.items.filter(item => item.kind === 'user' || item.kind === 'answer');
        bytes += Buffer.byteLength(JSON.stringify(items));
        requireState(bytes <= 16 * 1024 * 1024, '会话超过 16 MB，无法完整复制。');
        turns.push({ id: turn.id, items });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return { turns: turns.reverse(), complete: true };
  }

  function readPath(scope, id, reply) {
    return join(records, digest(['read', scope, id, reply.turnId, reply.itemId]));
  }

  async function receiptMissing(scope, id, reply) {
    try {
      await access(readPath(scope, id, reply));
      return false;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return true;
    }
  }

  async function markUnread(scope, threads, indexed = false) {
    if (!threads.length) return [];
    const replies = await shared.pageReplies(threads, { indexed });
    const latest = new Map(replies.map(reply => [reply.thread.id, reply]));
    await Promise.all(threads.map(async thread => {
      const reply = latest.get(thread.id);
      if (reply && await receiptMissing(scope, thread.id, reply)) {
        thread.unreadReply = { turnId: reply.turnId, itemId: reply.itemId };
      }
    }));
    // Notification callers also need the authorized reply set, including read replies.
    return replies;
  }

  async function markRead(scope, id, body, verify) {
    const replies = await shared.pageReplies([{ id }], { receipt: true });
    const reply = replies.find(row => row.thread.id === id &&
      row.turnId === body?.turnId && row.itemId === body?.itemId);
    if (!reply) return { cleared: false };
    await verify();
    await mkdir(records, { recursive: true, mode: 0o700 });
    await writeFile(readPath(scope, id, reply), '', { flag: 'wx', mode: 0o600, flush: true }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    return { cleared: true };
  }

  async function submit(id, body, scope, verify, generation) {
    requireState(body && typeof body === 'object' && !Array.isArray(body), '无效操作。', 400);
    const { clientId, text, files, expectedTurnId, action } = body;
    requireState(typeof clientId === 'string' && uuid.test(clientId), '无效请求标识。', 400);
    const key = digest([scope, clientId]);
    const receipt = join(records, key);
    const reserve = () => writeFile(receipt, '', { flag: 'wx', mode: 0o600, flush: true });
    try {
      await reserve().catch(async error => {
        if (error.code !== 'ENOENT') throw error;
        await mkdir(records, { recursive: true, mode: 0o700 });
        await reserve();
      });
    } catch (error) {
      if (error.code === 'EEXIST') return unknown;
      throw error;
    }
    try {
      if (action === 'edit') requireState(id && body.confirmReplace === true && files === undefined &&
        typeof body.editItemId === 'string' && !!body.editItemId, '请确认替换最后一轮纯文本消息。', 400);
      requireState(!body.desktop && !body.accessMode && !body.review && !body.reviewOf, '此操作暂不可用。', 400);
      if (action === 'resume') requireState(id && text === undefined && files === undefined, '无效继续请求。', 400);
      else requireState(typeof text === 'string' && (text.trim() || files?.length), '请填写消息或添加附件。', 400);
      if (files !== undefined) validateFiles(files);
    } catch (error) {
      if (id) return { state: 'rejected', message: error.message };
      await writeFile(receipt, 'rejected', { flush: true });
      return rejected;
    }
    const pending = platform === 'win32' ? join(records, pendingPrefix + key) : null;
    if (pending) {
      try {
        await writeFile(pending, '', { flag: 'wx', mode: 0o600, flush: true });
      } catch (error) {
        if (error.code === 'EEXIST') return unknown;
        throw error;
      }
    }
    let outcome;
    try {
      if (id) {
        outcome = await gateway.send(id, {
          text, files, clientId, expectedTurnId, ...(action === 'edit' ? {sharedAction:'edit', editItemId:body.editItemId}
            : {sharedAction:action === 'send' ? 'start' : action === 'resume' ? 'resume' : 'steer'})
        }, verify);
      } else {
        const { thread } = await shared.create({
          clientId, text, files, projectKey: body.projectKey, model: body.model, effort: body.effort,
          access: body.access, approval: body.approval, confirmFull: body.confirmFull
        }, verify, generation);
        const threadId = thread?.id;
        if (typeof threadId !== 'string' || !uuid.test(threadId)) return unknown;
        outcome = { state: 'accepted', threadId };
      }
    } catch (error) {
      if (error?.notDispatched !== true) return unknown;
      outcome = id ? { state: 'rejected', message: error.message } : rejected;
    }
    if (outcome?.state !== 'accepted' && outcome?.state !== 'rejected') {
      return outcome?.state === 'unknown' ? outcome : unknown;
    }
    try {
      if (!id) await writeFile(receipt, outcome.threadId ?? 'rejected', { flush: true });
      if (pending) await unlink(pending);
    } catch {
      return unknown;
    }
    return outcome;
  }

  async function dispatch(path, query, method, body, session, verify) {
    const { scope, generation } = session;
    const cursor = query.get('cursor') || undefined;
    if (method === 'GET') {
      if (path === '/models') return gateway.models(generation);
      if (path === '/account') return shared.account(verify);
      if (path === '/projects') {
        const { projects } = await shared.projects();
        return { projects: projects.filter(p => !p.temporary), temporary: projects.find(p => p.temporary),
          manage: true };
      }
      if (path === '/unread') {
        const entry = tickets.get(query.get('ticket'));
        requireState(entry && entry.generation === generation && entry.until > performance.now(), '请刷新会话列表。', 404);
        if (!entry.reading) {
          const rows = entry.candidates.map(row => ({ ...row }));
          entry.reading = markUnread(scope, rows, true)
            .then(() => ({ threads: rows.map(({ id, unreadReply }) => ({ id, unreadReply })) }))
            .finally(() => { entry.reading = undefined; });
        }
        return entry.reading;
      }
      if (path === '/threads') {
        const fast = query.get('fast') === '1';
        const depth = Number(query.get('indexDepth'));
        if (query.has('indexDepth')) {
          requireState(!cursor && !fast && Number.isInteger(depth) && depth >= 1 && depth <= 12, '分页位置无效。', 400);
          const result = await shared.indexExtension?.(accounts.get(session), depth).catch(() => null);
          if (!result) return { retryDiscovery: true };
          const { threads, unreadIds, ...page } = result;
          await fillSharedTitles(threads, accounts.get(session));
          return { ...page, threads, indexedPage: true, ...deferUnread(generation, threads.filter(t => unreadIds.has(t.id))) };
        }
        requireState(!cursor?.startsWith('index:'), '请刷新会话列表。', 400);
        const preview = fast && !cursor && !!shared.previewList;
        const key = JSON.stringify([generation, cursor, preview]);
        if (!lists.has(key)) {
          const reading = (async () => {
            const indexed = preview ? await shared.previewList(accounts.get(session)).catch(() => null) : null;
            // A failed preview may have rejected the state-only pinned section.
            const page = indexed ?? await gateway.list(cursor, { chatsOnly: true, ...(preview && { skipPins: true }) });
            const threads = page.threads.filter(t => !t.sharedPin).map(t => ({ ...t }));
            await fillSharedTitles(threads, accounts.get(session));
            return { ...page, threads, ...(preview && { nextCursor: null }) };
          })().finally(() => lists.delete(key));
          lists.set(key, { reading });
        }
        const pending = lists.get(key);
        const { unreadIds, threads, ...page } = await pending.reading;
        if (fast) return { ...page, threads };
        if (shared.previewList && query.get('deferUnread') === '1') {
          const candidates = threads.filter(t => unreadIds?.has(t.id));
          return { ...page, threads, ...(!cursor && shared.indexExtension && { indexedPaging: true }),
            ...deferUnread(generation, candidates) };
        }
        // Only callers sharing this exact in-flight page can reuse its unread lookup.
        if (!pending.full) {
          const rows = threads.map(t => ({ ...t }));
          pending.full = markUnread(scope, rows.filter(t => unreadIds?.has(t.id)), true).then(() => rows);
        }
        return { ...page, threads: (await pending.full).map(t => ({ ...t })) };
      }
      const creation = path.match(/^\/creations\/([\w-]+)$/);
      if (creation && uuid.test(creation[1])) {
        const receipt = join(records, digest([scope, creation[1]]));
        const threadId = await readFile(receipt, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (threadId === 'rejected') return rejected;
        if (threadId && uuid.test(threadId)) return { state: 'accepted', threadId };
        return unknown;
      }
    }
    if (method === 'POST' && path === '/projects') return shared.manageProject(body, verify);
    if (method === 'POST' && path === '/threads') return submit(null, body, scope, verify, generation);
    const extra = path.match(/^\/threads\/([\w-]+)\/(transcript|read|browser-tools|summary|changes)$/);
    if (extra && uuid.test(extra[1])) {
      if (method === 'GET' && extra[2] === 'changes') {
        const key = query.get('file');
        requireState(key === null || /^[\w-]{43}$/.test(key), '无效文件标识。', 400);
        return gateway.changes(extra[1], key, query.get('count') === '1', verify, query.get('full') === '1');
      }
      if (method === 'GET' && extra[2] === 'summary') {
        const thread = await shared.resolveThread(extra[1]);
        if (thread) await fillSharedTitles([thread], accounts.get(session));
        return { thread: thread ?? await shared.resolveSessionPin?.(extra[1]) ?? null };
      }
      if (method === 'GET' && extra[2] === 'browser-tools') return shared.browserTools(extra[1], verify);
      if (method === 'GET' && extra[2] === 'transcript') return transcript(extra[1], verify, generation);
      if (method === 'POST' && extra[2] === 'read') return markRead(scope, extra[1], body, verify);
    }
    const match = path.match(/^\/threads\/([\w-]+)(?:\/images\/([\w-]+))?$/);
    requireState(match && uuid.test(match[1]), '共享操作暂不可用。', 404);
    const [, id, image] = match;
    if (method === 'GET') {
      if (image) {
        requireState(query.get('generation') === generation, '图片已失效。');
        return gateway.image(id, image, { currentOnly: true, includeSharedPins: !!shared.resolveSessionPin, verify, generation });
      }
      return detail(id, cursor, session, verify, !!cursor && query.get('historyOnly') === '1');
    }
    requireState(method === 'POST' && !image && body && typeof body === 'object', '无效操作。', 400);
    const { action, expectedTurnId: turnId } = body;
    if (action === 'rename') return gateway.rename(id, body.name, verify);
    if (action === 'pin') return gateway.pin(id, body.pinned, verify);
    if (action === 'reorder') {
      requireState(shared.canWritePin, '共享操作暂不可用。', 404);
      const { beforeThreadId } = body;
      requireState(beforeThreadId === null || (typeof beforeThreadId === 'string' &&
        uuid.test(beforeThreadId) && beforeThreadId !== id), '置顶位置无效。', 400);
      return gateway.pin(id, true, verify, { beforeThreadId });
    }
    requireState(typeof turnId === 'string' && uuid.test(turnId), '当前轮次已变化，请刷新会话。');
    if (action === 'send' || action === 'steer' || action === 'edit' || action === 'resume') return submit(id, body, scope, verify);
    if (action === 'interrupt') return gateway.interrupt(id, turnId, verify);
    if (action === 'settings') {
      requireState(body.version, '会话设置尚未同步，请刷新后重试。');
      return shared.action(id, { ...body, action: 'update', turnId }, verify, generation);
    }
    if (action === 'answer') {
      requireState(body.turnId === turnId && !body.forSession, '请在桌面核对请求。');
      await shared.action(id, {
        action, turnId, key: body.requestId, accept: body.accept, answers: body.answers,
        ...(body.mcpAction !== undefined && { mcpAction: body.mcpAction })
      }, verify);
      return { state: 'accepted' };
    }
    requireState(false, '共享操作暂不可用。', 404);
  }

  async function handle(route, body, ctx) {
    const { pathname, searchParams } = new URL(route, 'http://localhost');
    const session = await status();
    if (ctx.method === 'GET' && pathname === '/status') return session;
    const generation = pathname.includes('/images/') ? searchParams.get('generation') : ctx.generation;
    const verifySession = async () => {
      await ctx.authorize?.();
      const current = await status();
      requireState(current.available && current.generation === generation, '共享连接或账号已变化，请重新打开工作区。');
    };
    try {
      requireState(session.available && session.generation === generation, '共享连接或账号已变化，请重新打开工作区。');
      await ctx.authorize?.();
    } catch (error) {
      if (ctx.method === 'POST' && pathname === '/threads') error.notDispatched = true;
      throw error;
    }
    let verify = verifySession;
    const target = /^\/threads\/([\w-]+)(?:\/|$)/.exec(pathname)?.[1];
    const writing = ctx.method === 'POST';
    let foreign = false;
    if (target && uuid.test(target) && (shared.resolveSessionPin || (writing && shared.withSharedPins))) {
      foreign = !await shared.resolveThread(target);
      if (foreign && writing && pathname === '/threads/' + target + '/read' && shared.resolveReadablePin) {
        verify = async () => {
          requireState(await shared.resolveReadablePin(target), '会话不可用。', 404);
          await verifySession();
        };
        await verify();
      } else if (foreign && shared.resolveSessionPin) {
        requireState(!pathname.endsWith('/read') && !pathname.endsWith('/changes'), '会话不可用。', 404);
        const checkPin = async () => {
          requireState(await shared.resolveSessionPin(target), '会话不可用。', 404);
          await verifySession();
        };
        await checkPin();
        // Unpin revokes this very grant. The gateway checks it before the move,
        // then needs session-only authorization to confirm the result.
        if (!(writing && body?.action === 'pin' && body.pinned === false)) verify = checkPin;
      } else if (writing) {
        if (foreign) {
          const action = body?.action;
          const allowed = action === 'rename' || action === 'reorder' || (action === 'pin' && body.pinned === false) ||
            ((action === 'send' || action === 'resume') && body.files === undefined);
          requireState(!pathname.endsWith('/read') && allowed && await shared.canWritePin?.(target), '会话不可用。', 404);
        }
        await verify();
      }
    }
    const live = /^\/threads\/([0-9a-f-]{36})\/live$/.exec(pathname);
    if (live && ctx.method === 'GET' && ctx.stream) {
      const id = live[1];
      const validate = foreign ? verify : async () => {
        await verify();
        requireState(await shared.resolveThread(id), '会话不可用。', 404);
        await verify();
      };
      // Detail reads own thread/resume. A stream never loads or changes a thread.
      await validate();
      return shared.listen(id, ctx.stream, validate, { verifyBatches: foreign });
    }
    if (pathname === '/file-preview' && ctx.method === 'POST') {
      requireState(ctx.direct === true && uuid.test(body?.threadId) &&
        (!body.platform || body.platform === 'codex'), '请直连当前主机查看文件。', 403);
      const result = await shared.filePreview(body);
      await verifySession();
      return result;
    }
    if (pathname === '/projects/remove' && ctx.method === 'POST') {
      requireState(ctx.direct === true, '请直连当前主机移除项目。', 403);
      const result = await removeProject(body, session, verify);
      await verify();
      return result;
    }
    let result = await dispatch(pathname, searchParams, ctx.method, body, session, verify);
    if (pathname === '/threads' && Array.isArray(result.threads)) {
      // Keep foreign pins out of in-flight account pages and unread tickets.
      if (shared.withSharedPins && !searchParams.get('cursor') && !searchParams.has('indexDepth')) {
        const missing = searchParams.get('fast') === '1' ? undefined : (id, reply) => receiptMissing(session.scope, id, reply);
        result = await shared.withSharedPins(result, missing);
      }
      const removed = new Set(await readdir(removedDirectory(session.scope)).catch(() => []));
      for (const row of result.threads) {
        if (removed.has(row.projectKey)) row.skipFolderFallback = true;
      }
    }
    await verify();
    return result;
  }

  async function request(route, body, ctx) {
    if (ctx.method !== 'POST') return handle(route, body, ctx);
    writes++;
    try {
      return await handle(route, body, ctx);
    } finally {
      writes--;
    }
  }
  request.busy = () => writes > 0;
  request.notificationStatus = status;
  request.unreadTurn = async (scope, id) => {
    const reply = await shared.notificationReply(id);
    if (reply && await receiptMissing(scope, id, reply)) return reply.turnId;
  };
  request.markUnread = markUnread;
  return request;
}
