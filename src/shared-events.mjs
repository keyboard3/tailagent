import { createOwnerLive } from './owner-live.mjs';
import { createContextUsage } from './context-usage.mjs';
import { settingView } from './shared-controls.mjs';
import { randomUUID } from 'node:crypto';
import { cuaToolInfo } from './shared-steps.mjs';

const elicitation = 'mcpServer/elicitation/request';
const cuaServers = new Set(['computer-use', 'cua_repl', 'node_repl']);
const methods = new Set([elicitation, 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
  'item/permissions/requestApproval', 'item/tool/requestUserInput']);
const invalid = message => Object.assign(new Error(message), { statusCode: 409 });

export function canReviewTurn(turn) {
  return turn?.status === 'inProgress' && !turn.hidden && !turn.restricted;
}

function describeElicitation(p) {
  const schema = p.requestedSchema, meta = p._meta ?? {};
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && v.trim() && v.length <= 2048 &&
    !/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]|password|secret|token|cookie|authorization|api[_ -]?key|bearer\s|密码|密钥|令牌|凭据|:\/\/\S+[?@]|[a-z0-9_-]{32,}/iu.test(v);
  // An empty outer form can also wrap an OpenAI form or a verification flow.
  if (p.mode !== 'form' || !text(p.message) || !text(p.serverName) ||
      !object(schema) || schema.type !== 'object' || !object(schema.properties) ||
      Object.keys(schema.properties).length || (schema.required !== undefined &&
        (!Array.isArray(schema.required) || schema.required.length)) ||
      Object.keys(schema).some(k => !['type', 'properties', 'required', '$schema'].includes(k)) ||
      !object(meta) || Object.hasOwn(meta, 'openai/elicitation') || meta.codex_sensitive_action ||
      meta.codex_requires_user_input || (meta.codex_approval_kind !== 'mcp_tool_call' && Object.keys(meta).length)) return;
  const details = [p.message];
  const tool = meta.codex_approval_kind === 'mcp_tool_call';
  if (p.environmentId != null || meta.approval_presentation || meta.approve_disabled ||
      meta.execution_bound || meta['openai/browser_client_confirmation']) return;
  // Computer Use requires a matching source and an explicit application in the raw request.
  if (cuaServers.has(p.serverName) || meta.connector_id === 'computer-use') {
    if (!cuaServers.has(p.serverName) || meta.connector_id !== 'computer-use' || !tool ||
        !text(meta.tool_name) || !object(meta.tool_params) || !Object.hasOwn(meta.tool_params, 'app')) return;
  }
  for (const [label, value] of [['连接器', meta.connector_name], ['工具', meta.tool_title ?? meta.tool_name]]) {
    if (value == null) continue;
    if (!text(value)) return;
    details.push(label + '：' + value);
  }
  // Codex copies raw values into display rows. Never serialize either source to a client.
  // Require both representations to describe only a known browser, or defer to desktop.
  const raw = meta.tool_params ?? {}, rows = meta.tool_params_display ?? [];
  if (!object(raw) || !Array.isArray(rows) || rows.length > 1 || Object.keys(raw).some(k => k !== 'app')) return;
  if (rows.length || Object.hasOwn(raw, 'app')) {
    const app = Object.hasOwn(raw, 'app') ? raw.app : rows[0]?.value;
    if (!['Chrome', 'Firefox', 'Safari', 'Edge', 'Google Chrome', 'Microsoft Edge'].includes(app) ||
        rows.some(row => row?.name !== 'app' || row.value !== app)) return;
    details.push('应用：' + app);
  }
  return { title: 'MCP 授权 · ' + p.serverName, detail: details.join('\n\n'), canAccept: true,
    elicitation: true, cancelOnly: tool };
}

function describe({ method, params: p }, turn) {
  if (method === elicitation) return describeElicitation(p);
  const reason = typeof p.reason === 'string' ? p.reason : '';
  if (method === 'item/tool/requestUserInput') {
    if (!Array.isArray(p.questions) || !p.questions.length || !p.questions.every(q =>
      q && !q.isSecret && typeof q.id === 'string' && typeof q.question === 'string' &&
      (q.options == null || Array.isArray(q.options) && q.options.every(o => typeof o?.label === 'string')))) return;
    return { title: '需要你的回答', questions: p.questions };
  }
  if (method === 'item/commandExecution/requestApproval') {
    const choices = p.availableDecisions ?? ['accept', 'decline'];
    if (!Array.isArray(choices) || !choices.some(v => v === 'decline' || v === 'cancel')) return;
    const content = [p.cwd, p.command, reason, p.environmentId, p.networkApprovalContext, p.additionalPermissions]
      .filter(Boolean).map(v => typeof v === 'string' ? v : JSON.stringify(v, null, 2)).join('\n');
    return { title: '允许执行命令？', detail: content, ...(!choices.includes('decline') && {cancelOnly:true}), canAccept: Boolean(p.command && p.cwd && choices.includes('accept')) };
  }
  if (method === 'item/fileChange/requestApproval') {
    const changes = turn.items.find(i => i.type === 'fileChange' && i.id === p.itemId)?.changes;
    if (p.grantRoot || !Array.isArray(changes) || !changes.length || !changes.every(c => c.path && c.diff)) return;
    return { title: '允许修改文件？', detail: [reason, ...changes.map(c => [c.path, c.kind && JSON.stringify(c.kind), c.diff].filter(Boolean).join('\n'))].join('\n'), canAccept: true };
  }
  if (method === 'item/permissions/requestApproval' && p.permissions) {
    return { title: '授予本轮权限？', detail: [p.cwd, p.environmentId, reason, JSON.stringify(p.permissions, null, 2)].filter(Boolean).join('\n'), canAccept: true };
  }
}

