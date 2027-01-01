import { createHash, randomUUID } from 'node:crypto';
import { mkdir, lstat, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { loadAPNs, privateFile } from './apns.mjs';
import { notificationTitle } from './shared-display.mjs';

const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('base64url');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const token = /^(?:[a-f0-9]{2}){16,256}$/;
const invalid = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const hour = 3600000;
const waiting = new Set(['waitingBoth', 'waitingApproval', 'waitingAnswer']);
const terminal = event => event.kind === 'completed' || event.kind === 'failed';
const graceMs = 5000;
const completionId = (scope, thread, turnId) => turnId && digest([scope, thread, turnId, 'completed']);

function displayName(row, titles) {
  return (titles && row.title) || row.code;
}

// 一张实时活动按需处理的优先级列出最多三项，避免在 APNs 里携带原始会话标识。
function liveState(snap, titles, previous) {
  const state = { ...snap.state };
  let rows = snap.focus ?? [];
  if (!snap.active?.length) {
    const ended = snap.events.filter(e => terminal(e) && (!previous || previous.includes(digest(e.thread))));
    if (previous) state.result = ended.some(e => e.kind === 'failed') ? 'failed' : ended.length ? 'completed' : '';
    rows = ended.filter(e => e.kind === state.result).slice(0, previous ? 3 : 1);
  }
  state.tasks = rows.map(row => ({ title: displayName(row, titles), kind: row.kind }));
  return state;
}

export function createNotificationFeed({ shared, workspace, now = Date.now }) {
  let previous, pending;
  const turns = new Map();
  const firstObserved = new Map();

  async function refresh(session) {
    const sampledAt = now();
    const { threads, signals } = await shared.notificationThreads();
    const { generation, scope } = session;
    const state = { running: 0, approval: 0, answer: 0, result: '' };
    const candidates = [], active = [], observed = [], unread = [];
    const focus = [], names = new Map();
    for (const t of threads) {
      const code = '任务 #' + digest([scope, t.id]).slice(0, 5).toUpperCase();
      const title = t.notificationPin || t.privatePin ? undefined : notificationTitle(t.name);
      names.set(t.id, { code, title });
    }
    // 只有最近变动的会话需要检查终态。未知状态不能当作完成。
    const remaining = threads.values();
    await Promise.all([1, 2].map(async () => {
      for (const t of remaining) {
        const thread = t.id;
        if (!uuid.test(thread)) continue;
        const name = names.get(thread);
        // A grant for another account's replies does not grant its task or approval stream.
        if (t.sharedPin && !['idle', 'notLoaded'].includes(t.status)) continue;
        if (waiting.has(t.status)) {
          const kind = t.status === 'waitingAnswer' ? 'answer' : 'approval';
          const signal = signals.find(s => s.thread === thread && s.kind === kind);
          candidates.push({ thread, kind, ...name, id: digest([scope, thread, kind, signal?.key]) });
          focus.push({ ...name, kind, priority: kind === 'approval' ? 0 : 1, at: t.updatedAt });
          state[kind]++;
          active.push(thread);
          observed.push(thread);
        } else if (t.status === 'running') {
          focus.push({ ...name, kind: 'running', priority: 2, at: t.updatedAt });
          state.running++;
          active.push(thread);
          observed.push(thread);
        } else if (['idle', 'notLoaded'].includes(t.status)) {
          observed.push(thread);
          if (t.unread) unread.push(t);
          if (!(t.updatedAt * 1000 >= now() - hour)) continue;
          const key = digest([generation, thread, t.updatedAt, t.revision]);
          let turn = turns.get(key);
          if (!turn) {
            turn = await shared.notificationTurn(thread).catch(() => undefined);
            if (!turn?.id || !['failed', 'completed'].includes(turn.status)) continue;
            if (t.updatedAt * 1000 < now() - 3000) turns.set(key, turn);
            if (turns.size > 200) turns.delete(turns.keys().next().value);
          }
          if (turn.silent || (t.sharedPin && turn.status !== 'completed')) continue;
          const id = turn.status === 'completed' ? completionId(scope, thread, turn.id)
            : digest([scope, thread, turn.id, turn.status]);
          const event = { thread, kind: turn.status, ...name, id, at: t.updatedAt };
          if (turn.status === 'completed') {
            if (t.notificationPin) event.notificationPin = true;
            // Codex 的 completedAt 精度为秒。以该秒末为界，避免少等近一秒。
            const stamp = turn.completedAt;
            if (!firstObserved.has(id)) firstObserved.set(id, now());
            const observedAt = firstObserved.get(id);
            const completedAt = Number.isSafeInteger(stamp) && stamp > 0
              ? Math.min(stamp * 1000 + 999, observedAt) : observedAt;
            event.readyAt = completedAt + graceMs;
          }
          candidates.push(event);
        }
      }
    }));
    // Pin authorization can change while task summaries are loading. Only a
    // matching reply from the final authorized read may appear in the snapshot.
    const replies = await workspace.markUnread(scope, unread);
    const visible = new Set(replies?.map(r => completionId(scope, r.thread.id, r.turnId)));
    const events = candidates.filter(e => !e.notificationPin || visible.has(e.id));
    const unreadTurns = new Map(unread.map(t => [t.id, t.unreadReply?.turnId]));
    let nextDue;
    for (const event of events) {
      if (event.kind !== 'completed') continue;
      event.unread = completionId(scope, event.thread, unreadTurns.get(event.thread)) === event.id;
      if (event.readyAt > sampledAt) nextDue = Math.min(nextDue ?? Infinity, event.readyAt);
    }
    for (const [id, at] of firstObserved) if (at < sampledAt - hour) firstObserved.delete(id);
    events.sort((a, b) => (b.at ?? Infinity) - (a.at ?? Infinity));
    focus.sort((a,b) => a.priority - b.priority || b.at - a.at);
    if (!active.length) state.result = events[0]?.kind ?? '';
    const badge = state.approval + state.answer + unread.filter(t => t.unreadReply).length;
    return { scope, generation, state, badge, events, active, observed, focus: focus.slice(0, 3), nextDue, at: sampledAt };
  }

  return async function snapshot() {
    const before = await workspace.notificationStatus();
    if (!before.available || !before.scope || !before.generation) throw invalid(503, '共享会话不可用。');
    if (previous?.generation === before.generation && !previous.events.some(e => e.notificationPin) &&
        now() - previous.at < 2500 &&
        !(previous.nextDue <= now())) return previous;
    pending ??= refresh(before).finally(() => { pending = undefined; });
    const result = await pending;
    const current = await workspace.notificationStatus();
    if (!current.available || current.generation !== result.generation || before.generation !== result.generation)
      throw invalid(409, '共享会话已变化，请刷新。');
    return previous = result;
  };
}

export async function createIOSNotifications({ root, shared, workspace, now = Date.now,
  provider, feed = createNotificationFeed({ shared, workspace, now }) }) {
  async function verifyRoot() {
    const stat = await lstat(root);
    if (!stat.isDirectory() || (process.getuid && (stat.mode & 0o077 || stat.uid !== process.getuid())))
      throw new Error('请检查 iOS 推送目录权限');
  }
  if (!provider) {
    try { await verifyRoot(); provider = await loadAPNs(root); }
    catch (error) {
      if (error.code !== 'ENOENT') console.warn('TailAgent 开发推送配置不可用，保留前台更新。');
    }
  }
  const file = join(root, 'devices.json');
  let devices = [], timer, closed = false, platformKey, queue = Promise.resolve(), nextPoll;
  if (provider) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await verifyRoot();
    try { devices = JSON.parse(await privateFile(file)); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!Array.isArray(devices)) throw new Error('无效的推送存储');
  }
  function serialize(fn) {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  }
  async function save(next) {
    await verifyRoot();
    const temp = file + '.' + randomUUID();
    await writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true });
    try { await rename(temp, file); }
    catch (error) { await unlink(temp).catch(() => {}); throw error; }
    devices = next;
  }
  const fresh = d => d.until > now() && (d.alert || d.live);
  function schedule() {
    clearTimeout(timer);
    if (closed || !provider || !devices.some(fresh)) return;
    const delay = nextPoll == null ? 8000 : Math.min(8000, Math.max(100, nextPoll - now()));
    nextPoll = undefined;
    timer = setTimeout(() => { timer = undefined; poll().catch(() => {}).finally(schedule); }, delay);
    timer.unref();
  }
  async function send(payload) {
    try { return await provider.send(payload); } catch { return 'retry'; }
  }

  async function handle(body, { principal, authorize, generation, bundle, titles = false }) {
    if (body == null) {
      const snap = await feed();
      await authorize();
      const { scope, generation, badge } = snap;
      const events = snap.events.map(e => ({
        id: e.id, thread: e.thread, kind: e.kind, title: displayName(e, titles),
        ...(e.kind === 'completed' && {
          delivery: e.readyAt > snap.at ? 'pending' : e.unread ? 'send' : 'read'
        })
      }));
      const retryAfterMs = snap.nextDue == null ? undefined : Math.max(100, snap.nextDue - now());
      return { scope, generation, state: liveState(snap, titles), badge, events, retryAfterMs,
        remote: !!provider && provider.bundle === bundle };
    }
    if (!provider || !principal || provider.bundle !== bundle) throw invalid(403, '请使用已配置的私网推送。');
    if (!uuid.test(body.installation) || typeof body.installation !== 'string') throw invalid(400, '设备标识不正确。');
    const key = digest([principal, body.installation]);
    return serialize(async () => {
      await authorize();
      const old = devices.find(d => d.key === key);
      if (body.action === 'remove') {
        if (old) await save(devices.filter(d => d.key !== key));
        return { ok: true };
      }
      const snap = await feed();
      if (generation !== snap.generation) throw invalid(409, '账号已变化，请刷新。');
      await authorize();
      if (body.action === 'test') {
        if (!old?.alert || !fresh(old) || old.scope !== snap.scope) throw invalid(409, '请先打开推送。');
        if (old.testAt > now() - 15000) throw invalid(429, '请稍后再试。');
        await save(devices.map(d => d === old ? { ...d, testAt: now() } : d));
        const result = await send({ token: old.alert, badge: snap.badge, event: { id: 'inbox', kind: 'test' } });
        if (result !== 'ok') throw invalid(503, 'Apple 未接受测试推送。');
        return { ok: true };
      }
      const { alert, live } = body;
      if (body.action !== 'register' || (!alert && !live) ||
          [alert, live].some(v => v != null && (typeof v !== 'string' || !token.test(v))))
        throw invalid(400, '推送参数无效。');
      const next = devices.filter(d => fresh(d) && d.key !== key &&
        !(alert && d.alert === alert) && !(live && d.live === live));
      if (next.length >= 12) throw invalid(429, '推送设备已达上限。');
      const same = old?.scope === snap.scope && fresh(old);
      next.push({ key, principal, scope: snap.scope, until: now() + 7 * 24 * hour, alert, live,
        titles: body.titles === '1',
        testAt: old?.testAt,
        seen: same && old.alert ? old.seen : snap.events.map(e => e.id),
        terminal: same && old.alert ? old.terminal : snap.events.filter(terminal).map(e => e.id),
        last: same && old.live === live ? old.last : undefined,
        lastAt: same && old.live === live ? old.lastAt : undefined,
        active: same && old.live === live ? old.active : snap.active.map(id => digest(id)) });
      await save(next);
      if (!timer) schedule();
      return { ok: true };
    });
  }

  // 串行更新注册与投递游标。仅持久化令牌、摘要和计数，不保存对话内容。
  async function deliver(d, snap) {
    if (d.retryAt > now()) return;
    const seen = new Set([...d.seen, ...(d.terminal ?? [])]);
    let retry = false;
    const transmit = async (type, payload) => {
      if (closed || !d[type] || retry) return false;
      if ((await workspace.notificationStatus()).generation !== snap.generation ||
          await platformKey(true) !== d.principal) throw invalid(409, '设备或账号已变更。');
      const result = await send({ ...payload, token: d[type] });
      if (result === 'invalid') delete d[type];
      else if (result !== 'ok') retry = true;
      return result === 'ok';
    };
    const active = snap.active.map(id => digest(id));
    const observed = new Set(snap.observed.map(id => digest(id)));
    const known = !d.active.some(id => !observed.has(id));
    const state = liveState(snap, d.titles, d.active);
    const signature = digest(state);
    if (d.live && known && (signature !== d.last || now() - d.lastAt > 100000)) {
      if (await transmit('live', { state })) {
        d.last = signature;
        d.lastAt = now();
        if (!active.length) delete d.live;
      }
    }
    if (known && active.length) d.active = active;
    if (d.alert) {
      let budget = 4;
      for (const event of snap.events) {
        if (seen.has(event.id)) continue;
        if (event.kind === 'completed') {
          if (event.readyAt > now()) {
            nextPoll = Math.min(nextPoll ?? Infinity, event.readyAt);
            continue;
          }
          // 不能复用五秒前的未读快照。重试时同样检查电脑和手机的已读回执。
          try {
            if (event.notificationPin && !await shared.resolveReadablePin(event.thread)) continue;
            const turnId = await workspace.unreadTurn(snap.scope, event.thread);
            if (completionId(snap.scope, event.thread, turnId) !== event.id) {
              seen.add(event.id);
              continue;
            }
          } catch {
            // 暂时无法确认时不通知，也不将事件记为已处理。
            continue;
          }
        }
        if (!budget-- || retry) break;
        const title = displayName(event, d.titles);
        const alert = { id: event.id, kind: event.kind, ...(title && { title }) };
        if (await transmit('alert', { event: alert, badge: snap.badge })) seen.add(event.id);
      }
      d.seen = snap.events.filter(e => seen.has(e.id)).map(e => e.id);
      const history = new Set(d.terminal);
      for (const e of snap.events) if (terminal(e) && seen.has(e.id)) history.add(e.id);
      d.terminal = [...history].slice(-256);
    }
    if (retry) {
      d.attempts = Math.min(6, (d.attempts || 0) + 1);
      d.retryAt = now() + 5000 * 2 ** d.attempts;
    } else {
      delete d.attempts;
      delete d.retryAt;
    }
  }

  function poll() {
    return serialize(async () => {
      if (closed || !devices.length) return;
      const owner = await platformKey(true);
      if (!owner) return;
      const snap = await feed();
      // 有任务时尽量在五秒内观测到完成，再按完成时刻单独安排复查。
      if (snap.active.length) nextPoll = now() + 4000;
      const next = structuredClone(devices).filter(fresh);
      for (const d of next) {
        if (d.scope === snap.scope && d.principal === owner) await deliver(d, snap);
      }
      const kept = next.filter(fresh);
      if (JSON.stringify(kept) !== JSON.stringify(devices)) await save(kept);
    });
  }
  return {
    handle, poll,
    start(identify) { platformKey = identify.platformKey; schedule(); },
    close() { closed = true; clearTimeout(timer); provider?.close(); }
  };
}
