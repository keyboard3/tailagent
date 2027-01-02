import { worktreeChanges } from './worktree-changes.mjs';
import { worktreeInfo } from './worktree.mjs';
import { readWindowsIndex } from './windows-index.mjs';
import { readWindowsHeader, readWindowsEvent, readContextUsage } from './windows-rollout.mjs';
import { hashProjectKey, sharedTitle, temporaryDirectory } from './shared-display.mjs';
import { sharedSteps } from './shared-steps.mjs';
import { desktopActivity } from './owner-activity.mjs';
import { browserInventory } from './browser-tools.mjs';
import { canReviewTurn, createSharedEvents } from './shared-events.mjs';
import { openApprovalTrace } from './approval-trace.mjs';
import { ownerAccount } from './owner-account.mjs';
import { sharedControls, settingView } from './shared-controls.mjs';
import { setThreadName, threadName } from './thread-name.mjs';
import { moveAndConfirmPin, pinnedSection } from './owner-pins.mjs';
import { createHash } from 'node:crypto';
import { changePreview } from './change-preview.mjs'
import { codexPreview } from './file-preview.mjs'
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { withFiles, showAttachments, peerText } from './attachment-text.mjs';
import { createImageRegistry, imageKeyPattern, messageImageSources, desktopClipboard, uploadedDiffSources } from './images.mjs';
import { createReplyFeed } from './replies.mjs';
import { createRolloutWatch } from './rollout-watch.mjs';
import { activeStatus, createTaskFeed } from './tasks.mjs';
import { createTransport } from './transport.mjs';
import { heartbeat, heartbeatInput } from './heartbeat.mjs';
import { turnQuestions } from './turn-questions.mjs';
import { createUploadStore, validateFiles } from './uploads.mjs';
import { orderProjectsFromDesktopState } from './desktop-project-order.mjs';

const historyLimit = 12;
const listLimit = 24;
const pinLookupPageLimit = 24;
const projectLimit = 100;
const projectPageLimit = 5;
const modelLimit = 100;
const modelPageLimit = 5;
const sharedModelTtlMs = 30_000;
const chatSources = ['vscode', 'cli'];
const sourceKinds = [...chatSources, 'exec'];

function hasUnread(thread, readStates) {
  return chatSources.includes(thread.source) && readStates?.[thread.id]?.firstUnread != null;
}
const threadIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const projectKeyPattern = /^[\w-]{22}$/;
const clientIdPattern = /^[\w.-]{1,128}$/;
const statuses = new Set(['completed', 'inProgress', 'interrupted', 'failed']);
const asyncQuestionTool = 'request_user_input_async';
const questionReplyFields = ['questionItemId', 'question', 'answer'];
const unavailable = '暂时无法核对官方服务状态。';
const busy = '该会话正在处理一次提交。';
const imageUnavailable = '找不到该会话图片。';
const imagePageLimit = 64;
const replyTurnLimit = 4;
const replyPageLimit = 3;
const taskListPageLimit = 3;
const taskNoticeWindow = 24 * 60 * 60_000;
const firstLongRunningNotice = 10 * 60_000;
const longRunningNoticeInterval = 30 * 60_000;

function taskTime(seconds, now) {
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds * 1000 <= now ? seconds * 1000 : undefined;
}

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function threadId(value) {
  if (typeof value !== 'string' || !threadIdPattern.test(value)) {
    throw failure(400, '会话 ID 无效。');
  }
  return value.toLowerCase();
}

function isCursor(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048 &&
    !/[\x00-\x1f\x7f]/.test(value);
}

function inputCursor(value) {
  if (value == null) return null;
  if (!isCursor(value)) throw failure(400, '分页位置无效。');
  return value;
}

function projectThreadCursor(key, value) {
  if (value == null) return { cursor: null, legacy: false };
  if (typeof value === 'string') {
    if (value.startsWith(`${key}:p:`)) return { cursor: inputCursor(value.slice(key.length + 3)), legacy: false };
    if (value.startsWith(`${key}:c:`)) {
      return { cursor: inputCursor(value.slice(key.length + 3) || null), legacy: true };
    }
  }
  throw failure(400, '分页位置无效。');
}

function checkedPage(response, cursor, limit) {
  const { data, nextCursor } = response ?? {};
  if (!Array.isArray(data) || data.length > limit ||
      (nextCursor !== null && (!isCursor(nextCursor) || nextCursor === cursor))) {
    throw failure(502, unavailable);
  }
  return { data, nextCursor };
}

export function isOrdinary(thread) {
  return thread && typeof thread.id === 'string' && threadIdPattern.test(thread.id) &&
    sourceKinds.includes(thread.source) && thread.ephemeral === false &&
    thread.archived !== true && thread.parentThreadId == null;
}