export function createSharedEvents(trace) {
  const requests = new Map();
  const settings = new Map();
  const runningTools = new Map();
  const usage = createContextUsage();
  let epoch = randomUUID();
  let live = createOwnerLive();
  function listen(id, res, verify, options) { live.listen(id, res, verify, options); }
  function clearTools(threadId, turnId) {
    for (const [key, entry] of runningTools) {
      if (entry.threadId === threadId && (turnId == null || entry.turnId === turnId)) runningTools.delete(key);
    }
  }
  function reset() {
    if (trace) for (const { message } of requests.values()) {
      trace('disconnected', message.params.threadId, message.params.turnId, message.method, message.id);
    }
    live.dispose();
    live = createOwnerLive();
    usage.clear();
    requests.clear(); settings.clear(); runningTools.clear(); epoch = randomUUID();
  }
  function receive(message, reply) {
    const { id, method, params: p } = message;
    if (trace && id != null) {
      const event = typeof p?.threadId !== 'string' ? 'missing-thread' : !methods.has(method) ? 'unsupported'
        : !p.turnId ? 'missing-turn' : 'received';
      trace(event, p?.threadId, p?.turnId, methods.has(method) ? method : 'unknown', id);
      if (method === elicitation && p?.mode) {
        const mode = ['form', 'openai/form', 'openaiForm', 'url', 'openai/userVerification'].includes(p.mode) ? p.mode : 'unknown';
        const fields = Object.keys(p.requestedSchema?.properties ?? {}).length;
        trace('mcp-' + mode + '-fields-' + fields, p.threadId, p.turnId, method, id);
        const kind = p._meta?.codex_approval_kind;
        trace(['mcp_tool_call', 'browser_auth', 'tool_suggestion'].includes(kind) ? kind : 'other-kind',
          p.threadId, p.turnId, method, id);
      }
    }
    if (method === 'serverRequest/resolved') trace?.('resolved', p?.threadId, undefined, method, p?.requestId);
    if (!p || typeof p.threadId !== 'string') return;
    if (usage.receive(method, p) && method !== 'thread/closed') live.refresh(p.threadId);
    // Tool data and approval requests stay on the existing snapshot path.
    if (method === 'item/agentMessage/delta') {
      live.event(method, p);
      return;
    }
    if (method === 'turn/started' || method === 'turn/completed' || method === 'thread/closed' ||
        ((method === 'item/started' || method === 'item/completed') && p.item?.type === 'agentMessage')) {
      live.event(method, p);
    }
    const threadId = p.threadId;
    if (method === 'thread/closed' || method === 'turn/started') clearTools(threadId);
    if (method === 'turn/completed') clearTools(threadId, p.turn?.id ?? p.turnId);
    if ((method === 'item/started' || method === 'item/completed') &&
        typeof p.turnId === 'string' && p.turnId && typeof p.item?.id === 'string' && p.item.id) {
      const key = JSON.stringify([threadId, p.turnId, p.item.id]);
      runningTools.delete(key);
      if (method === 'item/started' && p.item.status === 'inProgress' && !p.item.hidden && !p.item.restricted &&
          !(p.item.moderation?.display ? p.item.moderation.display.mode !== 'show' : p.item.moderation?.moderated)) {
        const info = cuaToolInfo(p.item);
        if (info && runningTools.size < 128) runningTools.set(key, { threadId, turnId: p.turnId, itemId: p.item.id, ...info });
      }
    }
    if (method === 'thread/settings/updated' && p.threadSettings) settings.set(p.threadId, settingView(p.threadSettings));
    if (method === 'thread/closed') settings.delete(p.threadId);
    for (const [key, entry] of requests) {
      const m = entry.message;
      if (m.params.threadId !== p.threadId) continue;
      if (method === 'thread/closed' || (method === 'turn/completed' && p.turn?.id === m.params.turnId) ||
          (method === 'serverRequest/resolved' && p.requestId === m.id)) {
        trace?.('invalidated', threadId, m.params.turnId, method, m.id);
        requests.delete(key);
      }
      if (id != null && m.id === id) {
        trace?.('duplicate', threadId, p.turnId, method, id);
        return;
      }
    }
    if (id != null && p.turnId && methods.has(method) && requests.size < 128) {
      requests.set(randomUUID(), { message, reply });
      trace?.('registered', threadId, p.turnId, method, id);
      live.refresh(threadId);
    } else if (id != null && p.turnId && methods.has(method)) {
      trace?.('capacity', threadId, p.turnId, method, id);
    }
    if (method === 'serverRequest/resolved' || method === 'thread/status/changed') live.refresh(threadId);
  }
  function list(threadId, turn) {
    if (!canReviewTurn(turn)) return [];
    const result = [];
    for (let [key, entry] of [...requests]) {
      const { message } = entry;
      if (message.params.threadId !== threadId || message.params.turnId !== turn.id) continue;
      const view = describe(message, turn);
      const rendered = JSON.stringify(view);
      const snapshot = rendered && rendered.length <= 65536 ? rendered : null;
      // An approval only applies to the exact details reviewed in the browser.
      if (entry.snapshot !== undefined && entry.snapshot !== snapshot) {
        requests.delete(key);
        key = randomUUID();
        requests.set(key, entry);
      }
      entry.snapshot = snapshot;
      result.push(snapshot ? { key, ...view }
        : { key, kind: message.method === 'item/tool/requestUserInput' ? 'question' : 'approval',
          title: '请在桌面核对完整请求', desktopOnly: true });
    }
    return result;
  }
  function liveToolSteps(threadId, turn, visible) {
    const result = [];
    if (!runningTools.size || typeof turn?.id !== 'string') return result;
    if (!canReviewTurn(turn)) {
      clearTools(threadId, turn.id);
      return result;
    }
    // Rollout history may omit pending calls. A snapshot item wins even when hidden.
    const observed = new Set(turn.items.map(item => item?.id));
    for (const [key, entry] of runningTools) {
      if (entry.threadId !== threadId || entry.turnId !== turn.id) continue;
      if (observed.has(entry.itemId)) {
        runningTools.delete(key);
        continue;
      }
      result.push({ after: visible?.at(-1)?.id ?? null, kind: 'tool', title: entry.title, icon: entry.icon, state: 'running', count: 1 });
    }
    return result;
  }
  async function answer(threadId, turn, data) {
    const entry = requests.get(data.key);
    const view = list(threadId, turn).find(v => v.key === data.key);
    if (!entry || !view || view.desktopOnly || data.turnId !== turn.id) throw invalid('请求已变化，请刷新会话。');
    const { method, params } = entry.message;
    let result;
    if (method === elicitation) {
      const action = data.mcpAction;
      if (!['accept', 'decline', 'cancel'].includes(action) || data.accept !== (action === 'accept') ||
          data.forSession || !view.elicitation) throw invalid('请重新核对 MCP 请求。');
      const tool = params._meta?.codex_approval_kind === 'mcp_tool_call';
      if (tool && action === 'decline') throw invalid('工具授权仅支持允许本次或取消。');
      result = { action, content: action === 'accept' && !tool ? {} : null,
        _meta: tool && action === 'cancel' ? { codex_approval_cancellation_reason: 'user' } : null };
    } else if (data.mcpAction !== undefined) {
      throw invalid('请求类型已变化。');
    } else if (view.questions) {
      const answers = Object.create(null);
      for (const q of view.questions) {
        const value = data.answers?.[q.id];
        if (typeof value !== 'string' || !value.trim() || value.length > 10000 ||
            (q.options?.length && !q.isOther && !q.options.some(o => o.label === value))) throw invalid('请逐项回答问题。');
        answers[q.id] = { answers: [value] };
      }
      result = { answers };
    } else {
      if (typeof data.accept !== 'boolean' || data.accept && !view.canAccept) throw invalid('请选择允许或拒绝。');
      const deny = params.availableDecisions && !params.availableDecisions.includes('decline') ? 'cancel' : 'decline';
      result = method === 'item/permissions/requestApproval'
        ? { permissions: data.accept ? params.permissions : {}, scope: 'turn' }
        : { decision: data.accept ? 'accept' : deny };
    }
    requests.delete(data.key);
    await entry.reply(result);
    return { state: 'submitted' };
  }
  function hasApproval(threadId, turnId) {
    for (const { message } of requests.values()) {
      if (message.params.threadId === threadId && message.params.turnId === turnId &&
          message.method !== 'item/tool/requestUserInput') return true;
    }
    return false;
  }
  function pendingSignals() {
    return Array.from(requests, ([key, { message }]) => ({
      key, thread: message.params.threadId,
      kind: message.method === 'item/tool/requestUserInput' ? 'answer' : 'approval'
    }));
  }
  return { trace, receive, reset, listen, list, liveToolSteps, answer, settings, usage, pendingSignals, hasApproval, get pending() { return requests.size; }, get epoch() { return epoch; } };
}