function settingValue(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function isPinEligible(thread) {
  return isOrdinary(thread) && thread.parentThreadId === null &&
    (thread.archived === undefined || thread.archived === false);
}

function sectionPinState(section) {
  if (section === null) return false;
  if (section?.id === pinnedSection) return true;
  return undefined;
}

export function threadSummary(thread) {
  const cwd = typeof thread.cwd === 'string' && isAbsolute(thread.cwd) ? thread.cwd : '';
  const projectIdentity = typeof thread.projectId === 'string' && thread.projectId.trim()
    ? `project:${thread.projectId}`
    : cwd ? `cwd:${cwd}` : `thread:${thread.id}`;
  const pinState = sectionPinState(thread.section);
  return {
    id: thread.id,
    title: typeof thread.name === 'string' && thread.name.trim()
      ? thread.name.slice(0, 240) : '未命名会话',
    project: cwd ? basename(cwd).slice(0, 120) : '',
    projectKey: hashProjectKey(projectIdentity),
    pinned: pinState === true,
    canPin: isPinEligible(thread) && pinState !== undefined && thread.status?.type === 'notLoaded',
    updatedAt: Number.isSafeInteger(thread.updatedAt) ? thread.updatedAt : 0
  };
}

// Use the runtime already returned by thread/list. Polling the whole task
// feed would also read turn history for every idle thread on each refresh.
function desktopSummary(thread) {
  const summary = threadSummary(thread);
  if (thread.attachedToThreadId != null) return summary;
  if (thread.status?.type === 'active') {
    summary.running = true;
    const status = activeStatus(thread.status.activeFlags);
    if (status !== 'running') summary.attention = status;
    if (!Array.isArray(thread.status.activeFlags)) summary.attentionUnknown = true;
  } else if (thread.status?.type === 'idle') summary.running = false;
  else if (thread.status?.type === 'unknown') summary.attentionUnknown = true;
  return summary;
}

// Only current-account workspace responses may derive titles from preview text.
function sharedSummary(thread) {
  const summary = desktopSummary(thread);
  if (thread.attachedToThreadId != null) summary.canPin = false;
  else if (['idle', 'active'].includes(thread.status?.type)) summary.canPin = isPinEligible(thread) && sectionPinState(thread.section) !== undefined;
  if (Number.isSafeInteger(thread.createdAt)) summary.createdAt = thread.createdAt;
  summary.title = sharedTitle(thread.name, thread.preview);
  if (Number.isSafeInteger(thread.recencyAt)) summary.recencyAt = thread.recencyAt;
  if (temporaryDirectory(thread.cwd)) {
    summary.project = '临时会话';
    delete summary.projectKey;
  }
  return summary;
}

function visibleMessage(item) {
  const moderation = item.moderation;
  return moderation?.display ? moderation.display.mode === 'show' : !moderation?.moderated;
}

function lastVisibleAgentMessage(turn) {
  return turn.items.findLast(item => item?.type === 'agentMessage' && visibleMessage(item));
}

function asyncQuestionKey(messageId, index) {
  const identity = JSON.stringify([asyncQuestionTool, messageId, index]);
  return createHash('sha256').update(identity).digest('base64url').slice(0, 22);
}

function replyQuestionKey(questionItemId) {
  let identity;
  try {
    identity = JSON.parse(questionItemId);
  } catch {
    return undefined;
  }
  if (!Array.isArray(identity) || identity.length !== 3) return undefined;
  const [tool, messageId, index] = identity;
  if (tool === asyncQuestionTool && typeof messageId === 'string' && messageId && messageId.isWellFormed() &&
      Number.isSafeInteger(index) && index >= 0) {
    return asyncQuestionKey(messageId, index);
  }
  return undefined;
}

function hasDuplicateReplyFields(json, replyDepth) {
  // Walk keys in the already validated JSON. Serde rejects duplicate reply fields.
  const tokens = /("(?:[^"\\]|\\.)*")\s*:|"(?:[^"\\]|\\.)*"|[{}\[\]]/gs;
  let depth = 0;
  let keys;
  for (const [token, key] of json.matchAll(tokens)) {
    if (token === '{' || token === '[') {
      depth += 1;
      if (depth === replyDepth && token === '{') keys = new Set();
    } else if (token === '}' || token === ']') {
      depth -= 1;
    } else if (depth === replyDepth && key) {
      const name = JSON.parse(key);
      if (!questionReplyFields.includes(name)) continue;
      if (keys.has(name)) return true;
      keys.add(name);
    }
  }
  return false;
}

function parseQuestionReplies(text) {
  const start = '<send_user_message_question_reply>';
  const end = '</send_user_message_question_reply>';
  const requestHeading = '\n## My request for Codex:\n';
  const edgeWhitespace = /^\p{White_Space}+|\p{White_Space}+$/gu;
  let body = text.replace(edgeWhitespace, '');
  if (body.startsWith('# Context from my IDE setup:\n')) {
    const requestStart = body.lastIndexOf(requestHeading);
    if (requestStart === -1) return null;
    body = body.slice(requestStart + requestHeading.length).replace(edgeWhitespace, '');
  }
  if (!body.startsWith(start) || !body.endsWith(end)) return null;

  const json = body.slice(start.length, -end.length);
  let payload;
  try {
    payload = JSON.parse(json);
  } catch {
    return null;
  }
  const batched = Array.isArray(payload);
  const replies = batched ? payload : [payload];
  if (!replies.length || !replies.every(reply => reply && typeof reply === 'object' && questionReplyFields.every(field =>
    Object.hasOwn(reply, field) && typeof reply[field] === 'string' && reply[field].isWellFormed())) ||
      hasDuplicateReplyFields(json, batched ? 2 : 1)) return null;
  return replies.map(({ questionItemId, question, answer }) => {
    const key = replyQuestionKey(questionItemId);
    return key ? { question, answer, key } : { question, answer };
  });
}

function validAsyncQuestion(question) {
  return question && typeof question === 'object' && typeof question.title === 'string' &&
    question.title.trim() && question.title.isWellFormed() &&
    Object.keys(question).every(field => field === 'title' || field === 'options') &&
    (question.options == null || (Array.isArray(question.options) &&
      question.options.every(option => typeof option === 'string' && option.isWellFormed())));
}

function publicAgentMessage(item, kind, allowTurnQuestions = false) {
  const entry = { id: item.id, kind, text: item.text };
  if (kind === 'answer') {
    const plan = /^<proposed_plan>([\s\S]+)<\/proposed_plan>$/.exec(item.text.trim());
    if (plan && !plan[1].includes('<proposed_plan>') && plan[1].trim()) entry.text = plan[1].trim();
  } else {
    const complete = /^::browser-complete\{title="([^"\n]+)"\}$/.exec(item.text.trim());
    if (complete) entry.text = complete[1];
  }
  if (!item.id || !item.id.isWellFormed()) return entry;
  const isAsync = item.delivery === 'async';
  const source = isAsync ? item.questions : allowTurnQuestions ? turnQuestions(item.text) : undefined;
  if (!Array.isArray(source) || !source.length || !source.every(validAsyncQuestion)) return entry;

  const questions = source.map(({ title, options }, index) => ({
    key: asyncQuestionKey(item.id, index), title, options: options ?? []
  }));
  if (!isAsync) return { ...entry, text: '', questions };
  const summary = questions.map(({ title, options }) => [title, ...options.map(option => `- ${option}`)].join('\n'))
    .join('\n\n');
  return { ...entry, text: item.text === summary ? '' : item.text, questions };
}

function turnHeartbeat(last, status) {
  if (last && (last.phase === 'final_answer' || (last.phase == null && status === 'completed')) &&
      typeof last.text === 'string') return heartbeat(last.text);
}

function publicItem(item, status, lastMessage, automation) {
  if (!visibleMessage(item)) return;
  if (item.type === 'userMessage' && Array.isArray(item.content)) {
    if (heartbeatInput(item, automation)) return;
    const texts = item.content.filter(part => part?.type === 'text' && typeof part.text === 'string');
    if (!texts.length && !item.content.some(part => part?.type === 'image' || part?.type === 'localImage')) return;
    const entry = { id: item.id, kind: 'user', text: texts.map(part => part.text).join('\n') };
    if (texts.length === 1 && item.content.every(part => part === texts[0] ||
        part?.type === 'skill' || part?.type === 'mention')) {
      const replies = parseQuestionReplies(entry.text);
      if (replies) {
        entry.replies = replies;
        entry.text = replies.map(({ question, answer }) => `${question}\n\n${answer}`).join('\n\n');
      }
    }
    if (typeof item.clientId === 'string' && clientIdPattern.test(item.clientId)) entry.clientId = item.clientId;
    return entry;
  }
  if (item.type === 'agentMessage' && typeof item.text === 'string') {
    if (item.phase === 'final_answer' || (item.phase == null && status === 'completed' && item === lastMessage)) {
      const result = item === lastMessage ? automation : heartbeat(item.text);
      if (result?.silent) return;
      if (result) return { id: item.id, kind: 'answer', automation: true, text: result.message };
      return publicAgentMessage(item, 'answer', status === 'completed' && item === lastMessage);
    }
    if (item.phase === 'partial_answer') return publicAgentMessage(item, 'answer');
    if (item.phase === 'commentary' || item.phase == null) return publicAgentMessage(item, 'progress');
  }
  if (item.type === 'imageGeneration' && item.status === 'completed' && item.failure == null) {
    return { id: item.id, kind: 'answer', text: '' };
  }
}

function editableMessage(turn) {
  if (turn?.status !== 'completed' || turn.error || turn.hidden || turn.restricted || !finalReplyId(turn.items)) return;
  const users = turn.items.filter(item => item?.type === 'userMessage');
  if (users.length !== 1) return;
  const [user] = users;
  if (!user.id || user.hidden || user.restricted || !visibleMessage(user) || !Array.isArray(user.content) || user.content.length !== 1) return;
  const [part] = user.content;
  if (part?.type !== 'text' || typeof part.text !== 'string' || !part.text.trim() ||
      part.text_elements?.length || part.textElements?.length || parseQuestionReplies(part.text) ||
      part.text.includes('[Codex Mobile 文件附件]') || part.text.includes('# Files mentioned by the user:') ||
      heartbeatInput(user, turnHeartbeat(lastVisibleAgentMessage(turn), turn.status))) return;
  return user;
}

export function finalReplyId(items) {
  const item = lastVisibleAgentMessage({ items });
  if (!item?.id || typeof item.id !== 'string' || !item.id.isWellFormed() ||
      item.hidden || item.restricted || (item.status != null && item.status !== 'completed') ||
      (item.phase != null && item.phase !== 'final_answer')) return;
  const entry = publicItem(item, 'completed', item, turnHeartbeat(item, 'completed'));
  if (entry?.kind === 'answer' && !entry.automation && (entry.text.trim() || entry.questions?.length)) return item.id;
}

export async function publicTurn(turn, publishImage, threadId, workspace = false) {
  const status = statuses.has(turn.status) ? turn.status : 'unknown';
  const items = [];
  const seen = new Set();
  const lastMessage = lastVisibleAgentMessage(turn);
  const automation = turnHeartbeat(lastMessage, status);
  for (const item of turn.items) {
    if (typeof item?.id !== 'string' || seen.has(item.id)) continue;
    const entry = publicItem(item, status, lastMessage, automation);
    if (!entry) continue;
    if (!publishImage) {
      if (entry.text || entry.questions?.length) {
        items.push(entry);
        seen.add(item.id);
      }
      continue;
    }
    const clipboard = workspace && item.type === 'userMessage' ? desktopClipboard(item) : undefined;
    if (clipboard) entry.text = clipboard.text;
    else await showAttachments(entry, threadId);
    if (workspace && !turn.hidden && !turn.restricted && entry.files &&
        turn.items.filter(other => other?.id === item.id).length === 1) {
      for (const source of uploadedDiffSources(item, entry)) {
        const preview = await publishImage(turn.id, item.id, source);
        if (preview?.token) (entry.diffPreviews ??= {})[source.index] = preview.token;
      }
    }
    const images = [];
    for (const source of messageImageSources(item, entry, clipboard)) {
      const image = await publishImage(turn.id, item.id, source);
      if (image) {
        if (!images.some(existing => existing.url === image.url)) images.push(image);
        if (item.type === 'imageGeneration') break;
      }
    }
    if (images.length) entry.images = images;
    if (clipboard && images.length < clipboard.paths.length) entry.missingImages = clipboard.paths.length - images.length;
    if (item.type === 'imageGeneration' && !images.length) continue;
    items.push(entry);
    seen.add(item.id);
  }
  return { id: turn.id, status, items };
}

function sharedUserText(value) {
  const text = peerText(value);
  // Omit the file header even when the matching localImage is missing.
  if (!/^\s*# Files (mentioned|pasted) by the user:/.test(text)) return text;
  const request = /^## My request(?: for Codex)?:[ \t]*\r?\n?/m.exec(text);
  return request ? text.slice(request.index + request[0].length) : '';
}

function sharedPinInput(turn, preserveSingle = false) {
  const items = turn.items.map(item => {
    if (item?.type !== 'userMessage' || !Array.isArray(item.content)) return item;
    // Public projection needs the original single text part to verify a file
    // trailer or clipboard image. Multiple parts must be cleaned before joining.
    if (preserveSingle && item.content.filter(part => part?.type === 'text').length <= 1) return item;
    const clipboard = desktopClipboard(item);
    const content = item.content.map(part => {
      if (part?.type !== 'text' || typeof part.text !== 'string') return part;
      return { type: 'text', text: sharedUserText(clipboard?.text ?? part.text) };
    });
    return { ...item, content };
  });
  return { ...turn, items };
}

async function sharedPinTurn(turn, ownsSubmission) {
  const view = await publicTurn(sharedPinInput(turn));
  const visible = await Promise.all(view.items.filter(item => item.text).map(async ({ id, kind, text, clientId }) => {
    // Only echo submission IDs that the viewing account can reconcile.
    if (kind === 'user' && clientId && await ownsSubmission?.(clientId)) return { id, kind, text, clientId };
    return { id, kind, text };
  }));
  return { id: view.id, status: view.status, items: visible };
}

// The list and the detail view must agree on which reply can be marked read.
async function replyFromTurn(turn, earliest, headOnly, imageVisible, textOnly = false) {
  if (!turn?.id || turn.status !== 'completed' || turn.error != null || turn.hidden || turn.restricted ||
      (turn.itemsView != null && turn.itemsView !== 'full')) return;
  const completedAt = Number.isSafeInteger(turn.completedAt) && turn.completedAt > 0 ? turn.completedAt * 1000 : 0;
  const lastMessage = lastVisibleAgentMessage(turn);
  const automation = turnHeartbeat(lastMessage, turn.status);
  if (automation?.silent) return;
  for (const item of turn.items.toReversed()) {
    if (typeof item?.id !== 'string' || !item.id ||
        (item.type !== 'agentMessage' && item.type !== 'imageGeneration')) continue;
    const at = Math.max(completedAt, Number.isSafeInteger(item.completedAtMs) ? item.completedAtMs : 0);
    if (!headOnly && (at < earliest || at <= 0)) continue;
    const entry = publicItem(item, turn.status, lastMessage, automation);
    if (entry?.kind !== 'answer') continue;
    if (textOnly && (item.type === 'imageGeneration' || !entry.text?.trim())) continue;
    if (item.type === 'imageGeneration') {
      if (!await imageVisible(item, entry)) continue;
    } else if (!entry.text.trim() && !entry.questions?.length) {
      continue;
    }
    const reply = { turnId: turn.id, itemId: item.id, at };
    if (!headOnly) reply.preview = (entry.text?.trim() || entry.questions?.[0]?.title || '图片回复').slice(0, 512);
    return reply;
  }
}

function hasSubmission(turns, clientId) {
  return turns.some(turn => turn.items.some(item => item?.type === 'userMessage' && item.clientId === clientId));
}

export function createGateway({ windows = process.platform === 'win32', windowsIndexHome, socket, guard, sharedGuard, sharedAvailable, identity, wake, allowedPins, allowPinnedSend = false, timeoutMs, transport: suppliedTransport,
  allowSharedPinWrites = false, allowSharedPinSession = false,
  images = createImageRegistry(), uploadStore = createUploadStore(), rolloutRoot = join(homedir(), '.codex', 'sessions') }) {
  const transport = suppliedTransport ?? createTransport(socket, { timeoutMs });
  // A catalog timeout must not disconnect pending conversation requests.
  const modelTransport = suppliedTransport ?? createTransport(socket, { timeoutMs });
  const historyTransport = suppliedTransport ?? createTransport(socket, { timeoutMs, historyOnly: true });
  const replyHistoryTransport = suppliedTransport ?? createTransport(socket, { timeoutMs, historyOnly: true });
  const taskHistoryTransport = suppliedTransport ?? createTransport(socket, { timeoutMs, historyOnly: true });
  const sharedEvents = createSharedEvents(sharedGuard ? openApprovalTrace() : undefined);
  const sharedTransport = sharedGuard && (suppliedTransport ?? createTransport(socket, {
    timeoutMs: timeoutMs ?? 15000, sharedOnly: true, sharedEvents
  }));
  const controls = sharedAvailable && sharedGuard && sharedControls({
    client: sharedTransport, identity, available: sharedAvailable, models: readModels, events: sharedEvents, guard: sharedGuard,
    prepareInput,
    recent: async () => (await threadPage({ limit: 100, useStateDbOnly: true })).data.filter(isOrdinary)
  });
  const pinReads = !!(controls && !windows && allowedPins);
  const sharedPinWrites = pinReads && allowSharedPinWrites === true;
  const sharedPinSession = sharedPinWrites && allowSharedPinSession === true;
  const pinCapabilities = { sharedPin: true, ...(sharedPinWrites && { sharedPinWritable: true }),
    ...(sharedPinSession && { sharedPinSession: true }) };
  const sessionAllowed = verify => sharedPinSession && typeof verify === 'function';
  const sending = new Set();
  const movingSections = new Set();
  const renaming = new Set();
  const historyReads = new Map();
  const historyPaths = new WeakMap();
  const historyWatches = new Set();
  const recentCreations = new Map();
  const imageReads = new Map();
  let modelsRead;
  let sharedModelsRead;
  let closed = false;

  async function query(method, params, channel = transport) {
    try {
      return await channel.request(method, params);
    } catch {
      throw failure(503, unavailable);
    }
  }

  async function loadModels() {
    let cursor = null;
    const seenCursors = new Set();
    const models = new Map();
    for (let index = 0; index < modelPageLimit; index += 1) {
      const response = await query('model/list', { cursor, limit: modelLimit, includeHidden: false }, modelTransport);
      const { data, nextCursor } = checkedPage({ nextCursor: null, ...response }, cursor, modelLimit);
      for (const entry of data) {
        if (entry?.hidden !== false) continue;
        const id = settingValue(entry.model);
        const displayName = settingValue(entry.displayName);
        if (!id || !displayName || !Array.isArray(entry.supportedReasoningEfforts) || models.has(id)) continue;
        const efforts = entry.supportedReasoningEfforts.map(option => settingValue(option?.reasoningEffort));
        models.set(id, { id, displayName, efforts: [...new Set(efforts.filter(Boolean))] });
      }
      if (nextCursor === null) return { models: [...models.values()] };
      if (seenCursors.has(nextCursor)) throw failure(502, unavailable);
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    throw failure(502, unavailable);
  }

  async function readModels(generation) {
    if (generation) {
      if (sharedModelsRead?.generation === generation && sharedModelsRead.expiresAt > performance.now()) {
        return sharedModelsRead.reading;
      }
      const entry = { generation, expiresAt: Infinity, reading: loadModels() };
      sharedModelsRead = entry;
      try {
        const result = await entry.reading;
        entry.expiresAt = performance.now() + sharedModelTtlMs;
        return result;
      } catch (error) {
        if (sharedModelsRead === entry) sharedModelsRead = undefined;
        throw error;
      }
    }
    if (modelsRead) return modelsRead;
    modelsRead = loadModels();
    try {
      return await modelsRead;
    } finally {
      modelsRead = undefined;
    }
  }

  let recencySupported = true;
  async function threadPage({ cursor = null, limit = listLimit, includedThreadIds, useStateDbOnly, projectId, cwd, chatsOnly = false, sortKey } = {},
    channel = transport) {
    const recent = sortKey ? sortKey === 'recency_at' : chatsOnly && recencySupported;
    const params = {
      cursor, limit, includedThreadIds, useStateDbOnly, projectId, cwd, sourceKinds: chatsOnly ? chatSources : sourceKinds, currentAccountOnly: true,
      modelProviders: [], archived: false, sortKey: recent ? 'recency_at' : 'updated_at', sortDirection: 'desc'
    };
    let response;
    try {
      response = await channel.request('thread/list', params);
    } catch (error) {
      // Never reuse a cursor from a different sort order.
      if (!recent || cursor || error?.rpcCode !== -32602) throw failure(503, unavailable);
      params.sortKey = 'updated_at';
      response = await query('thread/list', params, channel);
      if (!useStateDbOnly) recencySupported = false;
    }
    return { ...checkedPage(response, cursor, limit), readStates: response.readStates, sortKey: params.sortKey };
  }

  async function loadProjects(channel = transport) {
    let cursor = null;
    const seenCursors = new Set();
    const projects = new Map();
    for (let index = 0; index < projectPageLimit; index += 1) {
      const result = await query('project/list', { cursor, limit: projectLimit, sortKey: 'position' }, channel);
      const { data, nextCursor } = checkedPage(result, cursor, projectLimit);
      for (const project of data) {
        if (typeof project?.id !== 'string' || !threadIdPattern.test(project.id) ||
            typeof project.name !== 'string' || !project.name.trim()) throw failure(502, unavailable);
        const key = hashProjectKey(`project:${project.id}`);
        const previous = projects.get(key);
        if (previous && previous.id !== project.id) throw failure(502, unavailable);
        if (!previous) {
          const paths = Array.isArray(project.roots) ? project.roots.map(root => root?.path) : [];
          const validPaths = paths.filter(path => typeof path === 'string' && isAbsolute(path));
          projects.set(key, {
            id: project.id, name: project.name, roots: [...new Set(validPaths)],
            rootsKnown: Array.isArray(project.roots) && paths.length === validPaths.length
          });
        }
      }
      if (nextCursor === null) {
        return { projects: await orderProjectsFromDesktopState(projects, dirname(rolloutRoot)), complete: true };
      }
      if (seenCursors.has(nextCursor)) throw failure(502, unavailable);
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    return { projects, complete: false };
  }

  async function chatList(page, unique, extras) {
    // Preserve section order and keep the page's fresher read state for duplicates.
    const [pins, catalog] = extras ? await extras : [];
    const rows = new Map(pins?.threads.map(t => [t.id, t]));
    for (const [id, thread] of unique) if (!rows.has(id)) rows.set(id, thread);
    const projects = extras ? catalog : [...rows.values()].some(t => t.projectId)
      ? await loadProjects(modelTransport).catch(() => null) : null;
    const unreadIds = new Set();
    const threads = [];
    for (const thread of rows.values()) {
      const state = unique.has(thread.id) ? page.readStates : pins?.readStates;
      if (hasUnread(thread, state)) unreadIds.add(thread.id);
      const summary = sharedSummary(thread);
      const project = projects?.projects.get(summary.projectKey);
      if (project) summary.project = project.name.trim().slice(0, 120);
      threads.push(summary);
    }
    const result = { threads, unreadIds, nextCursor: page.nextCursor };
    if (extras && projects?.complete) {
      // Legacy chats have only cwd. Never guess when two projects share a root.
      const owners = new Map();
      for (const [key, project] of projects.projects) {
        for (const root of project.roots) owners.set(root, owners.has(root) ? null : key);
      }
      result.projects = [...projects.projects].map(([key, project]) => ({
        key, name: project.name.trim().slice(0, 120),
        aliases: project.roots.filter(root => owners.get(root) === key && !temporaryDirectory(root))
          .map(root => hashProjectKey(`cwd:${root}`))
      }));
    }
    return result;
  }

  async function verifiedIndexRows(rows, account) {
    const ids = [...new Set(rows.map(row => row.id))];
    const index = await readWindowsIndex(windowsIndexHome, account, ids).catch(() => null);
    if (!index || rows.some(row => {
      const entry = index.get(row.id);
      return row.attachedToThreadId != null || !entry || !row.path ||
        entry.source !== row.source || entry.path !== row.path;
    })) return false;
    for (let i = 0; i < ids.length; i += 6) {
      const headers = await Promise.all(ids.slice(i, i + 6).map(id =>
        readWindowsHeader({ home: windowsIndexHome, path: index.get(id).path, id })));
      if (headers.some(h => !h || h.userId !== account.userId || h.accountId !== account.accountId)) return false;
    }
    return true;
  }

  async function previewList(account) {
    const [page, pins, projects] = await Promise.all([
      threadPage({ chatsOnly: true, useStateDbOnly: true }),
      sharedPins(),
      loadProjects(modelTransport).catch(() => null)
    ]);
    const recent = page.data.filter(t => isOrdinary(t) && chatSources.includes(t.source));
    // Check both copies of pinned rows before deduplication. A preview never
    // supplies a cursor for the subsequent full discovery chain.
    if (!recent.length || !await verifiedIndexRows([...recent, ...pins.threads], account)) return null;
    return chatList({ ...page, nextCursor: null }, new Map(recent.map(t => [t.id, t])), [pins, projects]);
  }

  // Replay the index from its own head. Discovery cursors never enter this
  // chain, and no raw index cursor is returned to a discovery caller.
  async function indexExtension(account, depth) {
    const pins = await sharedPins();
    const evidence = [...pins.threads];
    const prefix = [];
    const seen = new Set();
    let cursor = null, sortKey;
    for (let n = 0; n <= depth; n++) {
      const page = await threadPage({ cursor, sortKey, chatsOnly: true, useStateDbOnly: true });
      sortKey = page.sortKey;
      const rows = page.data.filter(t => isOrdinary(t) && chatSources.includes(t.source));
      evidence.push(...rows);
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) return null;
      if (n === depth) {
        if ((!rows.length && !cursor) || !await verifiedIndexRows(evidence, account)) return null;
        const result = await chatList(page, new Map(rows.map(t => [t.id, t])));
        return { ...result, prefix, nextCursor: cursor ? 'index:' + createHash('sha256').update(cursor).digest('hex') : null };
      }
      if (!cursor) return null;
      seen.add(cursor);
      prefix.push([...new Set([...(n ? [] : pins.threads), ...rows].map(t => t.id))]);
    }
  }

  // Desktop may ignore includedThreadIds and return the newest rows. A fresh
  // index page avoids a rollout scan, but is never sufficient proof of access.
  async function indexedReadScope(id) {
    const page = await threadPage({ limit: listLimit, includedThreadIds: [id], useStateDbOnly: true })
      .catch(() => null);
    if (!page) return;
    const thread = page.data.find(t => t?.id === id);
    if (!isOrdinary(thread) || thread.attachedToThreadId != null || !thread.path) return;
    const account = await identity(sharedTransport);
    if (!await verifiedIndexRows([thread], account)) return;
    return { thread, scope: 'current', unread: hasUnread(thread, page.readStates) };
  }

  async function freshlyCreatedScope(id) {
    const created = recentCreations.get(id);
    if (!created || created.epoch !== sharedEvents.epoch || created.until <= performance.now()) return;
    const account = await identity(sharedTransport);
    const index = await readWindowsIndex(windowsIndexHome, account, id).catch(() => null);
    const entry = index?.get(id);
    if (!entry) return false;
    // The shared app-server acknowledged this creation. Its discovery list can lag
    // behind the exact state DB row while the first turn is already running.
    const thread = await readThread(id).catch(() => null);
    if (!thread || thread.source !== entry.source || thread.path !== entry.path ||
        !await verifiedIndexRows([thread], account) || created.epoch !== sharedEvents.epoch) return false;
    return { thread, scope: 'current' };
  }

  async function currentScope(id, sharedRead = false) {
    if (sharedRead && windows && windowsIndexHome) {
      const indexed = await indexedReadScope(id);
      if (indexed) return indexed;
      const created = await freshlyCreatedScope(id);
      if (created !== undefined) return created;
    }
    // thread/read can load metadata for archived threads. Use the discovery filters for access.
    const match = page => {
      const thread = page.data.find(t => isOrdinary(t) && t.id === id);
      if (thread) return { thread, scope: 'current', unread: hasUnread(thread, page.readStates) };
    };
    const direct = match(await threadPage({ limit: 1, includedThreadIds: [id] }));
    if (direct) return direct;
    if (!windows) return false;
    // Windows builds can miss a targeted lookup. Recheck fresh discovery
    // pages under the same account filters, never a cached sidebar entry.
    const seen = new Set();
    let cursor = null;
    for (let n = 0; n < 100; n++) {
      const page = await threadPage({ cursor });
      const found = match(page);
      if (found) return found;
      if (!page.nextCursor) return false;
      if (seen.has(page.nextCursor)) break;
      cursor = page.nextCursor;
      seen.add(cursor);
    }
    throw failure(503, unavailable);
  }

  // Only native pins opt standalone exec threads into shared chat discovery.
  async function sharedPins() {
    const pins = await pinnedThreads(true);
    return { ...pins, threads: pins.threads.filter(t => t.source !== 'exec' || t.attachedToThreadId == null) };
  }

  async function pinnedThreads(currentAccountOnly, id) {
    const limit = id ? 1 : 100;
    const response = await query('thread/list', {
      limit, currentAccountOnly, archived: false, sourceKinds,
      sectionId: pinnedSection, sortKey: 'section_position', useStateDbOnly: true, modelProviders: [],
      ...(id ? { includedThreadIds: [id] } : {})
    });
    const { data, nextCursor } = checkedPage(response, null, limit);
    if (id && nextCursor !== null) throw failure(502, unavailable);
    const threads = data.filter(thread => isOrdinary(thread) && sectionPinState(thread.section) === true);
    return { threads, nextCursor, readStates: response.readStates };
  }

  async function authorizedPins(threads, forDisplay = false) {
    const candidates = threads.filter(thread => isPinEligible(thread) && thread.attachedToThreadId == null);
    if (!candidates.length) return [];
    const viewer = await identity(sharedTransport);
    const missingName = thread => typeof thread.name !== 'string' || !thread.name.trim() || thread.name.trim() === '未命名会话';
    const names = forDisplay && candidates.some(missingName) ? new Map() : undefined;
    const ids = await allowedPins(candidates.map(thread => thread.id), viewer, names);
    if (!(ids instanceof Set)) throw failure(503, unavailable);
    if (!ids.size) return [];
    const current = await identity(sharedTransport);
    if (viewer.userId !== current.userId || viewer.accountId !== current.accountId ||
        viewer.sessionId !== current.sessionId) return [];
    const authorized = candidates.filter(thread => ids.has(thread.id));
    if (!names) return authorized;
    // Keep derived titles separate from names used by notifications and write verification.
    return authorized.map(thread => {
      const pinDisplayTitle = names.get(thread.id);
      return pinDisplayTitle && missingName(thread) ? { ...thread, pinDisplayTitle } : thread;
    });
  }

  function pinSummary(thread) {
    const { id, title, updatedAt, running } = desktopSummary(thread);
    return { id, title: thread.pinDisplayTitle ?? title, updatedAt, pinned: true, canPin: sharedPinWrites,
      ...(running !== undefined && { running }), ...pinCapabilities };
  }

  // Sorting must not mark a reply read, publish media, or use the notification cutoff.
  const maxPinTimes = 256;
  const pinTimes = new Map();
  async function pinTime(thread, revision) {
    const version = JSON.stringify([thread.updatedAt, revision, thread.status?.type, sharedEvents.epoch]);
    const cached = pinTimes.get(thread.id);
    if (cached?.version === version && cached.until > Date.now()) return cached.result;
    const entry = { version, until: Infinity };
    const slot = lane++ % pageReads.length;
    entry.result = pageReads[slot].then(async () => {
      const seen = new Set();
      let cursor = null;
      do {
        const page = await turnPage(thread.id, cursor, replyTurnLimit, replyHistoryTransport);
        for (const turn of page.data) {
          const reply = await replyFromTurn(turn, 0, true, async () => sharedPinSession, !sharedPinSession);
          if (reply?.at) return reply.at;
        }
        cursor = page.nextCursor;
        if (seen.has(cursor)) break;
        seen.add(cursor);
      } while (cursor !== null);
      return 0;
    }).catch(() => 0).finally(() => { entry.until = Date.now() + 15000; });
    pageReads[slot] = entry.result;
    pinTimes.set(thread.id, entry);
    if (pinTimes.size > maxPinTimes) pinTimes.delete(pinTimes.keys().next().value);
    return entry.result;
  }

  async function withSharedPins(page, receiptMissing) {
    try {
      const current = new Map(page.threads.map(row => [row.id, row]));
      const all = await pinnedThreads(false);
      let allowed = await authorizedPins(all.threads, true);
      const unread = new Map();
      const times = new Map();
      if (receiptMissing && allowed.length) {
        const rows = allowed.map(t => notificationRow(t, all.readStates));
        const replies = await readPinPage(rows);
        for (const reply of replies) {
          if (reply.at) times.set(reply.thread.id, reply.at);
          if (await receiptMissing(reply.thread.id, reply)) unread.set(reply.thread.id, reply);
        }
      }
      if (allowed.length > 1) {
        await Promise.all(allowed.map(async thread => {
          if (times.has(thread.id)) return;
          times.set(thread.id, await pinTime(thread, all.readStates?.[thread.id]?.revision));
        }));
      }
      if (allowed.length && (receiptMissing || allowed.length > 1)) {
        // Reads can outlive a grant. Recheck before exposing a summary or its position.
        const live = new Set((await notificationPins()).map(row => row.id));
        allowed = allowed.filter(row => live.has(row.id));
        for (const key of times.keys()) if (!live.has(key)) times.delete(key);
      }
      const extra = allowed.filter(thread => !current.has(thread.id));
      const ids = new Set(allowed.map(row => row.id));
      const ordered = new Map();
      for (const thread of extra) current.set(thread.id, pinSummary(thread));
      for (const [id, { turnId, itemId }] of unread) {
        if (ids.has(id)) current.get(id).unreadReply = { turnId, itemId };
      }
      for (const { id } of [...all.threads].sort((a, b) => (times.get(b.id) || 0) - (times.get(a.id) || 0))) {
        const row = current.get(id);
        if (row?.pinned) ordered.set(id, row);
      }
      for (const row of page.threads) ordered.set(row.id, row);
      return { ...page, threads: [...ordered.values()] };
    } catch {
      // An unavailable pin database or login session must not block current-account discovery.
      return page;
    }
  }

  async function readScope(id, includePins = true, sharedRead = false) {
    const current = await currentScope(id, sharedRead);
    if (current) return current;
    if (includePins && allowedPins) {
      const { threads } = await pinnedThreads(false, id);
      const authorized = await authorizedPins(threads.filter(thread => thread.id === id));
      if (authorized.length) return { scope: 'other', pin: authorized[0] };
    }
    throw failure(404, '找不到当前可访问的会话。');
  }

  async function readablePin(id) {
    if (pinReads) {
      const { threads } = await pinnedThreads(false, id);
      const [pin] = await authorizedPins(threads.filter(row => row.id === id), true);
      return pin;
    }
  }

  async function requireSharedPin(id) {
    const pin = sharedPinWrites && await readablePin(id);
    if (pin) return pin;
    throw failure(404, '找不到当前可访问的置顶会话。');
  }

  // A workspace generation can stay valid after an unpin. Check both permissions
  // at the point of use, including after uploads, resumes and media reads.
  async function verifyScope(id, scope, verify) {
    await verify?.();
    if (scope === 'other') await requireSharedPin(id);
  }

  async function imageProject(thread, channel = transport) {
    const unknown = { root: null, cwd: null };
    if (typeof thread?.cwd !== 'string' || !isAbsolute(thread.cwd)) return unknown;
    const cwd = resolve(thread.cwd);
    if (cwd === dirname(cwd)) return unknown;
    const { projects, complete } = await loadProjects(channel);
    if (typeof thread.projectId === 'string' && threadIdPattern.test(thread.projectId)) {
      const project = projects.get(hashProjectKey(`project:${thread.projectId}`));
      if (!project?.rootsKnown) return unknown;
      const roots = project.roots.map(path => resolve(path)).filter(root => {
        const path = relative(root, cwd);
        return root !== dirname(root) && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
      });
      const [root] = roots.sort((a, b) => b.length - a.length);
      return root ? { root, cwd } : unknown;
    }
    if (thread.projectId != null || !complete) return unknown;
    const peers = [...projects.values()].filter(project => project.roots.includes(cwd));
    if (peers.length && peers.every(project => project.rootsKnown &&
        (peers.length === 1 || (project.roots.length === 1 && project.name === peers[0].name)))) {
      return { root: cwd, cwd };
    }
    return unknown;
  }

  async function readPinThread(id) {
    const direct = await threadPage({ limit: windows ? 100 : 1, includedThreadIds: [id], useStateDbOnly: true });
    let thread = direct.data.find(row => row?.id === id);
    if (windows && !thread) {
      // Desktop can ignore includedThreadIds. Start a fresh, account-scoped
      // cursor chain without that filter for both preflight and reconciliation.
      const seen = new Set();
      let cursor = null;
      for (;;) {
        const page = await threadPage({ cursor, limit: 100, useStateDbOnly: true });
        thread = page.data.find(row => row?.id === id);
        if (thread || !page.nextCursor) break;
        cursor = page.nextCursor;
        if (seen.has(cursor) || seen.size >= pinLookupPageLimit - 1) throw failure(503, unavailable);
        seen.add(cursor);
      }
    }
    if (!isPinEligible(thread)) {
      throw failure(404, '找不到当前可访问的会话。');
    }
    return thread;
  }

  function movablePinState(thread, shared) {
    const state = sectionPinState(thread.section);
    if (state === undefined) throw failure(409, '无法确认会话分组，或会话已属于其他分组。');
    if (shared && (thread.attachedToThreadId != null || sending.has(thread.id) || renaming.has(thread.id))) throw failure(409, '当前会话暂时无法更新置顶。');
    if (thread.status?.type !== 'notLoaded' && !(shared && ['idle', 'active'].includes(thread.status?.type))) {
      throw failure(409, '会话正在使用或状态未确认，请稍后再更新置顶。');
    }
    return state;
  }

  // After a successful unpin the row immediately loses shared access. Only
  // check the exact moved ID's section for reconciliation, never return its data.
  async function unpinReceipt(id) {
    const page = checkedPage(await query('thread/list', {
      limit: 1, currentAccountOnly: false, archived: false, sourceKinds, useStateDbOnly: true,
      modelProviders: [], includedThreadIds: [id]
    }), null, 1);
    const row = page.data[0];
    if (!page.nextCursor && row?.id === id && isPinEligible(row) && row.attachedToThreadId == null) {
      return { id, section: row.section };
    }
  }

  async function pinOrderMatches(id, beforeThreadId) {
    const { threads, nextCursor } = await pinnedThreads(false);
    const index = threads.findIndex(row => row.id === id);
    if (index < 0) return false;
    return beforeThreadId === null
      ? !nextCursor && index === threads.length - 1
      : threads[index + 1]?.id === beforeThreadId;
  }

  async function turnPage(id, cursor = null, limit = historyLimit, channel = historyTransport, itemsView = 'full') {
    let response;
    try {
      response = await channel.request('thread/turns/list', {
        threadId: id, cursor, limit, sortDirection: 'desc', itemsView
      });
    } catch (error) {
      if (error?.responseTooLarge === true && limit > 1) {
        return turnPage(id, cursor, Math.floor(limit / 2), channel, itemsView);
      }
      throw failure(503, unavailable);
    }
    const page = checkedPage(response, cursor, limit);
    if (!page.data.every(turn => typeof turn?.id === 'string' && Array.isArray(turn.items))) {
      throw failure(502, unavailable);
    }
    return page;
  }

  async function listReplyThreads() {
    const { data, readStates } = await threadPage({ useStateDbOnly: true }, modelTransport);
    return data.filter(thread => isOrdinary(thread) && thread.attachedToThreadId == null)
      .map(thread => ({
        thread: threadSummary(thread),
        revision: readStates?.[thread.id]?.revision,
        imageContext: { cwd: thread.cwd, projectId: thread.projectId }
      }));
  }

  async function readReply(id, earliest, imageContext, headOnly = false, textOnly = false) {
    let cursor = null;
    const seenCursors = new Set();
    let projectRead;
    const project = () => (projectRead ??= imageProject(imageContext, modelTransport)
      .catch(() => ({ root: null, cwd: null })));
    for (let index = 0; index < (headOnly ? 1 : replyPageLimit); index += 1) {
      const { data, nextCursor } = await turnPage(id, cursor, headOnly ? 1 : replyTurnLimit, replyHistoryTransport);
      for (const turn of data) {
        const reply = await replyFromTurn(turn, earliest, headOnly, async (item, entry) => {
          for (const source of messageImageSources(item, entry)) {
            if (await images.publish({ id, turnId: turn.id, itemId: item.id, source, project })) return true;
          }
          return false;
        }, textOnly);
        if (reply) return reply;
      }
      if (nextCursor === null) break;
      if (seenCursors.has(nextCursor)) throw failure(502, unavailable);
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
  }

  const replies = createReplyFeed({ listThreads: listReplyThreads, readReply });
  let sharedFeed;
  async function sharedReplies(details) {
    const key = JSON.stringify([await identity(sharedTransport), sharedEvents.epoch]);
    if (sharedFeed?.key !== key) {
      sharedFeed = { key, read: createReplyFeed({
        listThreads: listReplyThreads,
        readReply
      }) };
    }
    return sharedFeed.read(details);
  }

  // Desktop can ignore includedThreadIds. Walk a bounded, independent index
  // cursor chain once for the page instead of rediscovering each older chat.
  async function indexedUnread(threads, account) {
    const wanted = new Set(threads.map(row => row.id));
    const verified = new Map();
    const seen = new Set();
    let cursor = null, sortKey;
    for (let n = 0; n < 5 && wanted.size; n++) {
      const page = await threadPage({ cursor, sortKey, limit: 100, chatsOnly: true, useStateDbOnly: true });
      sortKey = page.sortKey;
      const rows = page.data.filter(t => isOrdinary(t) && chatSources.includes(t.source) && wanted.has(t.id));
      if (rows.length && await verifiedIndexRows(rows, account)) {
        for (const row of rows) {
          verified.set(row.id, hasUnread(row, page.readStates));
          wanted.delete(row.id);
        }
      }
      cursor = page.nextCursor;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    return verified;
  }

  let pinSince = Promise.resolve(Date.now());
  async function freshPinReply(reply) {
    if (reply?.at >= await pinSince) return reply;
  }

  // Neither Desktop's read cursor nor the sender identifies who saw a shared
  // reply. Only the viewing account's receipt can clear it after activation.
  async function notificationReply(id, allowNative = false) {
    const access = await readScope(id, pinReads);
    const pin = access.pin || (pinReads && access.thread?.section?.id === pinnedSection && await readablePin(id));
    if (!pin && !access.unread) return;
    const reply = await readReply(id, 0, undefined, true, !!access.pin && !sharedPinSession);
    if (!pin) return reply;
    if (!await readablePin(id)) return;
    return allowNative && access.unread ? reply : freshPinReply(reply);
  }

  function notificationRow(t, readStates) {
    return {
      id: t.id, name: t.name, updatedAt: t.updatedAt, revision: readStates?.[t.id]?.revision,
      unread: hasUnread(t, readStates),
      ...(pinReads && sectionPinState(t.section) === true && { privatePin: true }),
      status: t.status?.type === 'active' ? activeStatus(t.status.activeFlags) : t.status?.type
    };
  }

  async function notificationPins() {
    const { threads, readStates } = await pinnedThreads(false);
    return (await authorizedPins(threads)).map(t => ({
      ...notificationRow(t, readStates), notificationPin: true, unread: true
    }));
  }

  let pageCache;
  const pageReads = Array(4).fill(Promise.resolve());
  let lane = 0;
  // Cache only reply identifiers, never grants or read receipts. Both callers
  // validate the complete set of pins before and after this bounded lookup.
  let pinCache;
  async function readPinPage(rows) {
    const key = JSON.stringify([await identity(sharedTransport), sharedEvents.epoch]);
    if (pinCache?.key !== key) pinCache = { key, entries: new Map() };
    const { entries } = pinCache;
    const since = await pinSince;
    const pending = rows.map(thread => {
      if (thread.updatedAt > 0 && thread.updatedAt * 1000 + 999 < since) return;
      const cached = entries.get(thread.id);
      const version = JSON.stringify([thread.updatedAt, thread.revision, thread.status]);
      if (cached?.version === version && cached.until > Date.now()) return cached.result;
      const slot = lane++ % pageReads.length;
      const entry = { version, until: Infinity };
      entry.result = pageReads[slot].then(async () => {
        const restricted = !sharedPinSession && !await currentScope(thread.id);
        const reply = await freshPinReply(await readReply(thread.id, 0, undefined, true, restricted));
        entry.until = thread.updatedAt > 0 && thread.updatedAt * 1000 < Date.now() - 2000 ? Date.now() + 15000 : 0;
        return reply && { thread: { id: thread.id }, ...reply };
      }).catch(() => { entry.until = 0; });
      pageReads[slot] = entry.result;
      entries.set(thread.id, entry);
      if (entries.size > 256) entries.delete(entries.keys().next().value);
      return entry.result;
    });
    return (await Promise.all(pending)).filter(Boolean);
  }

  async function pageReplies(threads, { indexed = false, receipt = false } = {}) {
    if (pinReads && threads.some(t => t.notificationPin)) {
      const wanted = new Set(threads.filter(t => t.notificationPin).map(row => row.id));
      const rows = (await notificationPins()).filter(t => wanted.has(t.id));
      const replies = await readPinPage(rows);
      const regular = threads.filter(t => !t.notificationPin);
      const own = regular.length ? await pageReplies(regular, { indexed }) : [];
      const live = new Set((await notificationPins()).map(row => row.id));
      return own.concat(replies.filter(row => live.has(row.thread.id)));
    }
    const account = await identity(sharedTransport);
    const key = JSON.stringify([account, sharedEvents.epoch]);
    let batch;
    if (pageCache?.key !== key) pageCache = { key, entries: new Map() };
    const { entries } = pageCache;
    const pending = threads.map(thread => {
      // Without a list timestamp, recheck Desktop read state on every request.
      const cacheable = !receipt && thread.updatedAt > 0 && !thread.running;
      const cached = cacheable && entries.get(thread.id);
      if (cached && cached.updatedAt === thread.updatedAt && cached.until > Date.now()) return cached.result;
      const entry = { updatedAt: thread.updatedAt, until: Infinity };
      const slot = lane++ % pageReads.length;
      entry.result = pageReads[slot].then(async () => {
        if (pinReads && receipt) {
          const reply = await notificationReply(thread.id, true);
          return reply && { thread, ...reply };
        }
        // A missing local receipt alone does not imply a new reply.
        let unread;
        if (indexed && windows && windowsIndexHome && threads.length > 1) {
          batch ??= indexedUnread(threads, account).catch(() => new Map());
          unread = (await batch).get(thread.id);
        }
        if (unread === undefined) unread = (await readScope(thread.id, false, indexed)).unread;
        if (!unread) {
          entry.until = 0;
          return;
        }
        const reply = await readReply(thread.id, 0, undefined, true);
        entry.until = Date.now() + 15000;
        return reply && { thread, ...reply };
      }).catch(() => {
        entry.until = 0;
      });
      pageReads[slot] = entry.result;
      if (cacheable) entries.set(thread.id, entry);
      else entries.delete(thread.id);
      if (entries.size > 512) entries.delete(entries.keys().next().value);
      return entry.result;
    });
    return (await Promise.all(pending)).filter(Boolean);
  }

  async function listTaskThreads() {
    let cursor = null;
    const seenCursors = new Set();
    const threads = new Map();
    for (let index = 0; index < taskListPageLimit; index += 1) {
      const { data, nextCursor, readStates } = await threadPage({ cursor, useStateDbOnly: true }, modelTransport);
      const observedAt = Date.now();
      for (const thread of data) {
        if (!isOrdinary(thread) || thread.attachedToThreadId != null || threads.has(thread.id)) continue;
        threads.set(thread.id, {
          thread: threadSummary(thread), runtime: thread.status, observedAt, revision: readStates?.[thread.id]?.revision
        });
        if (threads.size === listLimit) return [...threads.values()];
      }
      if (nextCursor === null) break;
      if (seenCursors.has(nextCursor)) throw failure(502, unavailable);
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    return [...threads.values()];
  }

  async function readTaskTurn(id) {
    const { data: [turn] } = await turnPage(id, null, 1, taskHistoryTransport, 'summary');
    if (!turn?.id.trim()) return;
    if (turn.status === 'completed') {
      if (turn.error != null || (turn.itemsView != null && !['summary', 'full'].includes(turn.itemsView))) return;
      const lastMessage = lastVisibleAgentMessage(turn);
      if (!lastMessage && turn.items.some(item => item?.type === 'agentMessage')) return;
      if (turnHeartbeat(lastMessage, turn.status)?.silent) {
        return { id: turn.id, status: turn.status, silent: true };
      }
    }
    return { id: turn.id, status: turn.status, completedAt: turn.completedAt };
  }

  const tasks = createTaskFeed({ listThreads: listTaskThreads, readTurn: readTaskTurn });

  function createTaskNotifications() {
    let activeTurns = new Map();
    let terminalTurns = new Map();
    let pending;

    async function refresh() {
      const { data, readStates } = await notificationPage();
      const now = Date.now();
      const active = new Map();
      const terminal = new Map();
      const events = [];
      const distinct = new Map(data.filter(t => isOrdinary(t) && chatSources.includes(t.source) &&
        t.attachedToThreadId == null).map(t => [t.id, t]));
      const rows = distinct.values();
      await Promise.all(Array.from({ length: 2 }, async () => {
        for (const thread of rows) {
          const { id, status } = thread;
          const updatedAt = taskTime(thread.updatedAt, now);
          const previous = activeTurns.get(id);
          const running = status?.type === 'active' && Array.isArray(status.activeFlags) &&
            activeStatus(status.activeFlags) === 'running';
          const ended = ['idle', 'notLoaded'].includes(status?.type) && updatedAt >= now - taskNoticeWindow;
          if (status?.type === 'active' && previous) active.set(id, previous);
          if (!running && !ended) continue;
          const key = JSON.stringify([status.type, updatedAt, readStates?.[id]?.revision]);
          const cached = terminalTurns.get(id);
          if (ended && cached?.key === key && cached.until > now) {
            terminal.set(id, cached);
            if (cached.event?.at >= now - taskNoticeWindow) events.push(cached.event);
            continue;
          }
          const page = await turnPage(id, null, 1, taskHistoryTransport, 'summary').catch(() => null);
          const turn = page?.data[0];
          if (!turn?.id.trim() || turn.hidden || turn.restricted) continue;
          if (running && turn.status === 'inProgress') {
            const startedAt = taskTime(turn.startedAt, now) ??
              (previous?.turnId === turn.id ? previous.startedAt : now);
            active.set(id, { turnId: turn.id, startedAt });
            const firstDue = startedAt + firstLongRunningNotice;
            if (now >= firstDue) {
              const slot = Math.floor((now - firstDue) / longRunningNoticeInterval);
              events.push({ threadId: id, turnId: turn.id, kind: 'longRunning',
                slot, at: firstDue + slot * longRunningNoticeInterval });
            }
          } else if (ended) {
            let event;
            let at = taskTime(turn.completedAt, now);
            if (turn.status === 'interrupted' && at === undefined) {
              // Unloaded history can reconstruct unfinished work as interrupted.
              const record = thread.path && await readWindowsEvent({
                home: dirname(dirname(rolloutRoot)), path: thread.path, id
              });
              if (record?.type !== 'turn_aborted' || record.turnId !== turn.id) continue;
              at = updatedAt;
            }
            if (turn.status === 'failed' || turn.status === 'interrupted') {
              at ??= updatedAt;
              event = { threadId: id, turnId: turn.id, kind: turn.status, at };
              if (at >= now - taskNoticeWindow) events.push(event);
            }
            if (turn.status !== 'inProgress' && updatedAt < now - 2000) {
              terminal.set(id, { key, until: now + 60_000, event });
            }
          }
        }
      }));
      activeTurns = active;
      terminalTurns = terminal;
      events.sort((a, b) => b.at - a.at || a.threadId.localeCompare(b.threadId));
      return { events, titles: new Map([...distinct].map(([id, thread]) =>
        [id, pinReads && sectionPinState(thread.section) === true ? undefined : thread.name])) };
    }

    return async function taskNotifications(details) {
      pending ??= refresh().finally(() => { pending = undefined; });
      const { events, titles } = await pending;
      return { events: details === true ? events.map(event => ({ ...event, title: titles.get(event.threadId) })) : events };
    };
  }

  const notificationPage = () => threadPage({ limit: 50, useStateDbOnly: true, chatsOnly: true }, modelTransport);
  const taskNotifications = createTaskNotifications();
  let sharedTaskFeed;
  async function sharedTaskNotifications(details) {
    const key = JSON.stringify([await identity(sharedTransport), sharedEvents.epoch]);
    if (sharedTaskFeed?.key !== key) sharedTaskFeed = { key, read: createTaskNotifications() };
    return sharedTaskFeed.read(details);
  }

  async function queuePage(id, limit = 1) {
    const response = await query('thread/queue/list', { threadId: id, limit });
    return checkedPage(response, null, limit);
  }

  async function verifyDesktop(id) {
    try {
      const result = await guard(id);
      if (result?.ok === true) return;
      return typeof result?.reason === 'string' && result.reason.trim() ? result.reason : unavailable;
    } catch {
      return unavailable;
    }
  }

  async function readThread(id) {
    const { thread } = (await query('thread/read', { threadId: id, includeTurns: false })) ?? {};
    return isOrdinary(thread) && thread.id === id ? thread : null;
  }

  function pinnedWriteRestriction(thread) {
    if (!isPinEligible(thread) || thread.attachedToThreadId != null ||
        sectionPinState(thread.section) !== true || thread.canAcceptDirectInput === false) {
      return '无法确认该置顶会话允许写入。';
    }
    if (thread.status?.type !== 'notLoaded') return '官方共享进程正在使用该会话。';
    return '';
  }

  async function writeRestriction(id, latest, queue, pin, read = readThread) {
    if (latest?.status !== 'completed') return '须确认最近一轮已完成后才能发送。';
    if (queue.data.length || queue.nextCursor !== null) return '该会话已有消息排队。';
    const restriction = await verifyDesktop(id);
    if (restriction) return restriction;
    const thread = await read(id);
    if (!thread) return '无法确认该会话允许写入。';
    if (pin) return pinnedWriteRestriction(pin) || pinnedWriteRestriction(thread);
    if (thread.status?.type !== 'notLoaded') return '官方共享进程正在使用该会话。';
    return '';
  }

  async function checkSubmission(id, clientId, expectedScope, expectedTurnId) {
    const { scope, pin } = await readScope(id, allowPinnedSend === true);
    if (expectedScope && scope !== expectedScope) throw failure(404, '找不到当前可访问的会话。');
    const { data: turns } = await turnPage(id);
    if (hasSubmission(turns, clientId)) return null;
    if (expectedTurnId && turns[0]?.id !== expectedTurnId) throw failure(409, '会话已更新，请重新核对建议。');
    if (turns[0]?.status !== 'completed') throw failure(409, '须确认最近一轮已完成后才能发送。');
    const queue = await queuePage(id);
    if (queue.data.some(item => item?.clientUserMessageId === clientId)) return null;
    const reason = await writeRestriction(id, turns[0], queue, pin);
    if (reason) throw failure(409, reason);
    return scope;
  }

  async function recheckPinnedSend(id) {
    const { pin } = await readScope(id);
    if (!pin) throw failure(404, '找不到当前可访问的会话。');
    const reason = pinnedWriteRestriction(pin) || await verifyDesktop(id);
    if (reason) throw failure(409, reason);
  }

  // Never translate a stale shared action into an independent queue submission.
  function directInputState(thread, latest) {
    if (!thread || thread.attachedToThreadId != null) return null;
    // Before resume the server reports null. A loaded thread must explicitly
    // accept input on the second check before turn/start can be dispatched.
    const unloaded = thread.status?.type === 'notLoaded';
    if (thread.canAcceptDirectInput !== true && !(unloaded && thread.canAcceptDirectInput === null)) return null;
    const active = latest.status === 'inProgress' && thread.status?.type === 'active';
    const idle = ['completed', 'failed', 'interrupted'].includes(latest.status) &&
      ['idle', 'notLoaded'].includes(thread.status?.type);
    if (!active && !idle) return null;
    return { turnId: latest.id, active, unloaded };
  }

  const hasQueuedInput = queue => queue.data.length > 0 || queue.nextCursor !== null;
  const queueBlocked = '已有消息排队，队列清空后可发送新消息。';

  async function sharedState(id, latest, read = readThread) {
    if (!sharedGuard || !latest?.id || !(await sharedGuard(id)).ok) return null;
    const state = directInputState(await read(id), latest);
    if (!state) return null;
    return { ...state, queued: hasQueuedInput(await queuePage(id)) };
  }

  async function checkShared(id, action, turnId, clientId, includePins = false) {
    const { scope } = await readScope(id, includePins);
    const { data } = clientId ? await turnPage(id) : await turnPage(id, null, 1, historyTransport, 'notLoaded');
    if (clientId && hasSubmission(data, clientId)) return null;
    const conflict = () => failure(409, '共享连接或当前轮次已变化，请刷新会话后重试。');
    const latest = data[0];
    if (!sharedGuard || !latest?.id || latest.id !== turnId) throw conflict();
    const [guardResult, thread, queue] = await Promise.allSettled([sharedGuard(id), readThread(id), queuePage(id)]);
    if (guardResult.status === 'rejected') throw guardResult.reason;
    if (!guardResult.value.ok) throw conflict();
    if (thread.status === 'rejected') throw thread.reason;
    const state = directInputState(thread.value, latest);
    if (!state) throw conflict();
    if (queue.status === 'rejected') throw queue.reason;
    if (state.active !== !['start', 'resume'].includes(action)) throw conflict();
    if (action === 'resume' && latest.status !== 'interrupted') throw conflict();
    // Steer and interrupt target the verified active turn without starting a new one.
    if (!state.active && hasQueuedInput(queue.value)) throw failure(409, queueBlocked);
    return { ...state, scope };
  }

  async function replaceLatest(id, turnId, itemId, params, state, verify) {
    const conflict = () => failure(409, '只能编辑空闲会话的最后一轮纯文本消息，请刷新核对。');
    if (state.unloaded) throw conflict();
    // Re-read the tip immediately before revert. Other Desktop clients do not share our write lock.
    const before = await turnPage(id, null, 2);
    const user = editableMessage(before.data[0]);
    if (!user || user.id !== itemId || before.data[0].id !== turnId ||
        user.content[0].text === params.input[0].text || (!before.data[1] && before.nextCursor)) throw conflict();
    const previous = before.data[1]?.id;
    const uncertain = {state:'unknown', message:'未确认编辑结果，旧答复可能已移除。请刷新核对，勿重复提交。'};
    const removed = {state:'rejected', message:'旧轮次已移除，但修改后的消息没有发出。请核对会话和草稿。'};
    let reverted = false;
    try {
      await verifyScope(id, state.scope, verify);
      const result = await sharedTransport.request('thread/revert', {threadId:id, beforeTurnId:turnId});
      if (result?.thread?.id !== id) return uncertain;
      reverted = true;
      await readScope(id, state.scope === 'other');
      const thread = await readThread(id);
      if (!thread || thread.attachedToThreadId != null || thread.status?.type !== 'idle' ||
          thread.canAcceptDirectInput !== true || !(await sharedGuard(id)).ok) return removed;
      const queue = await queuePage(id);
      if (queue.data.length || queue.nextCursor !== null) return removed;
      await verifyScope(id, state.scope, verify);
      const after = await turnPage(id, null, 1, historyTransport, 'notLoaded');
      if (after.data[0]?.id !== previous || (!previous && after.nextCursor)) return removed;
    } catch (error) {
      if (reverted) return removed;
      if (error?.dispatched === false || Number.isInteger(error?.rpcCode))
        throw failure(409, '共享服务未接受编辑，请刷新会话。');
      return uncertain;
    }
    try {
      await verifyScope(id, state.scope, verify);
      const response = await sharedTransport.request('turn/start', params);
      return response?.turn?.id ? {state:'accepted'} : uncertain;
    } catch (error) {
      return error?.dispatched === false || Number.isInteger(error?.rpcCode) ? removed : uncertain;
    }
  }

  async function sharedAction(value, data, verify, generation) {
    const id = threadId(value);
    if (sending.has(id)) throw failure(409, busy);
    if (data.action === 'pending' || data.action === 'answer') {
      const { scope } = await readScope(id, sessionAllowed(verify));
      const latest = (await turnPage(id, null, 1)).data[0];
      if (!canReviewTurn(latest) || latest.id !== data.turnId || !(await sharedGuard(id)).ok)
        throw failure(409, '审批已结束或共享连接已变化。');
      await verifyScope(id, scope, verify);
      if (data.action === 'pending') return { requests: sharedEvents.list(id, latest) };
      return sharedEvents.answer(id, latest, data);
    }
    if (!['settings','update'].includes(data.action)) throw failure(400, '无效共享操作。');
    sending.add(id);
    try {
      let scope;
      const check = async (loaded = false) => {
        ({ scope } = await readScope(id, sessionAllowed(verify)));
        // Settings depend on the latest turn's identity and status, so the server can omit its items.
        const [{ data: turns }, thread, queue, guardResult] = await Promise.all([
          turnPage(id, null, 1, historyTransport, 'notLoaded'), readThread(id), queuePage(id), sharedGuard(id)
        ]);
        const state = turns[0] && directInputState(thread, turns[0]);
        if (!state || state.turnId !== data.turnId || (loaded && state.unloaded) || !guardResult.ok) {
          throw failure(409, '共享连接或当前轮次已变化，请刷新会话后重试。');
        }
        if (hasQueuedInput(queue)) throw failure(409, '已有消息排队，队列清空后可调整设置。');
        if (state.active) throw failure(409, '当前轮次运行中，结束后可调整设置。');
        await verifyScope(id, scope, verify);
      };
      if (data.action === 'settings') {
        await check();
        const current = await controls.subscribe(id, true);
        await check(true);
        return { current, ...await readModels(generation) };
      }
      return await controls.update(id, data, check, generation, () => verifyScope(id, scope, verify));
    } finally {
      sending.delete(id);
    }
  }

  async function interrupt(value, turnId, verify) {
    const id = threadId(value);
    if (sending.has(id)) throw failure(409, busy);
    if (sending.size >= 16) throw failure(503, unavailable);
    sending.add(id);
    try {
      const { scope } = await checkShared(id, 'interrupt', turnId, undefined, sessionAllowed(verify));
      await verifyScope(id, scope, verify);
      await query('turn/interrupt', { threadId: id, turnId }, sharedTransport);
      return { state: 'accepted' };
    } finally {
      sending.delete(id);
    }
  }

  async function loadHistory(id, cursor, { currentOnly, includeSharedPins, ownsSubmission, verify, loadSettings, generation, historyOnly, includeUnread }) {
    const { scope, pin, unread, thread: discovered } = await readScope(id, !currentOnly || includeSharedPins, !!(currentOnly && verify && generation));
    const sessionPin = currentOnly && scope === 'other' && sessionAllowed(verify);
    if (currentOnly && scope === 'other' && !sessionPin) {
      // Project only text. Never resume, subscribe, publish attachments or inspect the worktree.
      const { data, nextCursor } = await turnPage(id, cursor);
      const turns = await Promise.all([...new Map(data.map(turn => [turn.id, turn])).values()]
        .reverse().map(turn => sharedPinTurn(turn, ownsSubmission)));
      const latest = data[0];
      if (!cursor && includeUnread) pinCache?.entries.delete(id);
      const reply = !cursor && includeUnread && await freshPinReply(await replyFromTurn(latest, 0, true, null, true));
      let access;
      const state = sharedPinWrites && !cursor && !sending.has(id)
        ? await sharedState(id, latest, async () => {
          const thread = await readThread(id);
          // Avoid thread/resume just to discover permissions on a foreign pin.
          if (thread && thread.status?.type !== 'notLoaded') {
            const view = settingView(thread);
            if (view.access !== 'custom') access = view.access;
          }
          return thread;
        }).catch(() => null) : null;
      await verify();
      if ((await readScope(id)).scope !== 'other') throw failure(404, '找不到当前可访问的会话。');
      const reason = !sharedPinWrites ? '其他账号的置顶会话仅供查看。' : !state ? '暂时无法确认共享连接或当前轮次。'
        : state.active ? '请等待当前轮次完成。' : state.queued ? queueBlocked : '';
      return { turns, nextCursor, sharedPin: true, writable: !reason, reason,
        ...(reply && { unreadReply: { turnId: reply.turnId, itemId: reply.itemId } }),
        ...(sharedPinWrites && { sharedPinWritable: true }),
        ...(state && { shared: { active: state.active, turnId: state.turnId, ...(access && { access }) } }) };
    }
    let metadataRead;
    const readMetadata = () => (metadataRead ??= readThread(id));
    const turnsRead = turnPage(id, cursor);
    // Older pages need metadata for image projection, never for write eligibility.
    if (historyOnly) void readMetadata().catch(() => null);
    const { data, nextCursor } = await turnsRead;
    let reason = '';
    let shared;
    try {
      if (historyOnly) {
        reason = '历史分页只读。';
      } else if (scope === 'other' && !sessionPin && allowPinnedSend !== true) {
        reason = '其他账号的置顶会话仅供查看。';
      } else if (sending.has(id)) {
        reason = busy;
      } else {
        const latest = cursor ? (await turnPage(id, null, 1)).data[0] : data[0];
        if ((scope === 'current' || sessionPin) && sharedGuard) {
          // The view always reads metadata, even when the write guard denies access.
          if (currentOnly && !cursor) void readMetadata().catch(() => null);
          shared = await sharedState(id, latest, readMetadata);
        }
        reason = shared ? (shared.queued && !shared.active ? queueBlocked : '') : currentOnly ? '暂时无法确认共享连接或当前轮次。' : latest?.status === 'completed'
          ? await writeRestriction(id, latest, await queuePage(id), pin, readMetadata)
          : '须确认最近一轮已完成后才能发送。';
        if (!reason && pin && !sessionPin) {
          const current = await readScope(id);
          reason = current.pin ? pinnedWriteRestriction(current.pin) : unavailable;
        }
      }
    } catch {
      reason = unavailable;
    }
    const thread = await readMetadata().catch(() => null);
    const settings = { model: settingValue(thread?.model), reasoningEffort: settingValue(thread?.reasoningEffort) };
    const unique = new Map(data.map(turn => [turn.id, turn]));
    let projectRead;
    // Cross-account media may use verified thread uploads and generated images,
    // never an arbitrary project path or a patch preview.
    const project = () => sessionPin ? { root: null, cwd: null }
      : (projectRead ??= imageProject(thread).catch(() => ({ root: null, cwd: null })));
    let candidates = 0;
    const publishImage = (turnId, itemId, source) => {
      if (source.kind === 'diff') {
        if (!generation || sessionPin) return;
        source.generation = generation;
      }
      if (candidates++ < imagePageLimit) return images.publish({ id, turnId, itemId, source, project });
    };
    const turns = [];
    for (const turn of unique.values()) {
      const workspace = currentOnly && !!verify;
      const view = await publicTurn(sessionPin ? sharedPinInput(turn, true) : turn, publishImage, id, workspace);
      if (sessionPin) {
        for (const item of view.items) {
          if (item.kind !== 'user') continue;
          item.text = sharedUserText(item.text);
          if (item.clientId && !await ownsSubmission?.(item.clientId)) delete item.clientId;
        }
      }
      if (workspace) {
        const finalId = turn.status === 'completed' && finalReplyId(turn.items);
        if (finalId && view.items.some(item => item.id === finalId)) view.finalId = finalId;
        if (!cursor && turn === data[0] && view.finalId && !reason && !shared?.active && shared?.turnId === turn.id) {
          const user = editableMessage(turn);
          if (user && view.items.some(item => item.id === user.id && item.text === user.content[0].text)) view.editItemId = user.id;
        }
        const steps = sharedSteps(turn, view.items);
        if (!cursor && turn === data[0] && shared?.active && shared.turnId === turn.id)
          steps.push(...sharedEvents.liveToolSteps(id, turn, view.items));
        if (steps.length) view.steps = steps;
      }
      if (currentOnly && !cursor && turn === data[0] && turn.status === 'inProgress') {
        const activity = desktopActivity(turn);
        if (activity) view.activity = activity;
      }
      const edits = scope === 'current' && changePreview(turn, view.items);
      if (edits) view.edits = edits;
      turns.unshift(view);
    }
    const page = { turns, nextCursor, writable: !reason, reason, settings };
    if (sessionPin) Object.assign(page, pinCapabilities);
    if (!cursor && !historyOnly && (scope === 'current' || sessionPin)) {
      if (data[0]?.status === 'inProgress' && thread?.status?.type === 'active' && !thread.attachedToThreadId) {
        const status = activeStatus(thread.status.activeFlags);
        if (status !== 'running') page.waitingStatus = status;
      }
      const measured = sharedEvents.usage.get(id, data[0]?.id);
      const usage = scope === 'current' && measured === undefined && thread?.path
        ? await readContextUsage({ home: dirname(dirname(rolloutRoot)), path: thread.path, id }) : measured;
      if (usage) page.contextUsage = usage;
    }
    if (currentOnly && !cursor && includeUnread) {
      // This request already checked ownership. Never reuse that check across requests.
      pageCache?.entries.delete(id);
      pinCache?.entries.delete(id);
      if (unread || sessionPin || (pinReads && discovered?.section?.id === pinnedSection && await readablePin(id))) {
        const latest = turns.at(-1);
        const reply = await replyFromTurn(data[0], 0, true, item =>
          latest?.items.some(entry => entry.id === item.id && entry.images?.length));
        if (reply && (unread || await freshPinReply(reply))) page.unreadReply = { turnId: reply.turnId, itemId: reply.itemId };
      }
    }
    if (currentOnly && !cursor && scope === 'current') {
      const worktree = await worktreeInfo(thread?.cwd);
      if (worktree) page.worktree = worktree;
    }
    if (shared && !reason) {
      page.shared = { turnId: shared.turnId, active: shared.active };
      if (shared.queued) page.shared.queueNotice = '已有消息排队。追加指令会进入当前轮次，停止当前轮次不会清空队列。';
    }
    if (controls && !cursor && (scope === 'current' || sessionPin) && data[0]) {
      const latest = data[0];
      const waiting = canReviewTurn(latest) && thread?.status?.type === 'active' &&
        !thread.attachedToThreadId && (shared || (await sharedGuard(id)).ok);
      const opening = !!(loadSettings && currentOnly && verify && shared?.unloaded && !reason);
      if (waiting || opening || (page.shared && !shared.unloaded)) {
        await verifyScope(id, scope, verify);
        const approvalTurn = waiting && (page.waitingStatus === 'waitingApproval' || page.waitingStatus === 'waitingBoth')
          ? latest : undefined;
        const current = await controls.subscribe(id, opening, approvalTurn).catch(() => null);
        if (opening && current) {
          await verify();
          const resumed = await sharedState(id, latest).catch(() => null);
          if (!resumed || resumed.queued || resumed.unloaded || sending.has(id)) {
            delete page.shared;
            page.writable = false;
            page.reason = resumed?.queued ? queueBlocked : '会话状态已变化，请刷新后重试。';
          }
        }
        if (current && page.shared) {
          page.settings = { model: current.model, reasoningEffort: current.effort };
          page.shared.access = current.access;
          page.shared.approval = current.approval;
          page.shared.version = current.version;
        }
        if (waiting) {
          const keys = sharedEvents.list(id, latest).map(r => r.key);
          if (approvalTurn && !keys.length) sharedEvents.trace?.('empty-snapshot', id, latest.id);
          if (keys.length) page.approvals = { turnId: latest.id, keys };
        }
      }
    }
    if (sessionPin) await verifyScope(id, scope, verify);
    else if (cursor === null && typeof thread?.path === 'string') historyPaths.set(page, { id, path: thread.path });
    return page;
  }

  async function loadImage(id, reference, currentOnly, generation, includeSharedPins, verify) {
    if (reference.kind === 'diff' && (!currentOnly || !generation)) throw failure(404, imageUnavailable);
    const { scope } = await readScope(id, !currentOnly ||
      (includeSharedPins === true && !!generation && sessionAllowed(verify) && reference.kind !== 'diff'));
    if (currentOnly && scope === 'other') await verify();
    const { turnId, itemId } = reference;
    const response = await query('thread/items/read', { threadId: id, turnId, itemIds: [itemId] }, historyTransport);
    const record = response?.data?.length === 1 ? response.data[0] : null;
    if (record?.turnId !== turnId || record.item?.id !== itemId) throw failure(404, imageUnavailable);
    const item = record.item;
    const entry = publicItem(item);
    if (!entry) throw failure(404, imageUnavailable);
    const project = async () => {
      if (scope === 'other') return { root: null, cwd: null };
      const thread = await readThread(id).catch(() => null);
      return imageProject(thread).catch(() => ({ root: null, cwd: null }));
    };
    const clipboard = currentOnly && item.type === 'userMessage' ? desktopClipboard(item) : undefined;
    if (reference.kind === 'diff') await showAttachments(entry, id);
    const sources = reference.kind === 'diff'
      ? uploadedDiffSources(item, entry).map(source => ({ ...source, generation }))
      : messageImageSources(item, entry, clipboard);
    const image = await images.read(reference, sources, project);
    if (!image) throw failure(404, imageUnavailable);
    if (scope === 'other' && currentOnly) await verifyScope(id, scope, verify);
    return image;
  }

  async function wakeAccepted(id) {
    try {
      await wake(id);
      return { state: 'accepted' };
    } catch {
      return { state: 'accepted', message: '消息已受理。暂未唤醒 Desktop，消息可能稍后执行。' };
    }
  }

  async function reconcile(id, clientId) {
    // Read-only requests on a new connection are allowed after losing an acknowledgement.
    const [queue, turns] = await Promise.allSettled([queuePage(id, historyLimit), turnPage(id)]);
    if (turns.status === 'fulfilled' && hasSubmission(turns.value.data, clientId)) {
      return { state: 'accepted' };
    }
    if (queue.status === 'fulfilled' && queue.value.data.some(item => item?.clientUserMessageId === clientId)) {
      return wakeAccepted(id);
    }
    return { state: 'unknown', message: '暂未确认投递结果，请在会话历史中核对。' };
  }

  async function prepareInput(id, { clientId, text, files }) {
    if (files !== undefined) validateFiles(files);
    const upload = files?.length ? await uploadStore.save(id, clientId, files) : undefined;
    const images = [];
    const documents = [];
    for (const { name, path, image } of upload?.attachments ?? []) {
      if (image) images.push({ type: 'localImage', path });
      else documents.push({ name, path });
    }
    const body = documents.length ? withFiles(text, documents) : text;
    const input = body.trim() ? [{ type: 'text', text: body, text_elements: [] }, ...images] : images;
    return { input, upload };
  }

  return {
    shared: controls && {
      withSharedPins: pinReads ? withSharedPins : undefined,
      startPinUnread: pinReads ? since => { pinSince = since; } : undefined,
      notificationPins: pinReads ? notificationPins : undefined,
      resolveReadablePin: pinReads ? async id => {
        const pin = await readablePin(threadId(id));
        return pin ? pinSummary(pin) : null;
      } : undefined,
      canWritePin: sharedPinWrites ? async id => !!await requireSharedPin(threadId(id)).catch(() => null) : undefined,
      resolveSessionPin: sharedPinSession ? async id => {
        try {
          return pinSummary(await requireSharedPin(threadId(id)));
        } catch (error) {
          if (error.statusCode === 404) return null;
          throw failure(503, unavailable);
        }
      } : undefined,
      listen: sharedEvents.listen,
      available: controls.available,
      account: async authorize => ownerAccount({ client: sharedTransport, account: await identity(sharedTransport), authorize }),
      async browserTools(id, verify) {
        const { scope } = await readScope(id, sessionAllowed(verify));
        const thread = await readThread(id);
        if (!['active', 'idle'].includes(thread?.status?.type)) return { state: 'unknown', count: 0 };
        await verifyScope(id, scope, verify);
        const page = await sharedTransport.request('mcpServerStatus/list', {
          threadId: id, detail: 'toolsAndAuthOnly', limit: 16
        });
        return browserInventory(page);
      },
      async filePreview(data) {
        const id = threadId(data.threadId);
        const snapshot = async () => {
          const { thread } = await readScope(id, false, true);
          const info = await readThread(id);
          if (!info || thread.cwd !== info.cwd || info.canAcceptDirectInput === false ||
              info.attachedToThreadId != null || sending.has(id)) throw failure(404, unavailable);
          // Only use settings already verified by normal session activity.
          // A preview must not resume a thread to discover its permissions.
          const settings = sharedEvents.settings.get(id);
          const status = info.status?.type;
          const access = ['idle', 'active'].includes(status) ? settings?.access : undefined;
          return { info, access, status, version: settings?.version, epoch: sharedEvents.epoch };
        };
        const { info, access, status, version, epoch } = await snapshot();
        const result = await codexPreview(data, info, cursor => turnPage(id, cursor), access).catch(() => {
          throw failure(400, '无法预览此文件，请核对助手回复中的链接。');
        });
        const current = await snapshot();
        if (current.epoch !== epoch || current.version !== version || current.status !== status ||
            current.info.cwd !== info.cwd || current.info.canAcceptDirectInput !== info.canAcceptDirectInput)
          throw failure(409, '会话或权限已变化，请重新打开文件。');
        return result;
      },
      async resolveThread(id) {
        const current = await currentScope(threadId(id), true);
        const thread = current?.thread;
        return thread && thread.attachedToThreadId == null ? sharedSummary(thread) : null;
      },
      replies: sharedReplies,
      taskNotifications: sharedTaskNotifications,
      async notificationThreads() {
        const page = await notificationPage();
        const rows = page.data.filter(t => isOrdinary(t) && chatSources.includes(t.source) && t.attachedToThreadId == null)
          .map(t => notificationRow(t, page.readStates));
        const threads = new Map(rows.map(row => [row.id, row]));
        if (pinReads) {
          for (const pin of await notificationPins()) {
            if (!threads.has(pin.id)) pin.sharedPin = true;
            threads.set(pin.id, pin);
          }
        }
        return { threads: [...threads.values()], signals: sharedEvents.pendingSignals() };
      },
      notificationTurn: readTaskTurn,
      notificationReply: id => notificationReply(id),
      pageReplies,
      previewList: windows && windowsIndexHome ? previewList : undefined,
      indexExtension: windows && windowsIndexHome ? indexExtension : undefined,
      manageProject: controls.manageProject,
      removeProject: controls.removeProject,
      identity: () => identity(sharedTransport),
      get epoch() { return sharedEvents.epoch; },
      get pending() { return sharedEvents.pending; },
      options: controls.options,
      projects: controls.projects,
      async create(data, verify, generation) {
        const epoch = sharedEvents.epoch;
        const thread = await controls.create(data, verify, generation);
        if (windows && windowsIndexHome && sharedEvents.epoch === epoch) {
          const now = performance.now();
          for (const [id, entry] of recentCreations) if (entry.until <= now || entry.epoch !== epoch) recentCreations.delete(id);
          if (recentCreations.size >= 128) recentCreations.delete(recentCreations.keys().next().value);
          recentCreations.set(thread.id, { epoch, until: now + 10000 });
        }
        return { thread: sharedSummary({ ...thread, preview: thread.preview || data.text }) };
      },
      action: sharedAction
    },
    recheckSubscriptions: Boolean(allowedPins),
    replies,
    tasks,
    taskNotifications,
    models: readModels,
    async projects() {
      const { projects } = await loadProjects();
      return { projects: [...projects].map(([key, { name }]) => ({ key, name: name.slice(0, 240) })) };
    },
    async projectThreads(key, value) {
      if (typeof key !== 'string' || !projectKeyPattern.test(key)) throw failure(400, '项目标识无效。');
      const { cursor, legacy } = projectThreadCursor(key, value);
      const { projects, complete } = await loadProjects();
      const project = projects.get(key);
      if (!project) throw failure(404, '找不到该项目。');

      const otherProjects = [...projects.values()].filter(other => other !== project);
      const otherRoots = new Set(otherProjects.flatMap(other => other.roots));
      const rootPeers = project.roots.length === 1
        ? otherProjects.filter(other => other.roots.includes(project.roots[0])) : [];
      // A shared root is only shown for same-name projects that all claim that single root.
      const sharedRoot = complete && project.rootsKnown && rootPeers.length > 0 && rootPeers.every(other =>
        other.rootsKnown && other.roots.length === 1 && other.name === project.name);
      const roots = complete && project.rootsKnown ? project.roots.filter(path => sharedRoot || !otherRoots.has(path)) : [];
      if (!legacy) {
        const { data, nextCursor } = await threadPage({ cursor, projectId: project.id });
        const unique = new Map(data.filter(thread => isOrdinary(thread) && thread.projectId === project.id)
          .map(thread => [thread.id, thread]));
        if (nextCursor !== null || unique.size > 0 || !roots.length) {
          return {
            threads: [...unique.values()].map(threadSummary),
            nextCursor: nextCursor !== null ? `${key}:p:${nextCursor}` : roots.length ? `${key}:c:` : null
          };
        }
      }
      if (!roots.length) return { threads: [], nextCursor: null };
      const { data, nextCursor } = await threadPage({ cursor: legacy ? cursor : null, projectId: null, cwd: roots });
      const unique = new Map(data.filter(thread => isOrdinary(thread) && thread.projectId === null && roots.includes(thread.cwd))
        .map(thread => [thread.id, thread]));
      const threads = [...unique.values()].map(thread => ({
        ...threadSummary(thread), project: project.name.slice(0, 240), projectKey: key
      }));
      return {
        threads, nextCursor: nextCursor === null ? null : `${key}:c:${nextCursor}`,
        ...(sharedRoot && threads.length ? { sharedRoot: true } : {})
      };
    },
    async list(cursor, { stateOnly = false, chatsOnly = false, skipPins = false } = {}) {
      // A state-file wake must not trigger a rollout scan that can update the same index.
      // Filter before pagination so a page of background executions cannot hide older chats.
      const sources = chatsOnly ? chatSources : sourceKinds;
      const reading = threadPage({ cursor: inputCursor(cursor), useStateDbOnly: stateOnly || undefined, chatsOnly });
      const extras = chatsOnly && !cursor ? Promise.all([
        skipPins ? null : sharedPins().catch(() => null),
        loadProjects(modelTransport).catch(() => null)
      ]) : null;
      const page = await reading;
      const unique = new Map(page.data.filter(t => isOrdinary(t) && sources.includes(t.source)).map(t => [t.id, t]));
      if (chatsOnly) return chatList(page, unique, extras);
      const result = { threads: [...unique.values()].map(desktopSummary), nextCursor: page.nextCursor };
      if (cursor) return result;
      try {
        const pins = await pinnedThreads(true);
        const current = new Map(pins.threads.map(thread => [thread.id, desktopSummary(thread)]));
        for (const row of result.threads) {
          const pin = current.get(row.id);
          if (pin && pin.title === '未命名会话') pin.title = row.title;
        }
        const recent = result.threads.filter(t => !current.has(t.id));
        result.threads = [...current.values(), ...recent];
        if (pins.nextCursor) result.pinNotice = '当前仅展示前 100 条置顶。';
        if (!allowedPins) return result;

        const all = await pinnedThreads(false);
        const extra = await authorizedPins(all.threads.filter(thread => !current.has(thread.id) && !unique.has(thread.id)), true);
        const readable = new Map(extra.map(thread => [thread.id, {
          ...threadSummary(thread), ...(thread.pinDisplayTitle && { title: thread.pinDisplayTitle }), canPin: false, sharedPin: true
        }]));
        const ordered = new Map();
        for (const { id } of all.threads) {
          const summary = current.get(id) ?? readable.get(id);
          if (summary) ordered.set(id, summary);
        }
        for (const [id, summary] of current) ordered.set(id, summary);
        result.threads = [...ordered.values(), ...recent];
        if (all.nextCursor) result.pinNotice = '当前仅展示前 100 条置顶。';
      } catch {
        result.pinNotice = '置顶暂时无法同步，请刷新重试。';
      }
      return result;
    },
    async rename(value, nextName, verify) {
      const id = threadId(value);
      const name = threadName(nextName);
      async function currentThread() {
        await readScope(id, sharedPinWrites && typeof verify === 'function');
        const thread = await readThread(id);
        if (!thread || thread.attachedToThreadId != null) throw failure(404, '找不到当前可访问的会话。');
        return thread;
      }
      if (renaming.has(id) || movingSections.has(id)) throw failure(409, '该会话正在更新名称或置顶状态。');
      if (renaming.size >= 16) throw failure(503, unavailable);
      renaming.add(id);
      try {
        if ((await currentThread()).name === name) return { state: 'confirmed', name };
        const restriction = verify ? (await sharedGuard(id)).ok ? '' : unavailable : await verifyDesktop(id);
        if (restriction) throw failure(409, restriction);
        const thread = await currentThread();
        if (thread.name === name) return { state: 'confirmed', name };
        const idleShared = verify && thread.status?.type === 'idle' && !sending.has(id);
        if (!idleShared && thread.status?.type !== 'notLoaded') throw failure(409, '该会话正在使用，请稍后再修改名称。');
        await verify?.();
        return await setThreadName(name,
          () => (verify ? sharedTransport : transport).request('thread/name/set', { threadId: id, name }),
          async () => (await currentThread()).name);
      } finally {
        renaming.delete(id);
      }
    },
    async pin(value, pinned, verify, order) {
      const id = threadId(value);
      if (typeof pinned !== 'boolean') throw failure(400, '置顶状态无效。');
      const shared = typeof verify === 'function';
      const reorder = order !== undefined;
      if (reorder && (!pinned || !shared || !sharedPinWrites || order?.beforeThreadId === undefined)) {
        throw failure(400, '置顶顺序无效。');
      }
      const beforeThreadId = reorder && order.beforeThreadId !== null ? threadId(order.beforeThreadId) : order?.beforeThreadId;
      if (beforeThreadId === id) throw failure(400, '置顶顺序无效。');
      let foreign = false;
      async function readState() {
        if (reorder) {
          if (beforeThreadId !== null) await requireSharedPin(beforeThreadId);
          movablePinState(await requireSharedPin(id), true);
          return;
        }
        const thread = await readPinThread(id).catch(error => {
          if (!shared || !sharedPinWrites || pinned || error.statusCode !== 404) throw error;
          foreign = true;
          return requireSharedPin(id);
        });
        return movablePinState(thread, shared);
      }
      if (movingSections.has(id)) throw failure(409, '该会话正在更新置顶状态。');
      if (movingSections.size >= 16) throw failure(503, unavailable);
      movingSections.add(id);
      try {
        if (await readState() === pinned) return { state: 'confirmed', pinned };
        const restriction = shared ? (await sharedGuard(id)).ok ? '' : unavailable : await verifyDesktop(id);
        if (restriction) throw failure(409, restriction);
        await verify?.();
        // Recheck runtime and section after authorization. Move has no expected-state parameter.
        if (await readState() === pinned) return { state: 'confirmed', pinned };
        if (foreign || reorder) await verify();

        return await moveAndConfirmPin({
          client: shared ? sharedTransport : transport, id, pinned, authorize: verify,
          rowFor: foreign ? unpinReceipt : readPinThread, beforeThreadId,
          orderMatches: () => pinOrderMatches(id, beforeThreadId)
        });
      } finally {
        movingSections.delete(id);
      }
    },
    async changes(value, key, countOnly, verify, full) {
      const id = threadId(value);
      const { scope } = await readScope(id, false);
      if (scope !== 'current') throw failure(404, '该会话不属于当前账号。');
      const thread = await readThread(id);
      await verify();
      return worktreeChanges(thread?.cwd, key, countOnly, full)
        .catch(() => { throw failure(503, '无法读取工作树变更，请稍后重试。'); });
    },
    async history(value, cursor, { currentOnly = false, includeSharedPins = false, ownsSubmission, verify, loadSettings = false, generation, historyOnly = false, includeUnread = false } = {}) {
      const id = threadId(value);
      const page = inputCursor(cursor);
      // Every request must recheck cross-account access, even while a previous read is pending.
      const key = allowedPins || currentOnly ? Symbol() : JSON.stringify([id, page]);
      const pending = historyReads.get(key);
      if (pending) return pending;
      if (historyReads.size >= 32) throw failure(503, unavailable);
      const reading = loadHistory(id, page, {
        ownsSubmission,
        includeSharedPins: !windows && includeSharedPins === true && typeof verify === 'function',
        currentOnly, verify, loadSettings, generation, includeUnread, historyOnly: currentOnly && !!page && historyOnly
      });
      historyReads.set(key, reading);
      try {
        return await reading;
      } finally {
        historyReads.delete(key);
      }
    },
    watchHistory(value, onChange, onLost) {
      const id = threadId(value);
      const observation = createRolloutWatch(rolloutRoot, id, onChange, onLost);
      if (closed) observation.close();
      else historyWatches.add(observation);
      return {
        sync(page) {
          const candidate = historyPaths.get(page);
          return observation.sync(candidate?.id === id ? candidate.path : undefined);
        },
        close() {
          observation.close();
          historyWatches.delete(observation);
        }
      };
    },
    async image(value, key, { currentOnly = false, generation, includeSharedPins, verify } = {}) {
      const id = threadId(value);
      if (typeof key !== 'string' || !imageKeyPattern.test(key)) throw failure(404, imageUnavailable);
      const reference = images.reference(id, key);
      if (!reference) throw failure(404, imageUnavailable);
      const requestKey = allowedPins || currentOnly ? Symbol() : key;
      const pending = imageReads.get(requestKey);
      if (pending) return pending;
      if (imageReads.size >= 16) throw failure(503, unavailable);
      const reading = loadImage(id, reference, currentOnly, generation, includeSharedPins, verify);
      imageReads.set(requestKey, reading);
      try {
        return await reading;
      } finally {
        imageReads.delete(requestKey);
      }
    },
    interrupt,
    async send(value, { clientId, text, files, expectedTurnId, sharedAction, editItemId } = {}, verify) {
      const id = threadId(value);
      const resuming = sharedAction === 'resume';
      if (files !== undefined) validateFiles(files);
      if (typeof clientId !== 'string' || !clientIdPattern.test(clientId) ||
          (resuming ? text !== undefined || files !== undefined :
            typeof text !== 'string' || (!files?.length && !text.trim()) || Buffer.byteLength(text) > 64 * 1024)) {
        throw failure(400, '消息 ID 或正文无效。');
      }
      if (sending.has(id) || (verify && movingSections.has(id))) throw failure(409, busy);
      if (sending.size >= 16) throw failure(503, unavailable);
      sending.add(id);
      let upload;
      let retainUpload = false;
      try {
        const editing = sharedAction === 'edit';
        if (editing && (files !== undefined || !verify || !editItemId)) throw failure(400, '无效编辑请求。');
        if (editing) sharedAction = 'start';
        if (sharedAction !== undefined && !['start', 'steer', 'resume'].includes(sharedAction)) {
          throw failure(400, '无效共享操作。');
        }
        const includePins = sessionAllowed(verify) || (sharedPinWrites && typeof verify === 'function' &&
          !editing && !files?.length && (sharedAction === 'start' || resuming));
        const initial = sharedAction && await checkShared(id, sharedAction, expectedTurnId, clientId, includePins);
        const scope = sharedAction
          ? initial?.scope
          : await checkSubmission(id, clientId, undefined, expectedTurnId);
        if (!scope) return { state: 'accepted' };
        if (files?.length) {
          if (sharedAction) await verifyScope(id, scope, verify);
          else await verify?.();
        }
        const prepared = resuming ? { input: [] } : await prepareInput(id, { clientId, text, files });
        upload = prepared.upload;
        const { input } = prepared;
        if (sharedAction) {
          let state = upload ? await checkShared(id, sharedAction, expectedTurnId, clientId, scope === 'other') : initial;
          if (state?.unloaded) {
            await verifyScope(id, scope, verify);
            const resumed = await query('thread/resume', { threadId: id, excludeTurns: true }, sharedTransport);
            if (resumed?.thread?.id !== id) throw failure(409, '未恢复原会话。');
            state = await checkShared(id, sharedAction, expectedTurnId, clientId, scope === 'other');
            if (state?.unloaded) throw failure(409, '会话仍未加载。');
          }
          await verifyScope(id, scope, verify);
          retainUpload = true;
          if (!state) return { state: 'accepted' };
          const params = { threadId: id, clientUserMessageId: clientId, input };
          if (editing) {
            retainUpload = false;
            return await replaceLatest(id, expectedTurnId, editItemId, params, state, verify);
          }
          if (state.active) params.expectedTurnId = state.turnId;
          try {
            const response = await sharedTransport.request('turn/' + (resuming ? 'start' : sharedAction), params);
            if (state.active ? response?.turnId === state.turnId : response?.turn?.id) return { state: 'accepted' };
          } catch (error) {
            if (error?.dispatched === false || Number.isInteger(error?.rpcCode)) {
              retainUpload = false;
              throw failure(409, '共享服务未接受消息，请刷新会话后重试。');
            }
          }
          return { state: 'unknown', message: '共享服务未确认发送，请核对会话。' };
        }
        if (upload && !await checkSubmission(id, clientId, scope, expectedTurnId)) {
          retainUpload = true;
          return { state: 'accepted' };
        }

        if (scope === 'other') await recheckPinnedSend(id);
        let response;
        retainUpload = true;
        try {
          response = await transport.request('thread/queue/add', {
            threadId: id, clientUserMessageId: clientId, input
          });
        } catch (error) {
          if (error?.dispatched === false && error.statusCode) {
            retainUpload = false;
            throw error;
          }
          if (error?.dispatched === false || error?.rpcCode === -32601) {
            retainUpload = false;
            throw failure(503, unavailable);
          }
          if (error?.rpcCode === -32600 || error?.rpcCode === -32602) {
            retainUpload = false;
            throw failure(409, '官方服务拒绝入队，请检查会话后再试。');
          }
          return await reconcile(id, clientId);
        }
        if (response?.queuedSubmission?.clientUserMessageId !== clientId) return await reconcile(id, clientId);
        return await wakeAccepted(id);
      } catch (error) {
        if (!retainUpload && error?.statusCode) error.notDispatched = true;
        throw error;
      } finally {
        if (upload && !retainUpload) {
          try { await upload.discard(); } catch { /* Preserve the submission outcome. */ }
        }
        sending.delete(id);
      }
    },
    close() {
      closed = true;
      for (const observation of historyWatches) observation.close();
      historyWatches.clear();
      if (sharedTransport && sharedTransport !== transport) sharedTransport.close();
      transport.close();
      if (modelTransport !== transport) modelTransport.close();
      if (historyTransport !== transport) historyTransport.close();
      if (replyHistoryTransport !== transport) replyHistoryTransport.close();
      if (taskHistoryTransport !== transport) taskHistoryTransport.close();
    }
  };
}
