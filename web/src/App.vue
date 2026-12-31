<script setup lang="ts">
import JumpToLatest from './JumpToLatest.vue'
import { editsAt, showPinAction } from './thread'
import ResumeButton from './ResumeButton.vue'
import PlatformMenu from './PlatformMenu.vue'
import WorkspaceHeading from './WorkspaceHeading.vue'
import { useProjectPreview } from './projectPreview'
import { composerKeys, useSlowSend } from './composer'
import QuickSwitch from './QuickSwitch.vue'
import ContextUsage from './ContextUsage.vue'
import ChangePreview from './ChangePreview.vue'
import { activate, takeVisitTarget, visit } from './recent'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  ArrowUp, Bell, Box, Check, ChevronDown, ChevronRight, ChevronUp, CircleHelp, FileText, Folder, FolderOpen, List, Monitor,
  LoaderCircle, LockKeyhole, Menu, Pin, PanelLeftClose, PanelLeftOpen, RefreshCw, Settings,
  ListChecks, SquarePen, Trash2, WifiOff, X,
} from 'lucide-vue-next'
import { suggestionFor } from './suggestion'
import AttachmentPicker from './AttachmentPicker.vue'
import AttachmentImage from './AttachmentImage.vue'
import AttachmentPreview from './AttachmentPreview.vue'
import AttachmentFile from './AttachmentFile.vue'
import AttachmentDiff from './AttachmentDiff.vue'
import { attachmentLimit, attachmentsMaxBytes, isClipboardImage, prepareAttachment } from './attachments'
import MessageBody from './MessageBody.vue'
import FloatingLinkPreview from './FloatingLinkPreview.vue'
import CopyAnswer from './CopyAnswer.vue'
import ChatImages from './ChatImages.vue'
import ConnectionStatus from './ConnectionStatus.vue'
import { useImmersiveConversation } from './immersive'
import PinButton from './PinButton.vue'
import RenameThread from './RenameThread.vue'
import QuestionCard from './QuestionCard.vue'
import PhoneQuestions from './PhoneQuestions.vue'
import TaskCenter from './TaskCenter.vue'
import ThreadRow from './ThreadRow.vue'
import ThreadLoading from './ThreadLoading.vue'
import DesktopControls from './DesktopControls.vue'
import {
  cursorQuery, newOlderTurns, questionReplies, questionReply, type QuestionChoice, threadUrl, titleOf,
  type HistoryPage, type ListPage, type Thread, type ThreadSettings, type Turn, type SettingsChange,
} from './thread'
import { takeNotice, type Notice } from './notificationLink'
import { pushThreadId, usePush } from './usePush'
import PushSettings from './PushSettings.vue'
import { useReplies, type Reply } from './useReplies'
import { currentBuild, takeResume, useUpdates, type Resume, type Bookmark } from './updates'
import UpdateNotice from './UpdateNotice.vue'
import { previews } from './previewCache'
import SharedPanel from './SharedPanel.vue'
import SharedRequests from './SharedRequests.vue'
import WaitingNotice from './WaitingNotice.vue'
import OwnerSwitch from './OwnerSwitch.vue'
import { retryDelay, sendReadiness } from './sendReadiness'

type Project = { key: string; name: string }
type ProjectPage = ListPage & { loading: boolean; error: string; paged: boolean }
type SendResult = { state: 'accepted' | 'unknown'; message?: string }
type Delivery = { clientId: string; state: 'sending' | SendResult['state']; message?: string; progress?: number | null; preview?: string }
type DraftAttachment = { id: number; file: File; image: boolean; renamed: boolean }
type SubmittedDraft = { text: string; textVersion: number | undefined; attachmentIds: Set<number> }

const props = defineProps<{
  scope?: string
  desktopGeneration?: string
  firstPage?: ListPage & { scope: string; projects?: Project[] | null }
  handoffReturning?: boolean
  handoffThreadId?: string
}>()
const emit = defineEmits<{ invalidate: [message?: string]; handoffComplete: [message?: string] }>()
const scope = props.scope
const quickScope = scope || props.desktopGeneration || 'local-desktop'
const notice = takeNotice(scope || 'mac')
const quickTarget = notice?.id || activate('codex', quickScope)
const openedTarget = takeVisitTarget('codex', quickScope, quickTarget)
const handoffLoading = ref(!!props.handoffReturning)
const cacheSuffix = scope ? ':windows:' + scope : ''
const diagnostics = ref(false)
let disposed = false
const { available, checking, result: versionResult, checkBuild, showUpdate, warning: updateWarning,
  updating, update, dismiss } = useUpdates(scope, captureForUpdate)

function validateScope(status: number, body: { scope?: string; scopeChanged?: boolean; message?: string }, reading: boolean) {
  if (!scope) return
  if (disposed) throw new Error('会话已关闭。')
  if (status === 401 || status === 403) {
    emit('invalidate', body?.message || '访问受限，请检查当前账号。')
    throw new Error('访问受限')
  }
  if ((status === 409 && body?.scopeChanged) ||
      (status >= 200 && status < 300 && (reading || body?.scope !== undefined) && body?.scope !== scope)) {
    emit('invalidate')
    throw new Error('访问范围已变更。')
  }
}

function eventStream(url: string) {
  if (!scope) return new EventSource(url)
  const events = new EventSource(url + (url.includes('?') ? '&' : '?') + 'scope=' + encodeURIComponent(scope))
  events.addEventListener('scope-changed', () => {
    if (!disposed && (events === stream || events === listStream)) emit('invalidate')
  })
  return events
}

class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly rejected = false) { super(message) }
}

async function json<T>(url: string, options: RequestInit = {}): Promise<T> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const reading = (options.method ?? 'GET') === 'GET'
  const timer = reading ? setTimeout(cancel, scope ? 60_000 : 15_000)
    : url.endsWith('/messages') ? setTimeout(cancel, 45_000) : undefined
  if (options.signal?.aborted) cancel()
  options.signal?.addEventListener('abort', cancel, { once: true })
  try {
    const headers = new Headers(options.headers)
    if (scope) headers.set('x-mobile-scope', scope)
    const response = await fetch(url, { ...options, headers, signal: controller.signal, cache: 'no-store' })
    const body = await response.json().catch(error => {
      if (response.ok) throw error
      return {}
    })
    validateScope(response.status, body, reading)
    if (!response.ok) {
      throw new RequestError(body.message || '请求失败，请稍后检查连接。', response.status, body.state === 'rejected')
    }
    return body
  } catch (error) {
    if (reading && !(error instanceof RequestError) && !options.signal?.aborted) {
      throw new RequestError(scope ? '暂时无法连接 Windows，请检查 Relay 和 Tailscale 后刷新。'
        : '暂时无法连接 Mac，请检查 Tailscale 后刷新。', 503)
    }
    throw error
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', cancel)
  }
}

const threads = ref<Thread[]>([])
const threadCursor = ref<string | null>(null)
const listLoading = ref(false)
const firstListReady = ref(false)
const loadingMore = ref(false)
const listBusy = ref(false)
const listError = ref('')
const pinNotice = ref('')
const pinBusy = ref(false)
const pinFeedback = ref('')
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
const pinActionId = ref('')
const threadList = ref<HTMLElement>()
const selected = ref<Thread>()
const confirmedThread = ref('')
const mobileView = ref(false)
const openingTarget = ref(!!quickTarget)
const sidebarOpen = ref(true)
const settingsOpen = ref(false)
const tasksOpen = ref(false)
const openProjects = ref(new Set<string>())
const projectPreview = useProjectPreview()
const projects = ref<Project[]>([])
const projectsError = ref('')
const showAllProjects = ref(false)
const projectPages = ref<Record<string, ProjectPage>>({})
const projectPreviewCount = 4
const drawerOpen = ref(false)
const sidebar = ref<HTMLElement>()
const drawerClose = ref<HTMLButtonElement>()
const mobileMenu = ref<HTMLButtonElement>()
const turns = ref<Turn[]>([])
const historyCursor = ref<string | null>(null)
const historyLoading = ref(false)
const previewing = ref(false)
const cachedList = ref(false)
const cacheCleared = ref(false)
function clearPreviews() {
  previews.disable()
  readingPositions.clear()
  cacheCleared.value = true
  if (previewing.value) { turns.value = []; previewing.value = false }
  if (cachedList.value) { threads.value = []; projects.value = []; cachedList.value = false }
}
const olderLoading = ref(false)
const historyError = ref('')
const olderError = ref('')
const replyJumpError = ref('')
const writeAccess = ref(false)
const sharedTurn = ref<HistoryPage['shared']>()
const sharedPanel = ref<InstanceType<typeof SharedPanel>>()
const sharedAvailable = ref(false)
const approvals = ref<HistoryPage['approvals']>()
const waitingStatus = ref<HistoryPage['waitingStatus']>()
const accessLabel:Record<string,string>={'read-only':'只读','workspace-write':'工作区写入','danger-full-access':'完全访问',custom:'自定义'}
async function sharedCreated(thread:Thread) {
  void loadThreads(false,true)
  await openVisitedThread(thread)
}
async function checkSharedMode(){
  if (scope) return
  try {
    sharedAvailable.value=(await json<{available:boolean}>('/api/shared/status',{headers:{'X-Mobile-Request':'1'}})).available
  } catch { sharedAvailable.value=false }
}
watch(()=>selected.value?.id,()=>{approvals.value=undefined;waitingStatus.value=undefined})
const stoppingShared = ref(false)
function sharedHeaders(): Record<string, string> {
  const turn = sharedTurn.value
  return turn ? { 'X-Shared-Turn': (turn.active ? 'steer/' : 'start/') + turn.turnId } : {}
}

async function interruptShared() {
  const id = selected.value?.id
  const turn = sharedTurn.value
  if (!id || !turn?.active || stoppingShared.value || connection.value !== 'live') return
  stoppingShared.value = true
  sendErrors.value[id] = ''
  try {
    await json(threadUrl(id) + '/control', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mobile-Request': '1' },
      body: JSON.stringify({ action: 'interrupt', turnId: turn.turnId }),
      signal: AbortSignal.timeout(20000),
    })
  } catch (error) {
    sendErrors.value[id] = error instanceof RequestError ? error.message : '停止结果待确认，请刷新会话。'
  } finally {
    stoppingShared.value = false
    if (selected.value?.id === id) void refreshHistory()
  }
}
const reason = ref('')
const threadSettings = ref<ThreadSettings>()
const contextUsage = ref<HistoryPage['contextUsage']>()
const settingsChange = ref<SettingsChange | null>(null)
const waitingForModel = computed(() => ['waiting','applying'].includes(settingsChange.value?.state ?? ''))
const controlPanel = ref<InstanceType<typeof DesktopControls>>()
const controlling = ref(false)
const modelLabel = computed(() => historyLoading.value && !threadSettings.value ? '正在读取模型…' :
  (threadSettings.value?.model || '模型未记录') + ' · ' +
  (threadSettings.value?.reasoningEffort ? effortName(threadSettings.value.reasoningEffort) + '思考' : '思考强度未记录'))
const effortNames = new Map(Object.entries({
  none: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大', ultra: '极高', persistent: '持续',
}))
function effortName(value: string) { return effortNames.get(value) ?? value }
const connection = ref<'connecting' | 'live' | 'reconnecting' | 'offline'>('connecting')
const draft = ref('')
const slideToBottom = ref(false)
const timeline = ref<HTMLElement>()
const conversationHeader = ref<HTMLElement>()
const composerRegion = ref<HTMLElement>()
const textarea = ref<HTMLTextAreaElement>()
const delivery = ref<Record<string, Delivery>>({})
const sendErrors = ref<Record<string, string>>({})
const submitted = new Map<string, SubmittedDraft>()
const attachmentDrafts = reactive(new Map<string, DraftAttachment[]>())
const attachmentErrors = reactive(new Map<string, string>())
const preparingAttachments = reactive(new Set<string>())
const attachmentMenuOpen = ref(false)
const attachmentPreview = ref<DraftAttachment>()
const attachmentDialog = ref<HTMLDialogElement>()
const mobileViewportHeight = ref<number>()
const browsingQuestions = ref(false)
let nextAttachmentId = 0
let attachmentDraftGeneration = 0
const attachments = computed(() => (selected.value && attachmentDrafts.get(selected.value.id)) ?? [])
const attachmentError = computed(() => selected.value && attachmentErrors.get(selected.value.id))
const preparing = computed(() => !!selected.value && preparingAttachments.has(selected.value.id))
const pending = computed(() => selected.value && delivery.value[selected.value.id])
const sendKeys = composerKeys()
const slowSend = useSlowSend(() => pending.value?.clientId)
const uploading = computed(() => pending.value?.state === 'sending' &&
  pending.value.progress !== undefined && pending.value.progress !== 100)
const sendError = computed(() => selected.value ? sendErrors.value[selected.value.id] : '')
const visibleProjects = computed(() => {
  const groups = showAllProjects.value ? projects.value : projects.value.slice(0, projectPreviewCount)
  return groups.map(group => ({
    ...group,
    preview: projectPreview.preview(group.key, projectPages.value[group.key]?.threads ?? [], selected.value?.id),
  }))
})
const pinnedThreads = computed(() => threads.value.filter(thread => thread.pinned))
const recentThreads = computed(() => threads.value.filter(thread => !thread.pinned))
const projectNameCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const { name } of projects.value) counts.set(name, (counts.get(name) ?? 0) + 1)
  return counts
})
const visibleTurns = computed(() => turns.value.map(turn => ({
  ...turn,
  items: turn.items.filter(item => item.kind === 'user' || item.kind === 'progress' || item.kind === 'answer'),
})).filter(turn => turn.items.length || turn.edits))
const repliesByQuestionKey = computed(() => questionReplies(turns.value))
const latest = computed(() => turns.value.at(-1))
const activeStatus = computed(() => {
  if (!writeAccess.value && reason.value.includes('须确认最近一轮已完成') &&
      latest.value?.status.toLowerCase() === 'completed') return ''
  switch (latest.value?.status.toLowerCase()) {
    case 'inprogress': case 'in_progress': case 'running': return '进行中'
    case 'interrupted': return sharedTurn.value ? '已停止' : '状态待确认'
    case 'failed': return '执行失败'
    case 'completed': return '已完成'
    default: return ''
  }
})
const statusLabel = computed(() => previewing.value ? (historyError.value ? '上次同步' : '正在更新') : ({
  connecting: '连接中', live: '实时同步', reconnecting: '正在恢复连接', offline: '网络已断开',
})[connection.value])
const readiness = computed(() => sendReadiness({
  connection: connection.value, access: writeAccess.value, pending: !!pending.value,
  preparing: preparing.value, controlling: controlling.value, waiting: waitingForModel.value,
  preview: previewing.value, error: !!historyError.value, reason: reason.value, active: activeStatus.value,
}))
const hasContent = computed(() => !!(draft.value.trim() || attachments.value.length))
const resuming = ref(false)
const showResume = computed(() => !hasContent.value && !preparing.value && writeAccess.value &&
  latest.value?.status === 'interrupted' && sharedTurn.value?.turnId === latest.value.id && !sharedTurn.value.active)
const canSend = computed(() => hasContent.value && readiness.value.allowed && !stoppingShared.value && !resuming.value)
const handoffReadOnly = computed(() => {
  if (writeAccess.value || connection.value !== 'live' || historyError.value || previewing.value ||
      pending.value || selected.value?.sharedPin || !reason.value.includes('须确认最近一轮已完成')) return ''
  switch (latest.value?.status.toLowerCase()) {
    case undefined: return '此会话还没有发送过消息。可在接管后发送首条消息。'
    case 'interrupted': return '上一轮已中断。可在接管后继续此会话。'
    case 'failed': return '上一轮执行失败。可在接管后继续此会话。'
    case 'unknown': return '电脑暂未确认上一轮的状态。可在接管后核对并继续。'
    default: return ''
  }
})
const showSendReason = computed(() => handoffReadOnly.value || (readiness.value.text && (hasContent.value ||
  readiness.value.retry || connection.value === 'offline' || !!reason.value)))

let stream: EventSource | undefined
let reading: AbortController | undefined
let selectionEpoch = 0
let latestRead = 0
let listRefreshTimer: ReturnType<typeof setInterval> | undefined
let initialRepliesTimer: ReturnType<typeof setTimeout> | undefined
let listRequest: Promise<boolean> | undefined
let projectsRequest: Promise<void> | undefined
let listStream: EventSource | undefined
let listLive = false
let listRevision = 0
let head: ListPage | undefined
let tail: ListPage[] = []
let tailDirty = false
let listController: AbortController | undefined
let readingHead = false
let listScroll = 0
let drawerTrigger: HTMLElement | undefined
const desktop = matchMedia('(min-width: 761px)')
const narrowLayout = ref(!desktop.matches)
const taskCenterVisible = computed(() => tasksOpen.value &&
  (narrowLayout.value ? drawerOpen.value || !mobileView.value : sidebarOpen.value))
const systemTheme = matchMedia('(prefers-color-scheme: dark)')
const themeKey = 'codex-mobile:theme'
type Theme = 'system' | 'dark' | 'light'
function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeKey)
    if (saved === 'dark' || saved === 'light') return saved
  } catch { /* Follow the system when storage is unavailable. */ }
  return 'system'
}
const theme = ref<Theme>(savedTheme())
function applyTheme() {
  document.documentElement.dataset.theme = theme.value === 'system' ? (systemTheme.matches ? 'dark' : 'light') : theme.value
}
applyTheme()
watch(theme, value => {
  applyTheme()
  try { localStorage.setItem(themeKey, value) } catch { /* Keep the choice for this page. */ }
})
const conversationChrome = useImmersiveConversation({
  active: computed(() => narrowLayout.value && mobileView.value && !!selected.value),
  blocked: computed(() => drawerOpen.value || pinBusy.value ||
    attachmentMenuOpen.value || !!attachmentPreview.value),
  timeline,
  header: conversationHeader,
  footer: composerRegion,
})
const { immersive } = conversationChrome
let reconnectionTimer: ReturnType<typeof setTimeout> | undefined
let streamDeadline: ReturnType<typeof setTimeout> | undefined
let reconnectFailures = 0
let connectGeneration = 0
const checkingHistory = ref(false)
const replyToast = ref<Reply>()
let replyToastTimer: ReturnType<typeof setTimeout> | undefined
let replyReadFrame: number | undefined
let pendingReplyJump: { epoch: number } | undefined
const conversationVisible = computed(() => !!selected.value && (!narrowLayout.value || mobileView.value) && !drawerOpen.value)
const { replies, unreadReplies, feedRevision, recordRendered, pollReplies, refreshAfterPush } = useReplies(
  signal => json('/api/replies', { signal }),
  arrivals => {
    const activeId = conversationVisible.value ? selected.value?.id : undefined
    const reply = arrivals.find(entry => entry.thread.id !== activeId)
    if (!reply) return
    replyToast.value = reply
    clearTimeout(replyToastTimer)
    replyToastTimer = setTimeout(() => { replyToast.value = undefined }, 6_500)
  },
  cacheSuffix,
)

function listedThread(id: string) {
  return threads.value.find(thread => thread.id === id) ??
    Object.values(projectPages.value).flatMap(page => page.threads).find(thread => thread.id === id)
}
const quickThreads = computed(() => [...threads.value, ...Object.values(projectPages.value).flatMap(page => page.threads)])
function quickOpen(id: string, opened = true) {
  const thread = listedThread(id)
  if (thread && !thread.sharedPin) void (opened ? openVisitedThread(thread) : openThread(thread))
}
function rememberVisit(thread: Thread) {
  if (!disposed && !thread.sharedPin && selected.value?.id === thread.id && confirmedThread.value === thread.id)
    visit('codex', thread.id, titleOf(thread))
}
async function openVisitedThread(thread: Thread) {
  await openThread(thread, true, true)
  rememberVisit(thread)
}

const unreadThreads = computed(() => unreadReplies.value.map(reply => listedThread(reply.thread.id) ?? reply.thread))
const unreadThreadIds = computed(() => new Set(unreadThreads.value.map(thread => thread.id)))
const unreadProjectKeys = computed(() => new Set(unreadThreads.value.map(thread => thread.projectKey)))

async function openNotice(target: Notice & { fallback: () => void }) {
  const id = target.id
  const epoch = selectionEpoch
  let thread = listedThread(id)
  let cursor = threadCursor.value
  try {
    for (let n = 0; !thread && cursor && n < 12; n++) {
      const page: ListPage = await json<ListPage>('/api/threads' + cursorQuery(cursor))
      if (disposed || selectionEpoch !== epoch) return
      thread = page.threads.find(row => row.id === id)
      if (cursor === page.nextCursor) break
      cursor = page.nextCursor
    }
    if (!thread || thread.sharedPin) return target.fallback()
    readingPositions.delete(id)
    await openThread(thread, true, true, undefined, false)
    await nextTick()
    if (disposed || selected.value?.id !== id) return
    if (confirmedThread.value !== id) return target.fallback()
    if ('digest' in target) {
      if (target.digest || !approvals.value?.keys.length) return target.fallback()
      return
    }
    if (target.kind === 'reply') {
      const jump = { epoch: selectionEpoch }
      pendingReplyJump = jump
      try {
        const found = await jumpToReply({ thread, turnId: target.turnId, itemId: target.itemId, at: target.at }, jump)
        if (!found && !disposed && pendingReplyJump === jump) target.fallback()
      } finally {
        if (pendingReplyJump === jump) pendingReplyJump = undefined
      }
      return
    }
    for (let n = 0; n <= 3; n++) {
      if (disposed || selected.value?.id !== id) return
      const turn = Array.from(timeline.value?.querySelectorAll<HTMLElement>('[data-turn-id]') ?? [])
        .find(node => node.dataset.turnId === target.turnId)
      if (turn) { turn.scrollIntoView({ block: 'center' }); return }
      if (!historyCursor.value || n === 3) break
      await loadOlder()
      await nextTick()
    }
    target.fallback()
  } catch {
    if (!disposed && (selectionEpoch === epoch || selected.value?.id === id)) target.fallback()
  }
}

async function openReply(id: string, target?: Reply, opened = true) {
  const resolveThread = () => listedThread(id) ?? target?.thread ?? replies.value.find(reply => reply.thread.id === id)?.thread
  let thread = resolveThread()
  if (!thread) {
    await pollReplies()
    thread = resolveThread()
  }
  if (!thread) {
    await loadThreads(false, true)
    thread = resolveThread()
  }
  if (!thread) return false
  const alreadySelected = selected.value?.id === id
  readingPositions.delete(id)
  const opening = openThread(thread, true, !!target || opened)
  if (target) {
    const jump = { epoch: selectionEpoch }
    pendingReplyJump = jump
    try {
      await opening
      if (opened) rememberVisit(thread)
      if (pendingReplyJump === jump && !await jumpToReply(target, jump) && pendingReplyJump === jump) {
        replyJumpError.value = '暂时无法定位这条回复。'
      }
    } finally {
      if (pendingReplyJump === jump) pendingReplyJump = undefined
    }
    return true
  }
  await opening
  if (opened) rememberVisit(thread)
  if (alreadySelected && selected.value?.id === id) await scrollToBottom()
  return true
}

const notificationReply = ref<string>()
let openingNotification = false

function onReplyHash() {
  const id = location.hash.match(/^#reply=(.+)$/)?.[1]
  if (id && pushThreadId.test(id)) notificationReply.value = id
}

async function openNotificationReply() {
  const id = notificationReply.value
  if (!id || openingNotification || document.visibilityState !== 'visible') return
  openingNotification = true
  try {
    if (await openReply(id, undefined, false)) {
      if (notificationReply.value === id) notificationReply.value = undefined
      if (location.hash === '#reply=' + id) history.replaceState(history.state, '', location.pathname + location.search)
    }
  } finally {
    openingNotification = false
    if (notificationReply.value && notificationReply.value !== id) void openNotificationReply()
  }
}

watch([notificationReply, feedRevision], openNotificationReply, { flush: 'post' })
const pushSettings = usePush({
  settingsOpen,
  headers: scope ? { 'X-Mobile-Scope': scope } : undefined,
  host: scope ? 'Windows' : 'Mac',
  replyFeed: { replies, unreadReplies, feedRevision, pollReplies, refreshAfterPush,
    openReply: id => { notificationReply.value = id },
  },
})

function scheduleReplyRead() {
  if (previewing.value || replyReadFrame !== undefined || !conversationVisible.value) return
  replyReadFrame = requestAnimationFrame(() => {
    replyReadFrame = undefined
    const el = timeline.value
    const id = selected.value?.id
    if (previewing.value || !el || !id || !conversationVisible.value || document.visibilityState !== 'visible' ||
        attachmentPreview.value || slideToBottom.value || browsingQuestions.value || restoringPosition ||
        pendingReplyJump || olderLoading.value || !el.clientHeight ||
        el.scrollHeight - el.scrollTop - el.clientHeight > 4) return
    const rendered: { turnId: string; itemId: string }[] = []
    for (const answer of el.querySelectorAll<HTMLElement>('[data-completed-turn] [data-answer-id]')) {
      const turnId = answer.closest<HTMLElement>('[data-turn-id]')?.dataset.turnId
      const itemId = answer.dataset.answerId
      if (turnId === undefined || itemId === undefined) continue
      rendered.push({ turnId, itemId })
    }
    recordRendered(id, rendered)
  })
}

watch([visibleTurns, () => selected.value?.id, conversationVisible, olderLoading, attachmentPreview], scheduleReplyRead,
  { flush: 'post' })

const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function applyList(page: ListPage, pages: ListPage[]) {
  const scroll = threadList.value?.clientHeight ? threadList.value.scrollTop : listScroll
  const previous = new Map(threads.value.map(thread => [thread.id, thread]))
  const merged = new Map<string, Thread>()
  for (const thread of page.threads) {
    const old = previous.get(thread.id)
    const same = old && old.title === thread.title && old.project === thread.project &&
      old.updatedAt === thread.updatedAt && old.pinned === thread.pinned && old.sharedPin === thread.sharedPin &&
      old.canPin === thread.canPin && old.projectKey === thread.projectKey
    merged.set(thread.id, same ? old : thread)
  }
  for (const extra of pages) {
    for (const thread of extra.threads) {
      if (!merged.has(thread.id)) merged.set(thread.id, { ...thread, pinned: false })
    }
  }
  if (page.pinNotice) {
    for (const thread of previous.values()) {
      if (thread.pinned && !thread.sharedPin && !merged.has(thread.id)) merged.set(thread.id, thread)
    }
  }
  const first = !head
  firstListReady.value = true
  head = page
  tail = pages
  pinNotice.value = page.pinNotice || ''
  listError.value = ''
  threadCursor.value = (tail.at(-1) ?? head).nextCursor
  const rows = [...merged.values()]
  const sorted = [...rows.filter(thread => thread.pinned), ...rows.filter(thread => !thread.pinned)]
  if (sorted.length !== threads.value.length || sorted.some((thread, i) => thread !== threads.value[i])) threads.value = sorted
  for (const projectPage of Object.values(projectPages.value)) {
    projectPage.threads = projectPage.threads.map(thread => {
      const latest = merged.get(thread.id)
      if (latest) return { ...latest, projectKey: thread.projectKey, project: thread.project }
      return page.pinNotice || !thread.pinned ? thread : { ...thread, pinned: false }
    })
  }
  const current = selected.value
  if (current) {
    const latest = listedThread(current.id)
    if (current.sharedPin && !merged.has(current.id)) {
      selectionEpoch++
      reading?.abort()
      stopStream()
      closeAttachmentPreview()
      readingPositions.delete(current.id)
      turns.value = []
      selected.value = undefined
      mobileView.value = false
      writeAccess.value = false; sharedTurn.value = undefined
      historyCursor.value = null
      pinFeedback.value = '其他账号的置顶会话已不可用。'
    } else if (latest) selected.value = latest
    else if (!page.pinNotice && current.pinned) selected.value = { ...current, pinned: false }
  } else if (first && !handoffLoading.value) {
    const resume = scope && takeResume(scope)
    openingTarget.value = false
    if (notice) void openNotice(notice)
    else if (quickTarget) {
      if (listedThread(quickTarget)) quickOpen(quickTarget, openedTarget)
      else pinFeedback.value = '无法找到目标会话，请刷新列表。'
    }
    else if (resume) void resumeAfterUpdate(resume)
    else if (desktop.matches && threads.value.length) void openThread(threads.value[0], false)
  }
  if (first && handoffLoading.value) void resumeAfterHandoff()
  void nextTick(() => {
    if (threadList.value?.clientHeight) threadList.value.scrollTop = scroll
  })
}

function acceptHead(page: ListPage) {
  cachedList.value = false
  if (scope && !disposed) previews.writeList(scope, page, projects.value)
  listRevision++
  // Keep only previously paged rows while following the new cursor chain.
  const ids = new Set(page.threads.map(thread => thread.id))
  const pages = page.nextCursor ? tail.map(extra => ({
    ...extra, threads: extra.threads.filter(thread => !ids.has(thread.id)),
  })) : []
  tailDirty = pages.length > 0
  applyList(page, pages)
}

function loadThreads(more = false, quiet = false, refreshTail = false) {
  if (listRequest) return listRequest
  const controller = new AbortController()
  listController = controller
  let revision = listRevision
  listBusy.value = true
  loadingMore.value = more
  if (!quiet || !head) {
    listLoading.value = true
    listError.value = ''
  }
  const read = (cursor: string | null) =>
    json<ListPage & { projects?: Project[] | null }>('/api/threads' +
      (scope && !cursor ? '?projects=1' : cursorQuery(cursor)), { signal: controller.signal })
  listRequest = (async () => {
    try {
      if (!more && !refreshTail) {
        readingHead = true
        const page = await read(null)
        readingHead = false
        if (controller.signal.aborted) return false
        if (revision === listRevision) {
          if (scope && Array.isArray(page.projects)) {
            projects.value = page.projects
            projectsError.value = ''
          } else if (scope) void loadProjects()
          acceptHead(page)
        }
        if (!tailDirty) return !pinNotice.value
      }
      if (!head) return false
      const count = tail.length + Number(more)
      let pages = tailDirty || refreshTail ? [] : [...tail]
      revision = listRevision
      let cursor = (pages.at(-1) ?? head).nextCursor
      let retry = more
      while (cursor && pages.length < count) {
        const page = await read(cursor)
        if (controller.signal.aborted) return false
        if (revision !== listRevision) {
          if (!retry) return false
          retry = false
          revision = listRevision
          pages = []
          cursor = head.nextCursor
          continue
        }
        pages.push(page)
        cursor = page.nextCursor
      }
      tailDirty = false
      applyList(head, pages)
      return !pinNotice.value
    } catch (error) {
      if (revision === listRevision && !controller.signal.aborted && (!quiet || !threads.value.length)) {
        listError.value = error instanceof Error ? error.message : '无法加载会话列表。'
      }
      return false
    } finally {
      listLoading.value = false
      listBusy.value = false
      loadingMore.value = false
      listRequest = undefined
      listController = undefined
      const supersededHead = readingHead && revision !== listRevision
      readingHead = false
      if (supersededHead && tailDirty && listActive()) void loadThreads(false, true, true)
    }
  })()
  return listRequest
}

function listActive() {
  return !disposed && document.visibilityState === 'visible' && navigator.onLine && !pinBusy.value
}

function stopListStream() {
  listStream?.close()
  listStream = undefined
  listLive = false
  listController?.abort()
}

function connectList(afterRead = false) {
  if (!listActive() || listStream || typeof EventSource === 'undefined') return
  let events: EventSource
  try {
    events = eventStream('/api/list-events' + (scope && afterRead ? '?afterRead=1' : ''))
  } catch {
    return
  }
  listStream = events
  events.onmessage = event => {
    if (events !== listStream || !listActive()) return
    try {
      const data = JSON.parse(event.data)
      if (scope && data.scope !== undefined) validateScope(200, data, true)
      const page = data as ListPage
      if (!Array.isArray(page.threads) || !page.threads.every(thread => typeof thread?.id === 'string') ||
        (page.nextCursor !== null && typeof page.nextCursor !== 'string')) throw new Error('Invalid list')
      listLive = true
      if (readingHead) listController?.abort()
      acceptHead(page)
      if (tailDirty && !listRequest) void loadThreads(false, true, true)
    } catch {
      stopListStream()
    }
  }
  events.onerror = () => {
    if (events !== listStream) return
    listLive = false
    if (scope) stopListStream()
    else if (events.readyState === EventSource.CLOSED) listStream = undefined
  }
}

function startList(quiet = false) {
  if (scope) {
    void loadThreads(false, quiet).then(ok => {
      if (!listActive()) return
      connectList(ok)
      if (!quiet) initialRepliesTimer = setTimeout(pollReplies, 800)
    })
  } else {
    connectList()
    void loadThreads(false, quiet)
    void loadProjects()
  }
}

function loadProjects() {
  if (projectsRequest) return projectsRequest
  projectsRequest = (async () => {
    try {
      const directory = await json<{ projects: Project[] }>('/api/projects')
      projects.value = directory.projects
      projectsError.value = ''
    } catch (error) {
      if (error instanceof RequestError && error.status !== 404) projectsError.value = error.message
    } finally {
      projectsRequest = undefined
    }
  })()
  return projectsRequest
}

async function loadProject(key: string, more = false) {
  const previous = projectPages.value[key]
  const revision = listRevision
  if (previous?.loading || (more && !previous?.nextCursor)) return
  projectPages.value[key] = { sharedRoot: previous?.sharedRoot, threads: previous?.threads ?? [], nextCursor: previous?.nextCursor ?? null, paged: previous?.paged ?? false, loading: true, error: '' }
  try {
    const path = '/api/projects/' + encodeURIComponent(key) + '/threads'
    const page = await json<ListPage>(path + cursorQuery(more ? previous.nextCursor : null))
    const merged = new Map(page.threads.map(thread => [thread.id, thread]))
    for (const thread of projectPages.value[key].threads) {
      if (!merged.has(thread.id)) merged.set(thread.id, thread)
    }
    if (revision !== listRevision) {
      for (const [id, thread] of merged) {
        const latest = threads.value.find(row => row.id === id)
        if (latest) merged.set(id, { ...latest, projectKey: thread.projectKey, project: thread.project })
        else if (!pinNotice.value && thread.pinned) merged.set(id, { ...thread, pinned: false })
      }
    }
    const refreshed = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    projectPages.value[key] = {
      threads: refreshed,
      sharedRoot: page.sharedRoot || previous?.sharedRoot,
      nextCursor: more || !previous?.paged ? page.nextCursor : previous.nextCursor,
      paged: more || previous?.paged || false,
      loading: false,
      error: '',
    }
    if (selected.value?.projectKey === key) selected.value = listedThread(selected.value.id) ?? selected.value
  } catch (error) {
    projectPages.value[key].error = error instanceof Error ? error.message : '无法读取项目会话。'
    projectPages.value[key].loading = false
  }
}

function toggleProject(key: string) {
  if (openProjects.value.has(key)) {
    openProjects.value.delete(key)
  } else {
    openProjects.value.add(key)
    void loadProject(key)
  }
}

function openDrawer(event: MouseEvent) {
  attachmentMenuOpen.value = false
  closeAttachmentPreview()
  if (threadList.value?.clientHeight) listScroll = threadList.value.scrollTop
  drawerTrigger = event.currentTarget as HTMLElement
  drawerOpen.value = true
  conversationChrome.reveal()
  void nextTick(() => {
    if (threadList.value) threadList.value.scrollTop = unreadThreads.value.length ? 0 : listScroll
    drawerClose.value?.focus({ preventScroll: true })
  })
  if (!scope) {
    void loadThreads(false, true)
    void loadProjects()
  }
}

function closeDrawer(restoreFocus = true) {
  if (threadList.value?.clientHeight) listScroll = threadList.value.scrollTop
  drawerOpen.value = false
  const trigger = drawerTrigger
  if (restoreFocus) void nextTick(() => (trigger?.isConnected ? trigger : mobileMenu.value)?.focus())
  drawerTrigger = undefined
}

function onDrawerKey(event: KeyboardEvent) {
  if (!drawerOpen.value || desktop.matches) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeDrawer()
  }
  if (event.key !== 'Tab') return
  const controls = Array.from(sidebar.value?.querySelectorAll<HTMLElement>('button:not([disabled]), input, select') ?? [])
    .filter(control => control.getClientRects().length)
  const first = controls[0]
  const last = controls.at(-1)
  const focusOutside = !sidebar.value?.contains(document.activeElement)
  if (event.shiftKey && (focusOutside || document.activeElement === first)) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && (focusOutside || document.activeElement === last)) {
    event.preventDefault()
    first?.focus()
  }
}

async function renameThread(id: string, name: string) {
  const result = await json<{ state: string }>(threadUrl(id) + '/rename', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mobile-Request': '1' },
    body: JSON.stringify({ name }),
  })
  await listRequest
  await loadThreads()
  if (result.state !== 'confirmed') throw Error('名称尚未确认，请刷新会话列表。')
  if (selected.value?.id === id) selected.value = { ...selected.value, title: name }
}
async function togglePin(thread: Thread) {
  if (!showPinAction(thread) || pinBusy.value) return
  pinBusy.value = true
  stopListStream()
  pinActionId.value = thread.id
  clearTimeout(feedbackTimer)
  pinFeedback.value = ''
  const pinned = !thread.pinned
  try {
    const result = await json<{ state: 'confirmed' | 'unknown'; pinned: boolean; message?: string }>(threadUrl(thread.id) + '/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mobile-Request': '1' },
      body: JSON.stringify({ pinned }),
    })
    if (result.state === 'unknown') {
      pinFeedback.value = result.message || '置顶操作结果待确认，请核对置顶列表。'
    } else {
      pinFeedback.value = result.message || (result.pinned ? '已置顶。' : '已取消置顶。') + '桌面侧栏可能稍后更新。'
    }
    await listRequest
    const refreshed = await loadThreads()
    if (!refreshed && result.state === 'confirmed') pinFeedback.value += ' 会话列表暂未同步，请刷新后核对。'
  } catch (error) {
    if (error instanceof RequestError) {
      pinFeedback.value = error.message
    } else {
      pinFeedback.value = '连接中断，置顶操作结果待确认，请核对置顶列表。'
      await listRequest
      await loadThreads()
    }
  } finally {
    pinBusy.value = false
    if (disposed) return
    connectList()
    feedbackTimer = setTimeout(() => { pinFeedback.value = '' }, 6500)
  }
}

function onLayoutChange() {
  narrowLayout.value = !desktop.matches
  if (desktop.matches && drawerOpen.value) closeDrawer(false)
  updateComposerViewport()
}

const draftPrefix = 'codex-mobile:draft:' + (scope ? 'windows:' + scope + ':' : '')
const deliveryKey = 'codex-mobile:delivery' + cacheSuffix

function getDraft(id: string) {
  try { return localStorage.getItem(draftPrefix + id) ?? '' } catch { return '' }
}

function saveDraft(id: string, value: string) {
  try {
    if (value) localStorage.setItem(draftPrefix + id, value)
    else localStorage.removeItem(draftPrefix + id)
  } catch { /* Draft remains in the current tab. */ }
}

const memoryDrafts = new Map<string, string>()
const textDraftVersions = new Map<string, number>()
let nextTextDraftVersion = 0

function editDraft(value: string) {
  const id = selected.value?.id
  if (!id) return
  draft.value = value
  textDraftVersions.set(id, ++nextTextDraftVersion)
  memoryDrafts.set(id, value)
  saveDraft(id, value)
}

async function addAttachments(id: string, files: File[], imagesOnly: boolean) {
  if (preparingAttachments.has(id)) return
  const generation = attachmentDraftGeneration
  preparingAttachments.add(id)
  attachmentErrors.delete(id)
  const problems: string[] = []
  try {
    for (const file of files) {
      if ((attachmentDrafts.get(id)?.length ?? 0) >= attachmentLimit) {
        problems.push(`每条消息最多添加 ${attachmentLimit} 个附件。`)
        break
      }
      try {
        const prepared = await prepareAttachment(file, imagesOnly)
        if (generation !== attachmentDraftGeneration) return
        const current = attachmentDrafts.get(id) ?? []
        const total = current.reduce((size, attachment) => size + attachment.file.size, prepared.file.size)
        if (total > attachmentsMaxBytes) throw new Error('附件总大小最多 20 MiB。')
        attachmentDrafts.set(id, [...current, { id: ++nextAttachmentId, ...prepared }])
      } catch (error) {
        if (generation !== attachmentDraftGeneration) return
        problems.push(`${file.name} · ${error instanceof Error ? error.message : '无法读取附件。'}`)
      }
    }
    if (problems.length) {
      const suffix = problems.length <= 2 ? '' : ` 另有 ${problems.length - 2} 项未添加。`
      attachmentErrors.set(id, problems.slice(0, 2).join(' ') + suffix)
    }
  } finally {
    if (generation === attachmentDraftGeneration) preparingAttachments.delete(id)
  }
}

function onComposerPaste(event: ClipboardEvent) {
  const id = selected.value?.id
  const clipboard = event.clipboardData
  if (!id || !clipboard) return
  const files = Array.from(clipboard.files).filter(isClipboardImage)
  if (!files.length) {
    for (const item of clipboard.items) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (!files.length) return
  if (!clipboard.getData('text/plain')) event.preventDefault()
  void addAttachments(id, files, true)
}

function showAttachment(attachment: DraftAttachment) {
  attachmentPreview.value = attachment
  attachmentDialog.value?.showModal()
}

function closeAttachmentPreview() {
  attachmentDialog.value?.close()
  attachmentPreview.value = undefined
}

function removeAttachments(id: string, ids: Set<number>) {
  const current = attachmentDrafts.get(id)
  if (!current) return
  const remaining = current.filter(attachment => !ids.has(attachment.id))
  for (const attachment of current) {
    if (!ids.has(attachment.id)) continue
    if (attachmentPreview.value?.id === attachment.id) closeAttachmentPreview()
  }
  if (remaining.length) attachmentDrafts.set(id, remaining)
  else attachmentDrafts.delete(id)
}

function removeAttachment(id: number) {
  if (!selected.value) return
  removeAttachments(selected.value.id, new Set([id]))
  attachmentErrors.delete(selected.value.id)
}

function clearAttachmentDrafts() {
  attachmentDraftGeneration++
  attachmentMenuOpen.value = false
  closeAttachmentPreview()
  attachmentDrafts.clear()
  attachmentErrors.clear()
  preparingAttachments.clear()
}

function clearDrafts() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(draftPrefix)) localStorage.removeItem(key)
    }
  } catch { /* The in-memory drafts can still be cleared. */ }
  memoryDrafts.clear()
  textDraftVersions.clear()
  clearAttachmentDrafts()
  draft.value = ''
  settingsOpen.value = false
}

function setDelivery(id: string, value?: Delivery) {
  if (disposed) return
  if (value) delivery.value[id] = value
  else delete delivery.value[id]
  try {
    const entries = Object.entries(delivery.value).map(([threadId, record]) => [
      threadId, { clientId: record.clientId, state: record.state },
    ])
    sessionStorage.setItem(deliveryKey, JSON.stringify(Object.fromEntries(entries)))
  } catch { /* Keep monitoring within the current page. */ }
}

function clearSubmittedDraft(id: string, clientId: string) {
  const snapshot = submitted.get(clientId)
  if (!snapshot) return
  const current = selected.value?.id === id ? draft.value : memoryDrafts.get(id) ?? getDraft(id)
  if (textDraftVersions.get(id) === snapshot.textVersion && current === snapshot.text) {
    if (selected.value?.id === id) draft.value = ''
    memoryDrafts.delete(id)
    saveDraft(id, '')
  }
  removeAttachments(id, snapshot.attachmentIds)
  submitted.delete(clientId)
}

function reconcile(id: string, incoming: Turn[]) {
  const record = delivery.value[id]
  if (!record || !incoming.some(turn => turn.items.some(item => item.kind === 'user' && item.clientId === record.clientId))) return
  clearSubmittedDraft(id, record.clientId)
  setDelivery(id)
}

type ReadingPosition = {
  previewUntil?: number
  turns: Turn[]
  cursor: string | null
  anchor?: string
  offset: number
  scrollTop: number
}
const readingPositions = new Map<string, ReadingPosition>()
let restoringPosition = false
let questionScrollInput = false
let readingAnchorObserver: ResizeObserver | undefined
let updateSeekEpoch: number | undefined

function captureForUpdate(): Resume | string | undefined {
  if (Object.values(delivery.value).some(record => record.state === 'sending') || pinBusy.value || controlling.value)
    return '正在提交，请稍后再更新'
  if (preparingAttachments.size || attachmentDrafts.size)
    return '有未发送的附件，请先发送或移除'
  for (const [id, text] of memoryDrafts) {
    if (getDraft(id) !== text) return '草稿未保存或已在其他窗口更改，已暂停更新'
  }
  const thread = selected.value
  if (!thread) return
  if (getDraft(thread.id) !== draft.value) return '当前草稿与本地记录不一致，已暂停更新'
  if (historyLoading.value || olderLoading.value || restoringPosition) return '正在读取会话，请稍后再更新'
  return { id: thread.id, project: thread.projectKey, bookmark: thread.sharedPin ? undefined : currentBookmark() }
}

function currentBookmark(): Bookmark | undefined {
  const el = timeline.value
  if (el?.clientHeight && distanceFromBottom(el) > 4) {
    const top = readerTop(el)
    const node = Array.from(el.querySelectorAll<HTMLElement>('[data-reading-item]'))
      .find(item => item.getBoundingClientRect().bottom > top)
    if (node?.dataset.readingItem) {
      return { anchor: node.dataset.readingItem, offset: node.getBoundingClientRect().top - top }
    }
  }
}

async function resumeAfterUpdate(resume: Resume) {
  // Only use fresh, authorized list rows. Never reuse account data from storage.
  const epoch = selectionEpoch
  const cancelled = () => disposed || selectionEpoch !== epoch || !!selected.value
  let thread = listedThread(resume.id)
  const findPage = async (url: string, cursor: string | null, first = false) => {
    for (let page = 0; !thread && !cancelled() && (first || cursor) && page < 12; page++) {
      first = false
      const rows: ListPage = await json<ListPage>(url + cursorQuery(cursor))
      thread = rows.threads.find(row => row.id === resume.id)
      if (cursor === rows.nextCursor) break
      cursor = rows.nextCursor
    }
  }
  if (!thread && resume.project) {
    try { await findPage('/api/projects/' + resume.project + '/threads', null, true) } catch { /* Try recent threads. */ }
  }
  if (!thread) {
    try { await findPage('/api/threads', threadCursor.value) } catch { /* Leave the verified list visible. */ }
  }
  if (cancelled()) return
  if (!thread) { pinFeedback.value = '已更新，未找到原会话，请从列表重新打开'; return }
  await openThread(thread, true, true, thread.sharedPin ? undefined : resume.bookmark)
}

async function resumeAfterHandoff() {
  const id = props.handoffThreadId
  let message: string | undefined
  const epoch = selectionEpoch
  const cancelled = () => disposed || selectionEpoch !== epoch || !!selected.value
  try {
    if (!id) return
    let thread = listedThread(id)
    let cursor = threadCursor.value
    const seen = new Set<string>()
    while (!thread && cursor && !seen.has(cursor) && !cancelled()) {
      seen.add(cursor)
      const rows = await json<ListPage>('/api/threads' + cursorQuery(cursor))
      thread = rows.threads.find(row => row.id === id)
      cursor = rows.nextCursor
    }
    if (cancelled()) return
    if (!thread || thread.sharedPin) {
      message = '电脑的会话列表中未找到刚才打开的会话。请从列表选择。'
      return
    }
    await openThread(thread, true, true, undefined, false)
  } catch {
    if (!cancelled()) message = '暂时无法恢复刚才的会话。请从电脑的会话列表重新打开。'
  } finally {
    if (!disposed) {
      handoffLoading.value = false
      emit('handoffComplete', message)
    }
  }
}

function distanceFromBottom(el: HTMLElement) { return el.scrollHeight - el.scrollTop - el.clientHeight }
function readerTop(el: HTMLElement) {
  const inset = narrowLayout.value && !immersive.value ? conversationHeader.value?.offsetHeight ?? 0 : 0
  return el.getBoundingClientRect().top + inset
}

function rememberReadingPosition(id: string) {
  if (previewing.value || selected.value?.sharedPin || (scope && historyLoading.value)) return
  const el = timeline.value
  if (!el || !el.clientHeight || !turns.value.length || restoringPosition) return
  readingPositions.delete(id)
  const atBottom = distanceFromBottom(el) <= 4 && !browsingQuestions.value
  if (atBottom && (!scope || turns.value.length > 100)) return
  const top = readerTop(el)
  const item = Array.from(el.querySelectorAll<HTMLElement>('[data-reading-item]'))
    .find(node => node.getBoundingClientRect().bottom > top)
  readingPositions.set(id, {
    previewUntil: atBottom ? performance.now() + 45_000 : undefined,
    turns: turns.value, cursor: historyCursor.value, anchor: item?.dataset.readingItem,
    offset: item ? item.getBoundingClientRect().top - top : 0, scrollTop: el.scrollTop,
  })
  let cachedTurns = [...readingPositions.values()].reduce((count, position) => count + position.turns.length, 0)
  for (const [cachedId, position] of readingPositions) {
    if (cachedId === id || (readingPositions.size <= 8 && cachedTurns <= 600)) break
    readingPositions.delete(cachedId)
    cachedTurns -= position.turns.length
  }
}

async function jumpToReply(reply: Reply, jump: { epoch: number }) {
  const key = JSON.stringify([reply.turnId, reply.itemId])
  const el = timeline.value
  if (!el) return false
  const find = () => Array.from(el.querySelectorAll<HTMLElement>('[data-answer-id]'))
    .find(node => node.dataset.readingItem === key)
  let target = find()
  if (!target) {
    await refreshHistory()
    await nextTick()
    if (pendingReplyJump !== jump) return false
    target = find()
  }
  for (let attempt = 0; !target && historyCursor.value && attempt < 3; attempt++) {
    const cursor = historyCursor.value
    await loadOlder()
    if (pendingReplyJump !== jump) return false
    target = find()
    if (historyCursor.value === cursor) break
  }
  if (!target || !conversationVisible.value || !el.clientHeight) return false
  readingAnchorObserver?.disconnect()
  browsingQuestions.value = false
  questionScrollInput = false
  el.scrollTop += target.getBoundingClientRect().top - readerTop(el) - 16
  onTimelineScroll()
  const bottomInset = narrowLayout.value ? composerRegion.value?.offsetHeight ?? 0 : 0
  const { top, bottom } = target.getBoundingClientRect()
  if (document.visibilityState === 'visible' && bottom > readerTop(el) && top < el.getBoundingClientRect().bottom - bottomInset) {
    recordRendered(reply.thread.id, [reply])
  }
  return true
}

function noteReadingInput() {
  if (updateSeekEpoch === selectionEpoch) {
    updateSeekEpoch = undefined
    restoringPosition = false
  }
  pendingReplyJump = undefined
  readingAnchorObserver?.disconnect()
  if (browsingQuestions.value) questionScrollInput = true
}

function onTimelineKey(event: KeyboardEvent) {
  if (event.target === timeline.value && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) {
    noteReadingInput()
  }
}

watch(attachmentMenuOpen, open => {
  if (!open) return
  conversationChrome.reveal()
})

async function scrollToBottom() {
  const epoch = selectionEpoch
  await nextTick()
  if (selectionEpoch !== epoch || restoringPosition) return
  readingAnchorObserver?.disconnect()
  browsingQuestions.value = false
  questionScrollInput = false
  if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight
  slideToBottom.value = false
  scheduleReplyRead()
}

function onTimelineScroll() {
  const el = timeline.value
  if (!el || restoringPosition) return
  if (scope && !previewing.value) {
    clearTimeout(positionTimer)
    positionTimer = setTimeout(rememberVisibleThread, 500)
  }
  if (questionScrollInput) {
    browsingQuestions.value = false
    questionScrollInput = false
  }
  slideToBottom.value = distanceFromBottom(el) >= 75
  if (!slideToBottom.value) scheduleReplyRead()
}

function mergeLatest(id: string, page: HistoryPage, initial = false) {
  if (disposed || selected.value?.id !== id) return
  confirmedThread.value = id
  const wasPreview = previewing.value
  previewing.value = false
  if (scope && !selected.value.sharedPin) {
    previews.writeDetail(scope, selected.value, page.turns)
    if (initial || wasPreview || restoringPosition) previews.remember(scope, selected.value, restoringBookmark)
  }
  // A stream frame can arrive after the user scrolled but before the scroll event.
  const el = timeline.value
  if (el?.clientHeight && !restoringPosition && distanceFromBottom(el) >= 75) slideToBottom.value = true
  const follow = !slideToBottom.value && !browsingQuestions.value && !restoringPosition
  const known = new Set(page.turns.map(turn => turn.id))
  const seed = initial || wasPreview || turns.value.length === 0
  if (seed) {
    turns.value = page.turns
    historyCursor.value = page.nextCursor
  } else if (page.turns.length) {
    turns.value = [...turns.value.filter(turn => !known.has(turn.id)), ...page.turns]
  }
  approvals.value = page.approvals
  waitingStatus.value = page.waitingStatus
  sharedTurn.value = page.shared
  if (page.shared) sharedAvailable.value=true
  writeAccess.value = page.writable
  reason.value = page.reason
  if (page.settings) threadSettings.value = page.settings
  contextUsage.value = page.contextUsage
  if (scope && !controlling.value) settingsChange.value = page.settingsChange ?? null
  reconcile(id, page.turns)
  if (pendingReplyJump?.epoch !== selectionEpoch) {
    if (follow || (seed && !wasPreview && !restoringPosition)) void scrollToBottom()
    if (seed && !visibleTurns.value.length && page.nextCursor) void loadOlder()
  }
}

async function refreshHistory(initial = false) {
  const id = selected.value?.id
  if (!id || disposed) return
  const epoch = selectionEpoch
  const version = latestRead
  reading?.abort()
  const controller = new AbortController()
  reading = controller
  checkingHistory.value = true
  if (initial) historyLoading.value = true
  try {
    const page = await json<HistoryPage>(threadUrl(id), { signal: controller.signal })
    if (epoch !== selectionEpoch || controller.signal.aborted || latestRead !== version) return
    mergeLatest(id, page, initial)
    historyError.value = ''
    return true
  } catch (error) {
    if (epoch !== selectionEpoch || controller.signal.aborted || latestRead !== version) return
    const revoked = error instanceof RequestError && [401,403,404,410].includes(error.status)
    if (scope && (revoked || (initial && !previewing.value))) {
      if (revoked) {
        previews.forget(scope, id)
        if (autoOpening === id) {
          autoOpening = undefined
          selected.value = undefined
          mobileView.value = false
          pinFeedback.value = '上次打开的会话已不可用，请选择其他会话。'
        }
      }
      previewing.value = false
      writeAccess.value = false; sharedTurn.value = undefined
      threadSettings.value = undefined
      contextUsage.value = undefined
      settingsChange.value = null
      historyCursor.value = null
      turns.value = []
      readingPositions.delete(id)
    }
    historyError.value = error instanceof Error ? error.message : '无法加载会话。'
    return false
  } finally {
    if (epoch === selectionEpoch && reading === controller) {
      checkingHistory.value = false
      historyLoading.value = false
    }
  }
}

function stopStream() {
  connectGeneration++
  stream?.close()
  stream = undefined
  clearTimeout(reconnectionTimer)
  clearTimeout(streamDeadline)
}

function retryStream() {
  stopStream()
  connection.value = navigator.onLine ? 'reconnecting' : 'offline'
  if (disposed || !navigator.onLine || document.hidden) return
  reconnectionTimer = setTimeout(() => recover(), retryDelay(reconnectFailures++))
}

function watchStream(events: EventSource) {
  clearTimeout(streamDeadline)
  // Windows sends full frames periodically. Mac idle heartbeats are SSE
  // comments, invisible to onmessage, so only time out its initial handshake.
  if (!scope && events.readyState === EventSource.OPEN) return
  streamDeadline = setTimeout(() => {
    if (stream === events) retryStream()
  }, scope && events.readyState === EventSource.OPEN ? 45_000 : 15_000)
}

function connect(id: string, afterRead = false) {
  stopStream()
  if (!navigator.onLine) {
    connection.value = 'offline'
    return
  }
  // Keep the wire baseline separate from paged history and concurrent GETs.
  type Frame = HistoryPage & { revision?: number; baseRevision?: number; offset?: number; keep?: number }
  let baseline: Frame | undefined
  let events: EventSource
  try {
    events = eventStream(threadUrl(id) + '/events?delta=1' + (scope && afterRead ? '&afterRead=1' : ''))
  } catch { retryStream(); return }
  stream = events
  watchStream(events)
  events.onopen = () => {
    if (events !== stream) return
    watchStream(events)
    baseline = undefined
    if (events === stream) connection.value = afterRead ? 'live' : 'connecting'
  }
  events.onmessage = event => {
    if (events !== stream) return
    try {
      const data = JSON.parse(event.data)
      if (scope && data.scope !== undefined) validateScope(200, data, true)
      const page = data as Frame
      if (!Array.isArray(page.turns)) throw new Error('Missing history')
      if (page.baseRevision !== undefined) {
        const { offset = -1, keep = 0 } = page
        if (!baseline || baseline.revision !== page.baseRevision || page.revision !== page.baseRevision + 1 ||
          !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(keep) || keep < 1 ||
          offset + keep > baseline.turns.length) throw new Error('Invalid history delta')
        page.turns = baseline.turns.slice(offset, offset + keep).concat(page.turns)
      }
      baseline = page
      latestRead++
      mergeLatest(id, page)
      historyError.value = ''
      historyLoading.value = false
      connection.value = 'live'
      reconnectFailures = 0
      watchStream(events)
    } catch {
      // A skipped delta cannot be repaired by another delta. Reconnect for a full page.
      retryStream()
    }
  }
  events.onerror = () => {
    if (events !== stream) return
    connection.value = navigator.onLine ? 'reconnecting' : 'offline'
    if (scope || events.readyState === EventSource.CLOSED) retryStream()
    else watchStream(events)
  }
}

function readAndConnect(id: string, initial = false) {
  const epoch = selectionEpoch
  const generation = connectGeneration
  const result = refreshHistory(initial)
  if (scope) {
    void result.then(ok => {
      if (!disposed && epoch === selectionEpoch && generation === connectGeneration &&
          selected.value?.id === id && !stream) connect(id, !!ok)
    })
  } else connect(id)
  return result
}

async function openThread(thread: Thread, reveal = true, waitForHistory = false, bookmark?: Bookmark, allowPreview = true) {
  pendingReplyJump = undefined
  replyJumpError.value = ''
  const previousId = selected.value?.id
  if (previousId && thread.id !== previousId) rememberReadingPosition(previousId)
  if (reveal) {
    if (narrowLayout.value) settingsOpen.value = false
    if (replyToast.value?.thread.id === thread.id) replyToast.value = undefined
    if (threadList.value?.clientHeight) listScroll = threadList.value.scrollTop
    if (drawerOpen.value) closeDrawer(false)
    mobileView.value = true
    sidebarOpen.value = true
    conversationChrome.reset()
  }
  if (thread.id === selected.value?.id) {
    if (reveal) await nextTick().then(() => timeline.value?.focus({ preventScroll: true }))
    return
  }
  const epoch = ++selectionEpoch
  reconnectFailures = 0
  controlling.value = false
  clearTimeout(positionTimer)
  if (autoOpening !== thread.id) autoOpening = undefined
  restoringBookmark = bookmark
  readingAnchorObserver?.disconnect()
  const cached = thread.sharedPin || !allowPreview ? undefined : readingPositions.get(thread.id)
  const position = cached?.previewUntil ? undefined : cached
  const preview = cached?.previewUntil && cached.previewUntil > performance.now() ? cached.turns :
    scope && allowPreview && !thread.sharedPin && !position ? previews.detail(scope, thread.id) : undefined
  previewing.value = !!preview?.length
  updateSeekEpoch = bookmark ? epoch : undefined
  restoringPosition = !!position || !!bookmark
  browsingQuestions.value = restoringPosition
  questionScrollInput = false
  reading?.abort()
  stopStream()
  attachmentMenuOpen.value = false
  closeAttachmentPreview()
  selected.value = thread
  turns.value = position?.turns ?? preview ?? []
  historyCursor.value = position?.cursor ?? null
  olderLoading.value = false
  historyLoading.value = false
  historyError.value = ''
  olderError.value = ''
  writeAccess.value = false; sharedTurn.value = undefined
  reason.value = ''
  threadSettings.value = undefined
  contextUsage.value = undefined
  settingsChange.value = null
  slideToBottom.value = restoringPosition
  draft.value = memoryDrafts.get(thread.id) ?? getDraft(thread.id)
  connection.value = navigator.onLine ? 'connecting' : 'offline'
  const firstRead = readAndConnect(thread.id, !position)
  await nextTick()
  if (epoch !== selectionEpoch) return
  if (preview && !bookmark) void scrollToBottom()
  const el = timeline.value
  const target = bookmark ?? position
  if (el && target) {
    const findAnchor = () => Array.from(el.querySelectorAll<HTMLElement>('[data-reading-item]'))
      .find(node => node.dataset.readingItem === target.anchor)
    if (bookmark) {
      const cachedAnchor = preview && findAnchor()
      if (cachedAnchor) el.scrollTop += cachedAnchor.getBoundingClientRect().top - readerTop(el) - bookmark.offset
      const ok = await firstRead
      await nextTick()
      for (let i = 0; ok && i < 12 && historyCursor.value && !findAnchor(); i++) {
        if (disposed || epoch !== selectionEpoch || updateSeekEpoch !== epoch) return
        const before = historyCursor.value
        await loadOlder()
        if (historyCursor.value === before) break
      }
      if (disposed || epoch !== selectionEpoch || updateSeekEpoch !== epoch) return
      updateSeekEpoch = undefined
      if (!selected.value) { restoringPosition = false; restoringBookmark = undefined; return }
    }
    const anchor = findAnchor()
    if (anchor) {
      const restore = () => {
        if (!anchor.isConnected || !el.clientHeight) return
        const shift = anchor.getBoundingClientRect().top - readerTop(el) - target.offset
        if (Math.abs(shift) > 1) el.scrollTop += shift
      }
      restore()
      const transcript = anchor.closest('.transcript')
      if (transcript) {
        readingAnchorObserver = new ResizeObserver(restore)
        readingAnchorObserver.observe(transcript)
      }
    } else if (position) {
      el.scrollTop = position.scrollTop
    } else {
      browsingQuestions.value = slideToBottom.value = false
      el.scrollTop = el.scrollHeight
      if (!historyError.value) replyJumpError.value = '未找到原阅读位置，已显示最新消息'
    }
  }
  restoringPosition = false
  restoringBookmark = undefined
  if (reveal) el?.focus({ preventScroll: true })
  if (waitForHistory) await firstRead
}

function recover() {
  const id = selected.value?.id
  if (!id || disposed || document.hidden || !navigator.onLine) return
  if (checkingHistory.value && !stream && !reading?.signal.aborted) {
    clearTimeout(reconnectionTimer)
    reconnectionTimer = setTimeout(() => recover(), 1000)
    return
  }
  connection.value = navigator.onLine ? 'reconnecting' : 'offline'
  stopStream()
  void readAndConnect(id)
}

function controlBusy(active: boolean, id: string) {
  if (disposed || selected.value?.id !== id) return
  controlling.value = active
  if (active) return
  // Discard responses that could have raced the control POST. Re-read even
  // after a cancellation or timeout, without replaying the operation.
  writeAccess.value = false; sharedTurn.value = undefined
  reason.value = ''
  reading?.abort()
  recover()
}

function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) onVisibilityChange()
}

function onVisibilityChange() {
  if (document.visibilityState !== 'visible') return stopListStream()
  void openNotificationReply()
  scheduleReplyRead()
  if (selected.value) recover()
  startList(true)
}

function onOffline() {
  stopListStream()
  stopStream()
  connection.value = 'offline'
}

async function loadOlder() {
  const id = selected.value?.id
  if (!id || !historyCursor.value || olderLoading.value) return
  readingAnchorObserver?.disconnect()
  const epoch = selectionEpoch
  olderLoading.value = true
  olderError.value = ''
  try {
    // A page can contain only quiet automation runs. Bound each search, including on slow links.
    const visited = new Set<string>()
    while (historyCursor.value && visited.size < 6) {
      const cursor: string = historyCursor.value
      visited.add(cursor)
      const page = await json<HistoryPage>(threadUrl(id) + cursorQuery(cursor))
      if (epoch !== selectionEpoch) return
      const el = timeline.value
      const height = el?.scrollHeight ?? 0
      const offset = el?.scrollTop ?? 0
      const empty = !visibleTurns.value.length
      const added = newOlderTurns(turns.value, page.turns)
      turns.value = [...added, ...turns.value]
      historyCursor.value = page.nextCursor && visited.has(page.nextCursor) ? null : page.nextCursor
      reconcile(id, page.turns)
      if (!added.some(turn => turn.items.length)) continue
      await nextTick()
      if (el && epoch === selectionEpoch) {
        el.scrollTop = empty ? el.scrollHeight : offset + el.scrollHeight - height
      }
      break
    }
  } catch (error) {
    if (epoch === selectionEpoch) olderError.value = error instanceof Error ? error.message : '无法加载更早的消息。'
  } finally {
    if (epoch === selectionEpoch) olderLoading.value = false
  }
}

watch(timeline, (el, _prev, cleanup) => {
  if (!el) return
  const observer = new ResizeObserver(() => {
    if (!slideToBottom.value && !browsingQuestions.value && !restoringPosition) el.scrollTop = el.scrollHeight
    scheduleReplyRead()
  })
  observer.observe(el)
  cleanup(() => observer.disconnect())
})

function dismissUnknown() {
  const id = selected.value?.id
  if (!id || delivery.value[id]?.state !== 'unknown') return
  if (!window.confirm('消息仍可能稍后执行。确认已核对 Desktop，停止等待回执？本操作不会重发或取消消息。')) return
  submitted.delete(delivery.value[id].clientId)
  setDelivery(id)
}

function uploadAttachments(url: string, text: string, clientId: string, files: DraftAttachment[], onProgress: (value: number) => void) {
  const body = new FormData()
  body.append('text', text)
  body.append('clientId', clientId)
  for (const { file } of files) body.append('files', file, file.name)

  return new Promise<SendResult>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.upload.onprogress = event => {
      if (event.lengthComputable && event.total) onProgress(Math.floor(event.loaded * 100 / event.total))
    }
    request.upload.onload = () => onProgress(100)
    request.open('POST', url)
    request.setRequestHeader('X-Mobile-Request', '1')
    for (const [name, value] of Object.entries(sharedHeaders())) request.setRequestHeader(name, value)
    if (scope) request.setRequestHeader('x-mobile-scope', scope)
    request.responseType = 'json'
    request.timeout = 300_000
    request.onerror = request.ontimeout = request.onabort = () => reject(new Error())
    request.onload = () => {
      const result = request.response
      try {
        validateScope(request.status, result, false)
      } catch (error) {
        reject(error)
        return
      }
      if (request.status >= 200 && request.status < 300 && (result?.state === 'accepted' || result?.state === 'unknown')) {
        resolve({ state: result.state, message: typeof result.message === 'string' ? result.message : undefined })
      } else if (typeof result?.message === 'string') {
        const rejected = (request.status < 200 || request.status >= 300) && result.state === 'rejected'
        reject(new RequestError(result.message, request.status, rejected))
      } else {
        reject(new Error())
      }
    }
    request.send(body)
  })
}

const suggestion = computed(() => suggestionFor(latest.value))
const suggestionErrors = reactive(new Map<string, string>())
function agree(turn: string, item: string, text: string) {
  if (latest.value?.id !== turn || suggestion.value?.itemId !== item || !suggestion.value.actions.some(a => a.text === text) || !readiness.value.allowed) return
  void dispatchMessage(text, [], text)
}
function submitChoices(turn: string, itemId: string, choices: QuestionChoice[]) {
  if (latest.value?.id !== turn || !readiness.value.allowed || !selected.value) return
  const item = latest.value.items.at(-1)
  if (item?.id !== itemId) return
  const reply = questionReply(item, choices, repliesByQuestionKey.value)
  if (!reply) return
  if (reply.text.length > 100000) {
    suggestionErrors.set(selected.value.id, '回答过长，请缩短后提交。')
    return
  }
  void dispatchMessage(reply.text, [], reply.draft)
}
async function resumeInterrupted() {
  const id = selected.value?.id
  const turn = sharedTurn.value
  if (!id || !turn || !showResume.value || !readiness.value.allowed || stoppingShared.value || resuming.value) return
  resuming.value = true
  sendErrors.value[id] = ''
  try {
    const result = await json<SendResult>(threadUrl(id) + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mobile-Request': '1', 'X-Shared-Turn': 'resume/' + turn.turnId },
      body: JSON.stringify({ clientId: crypto.randomUUID() }),
      signal: AbortSignal.timeout(65000),
    })
    if (result.state !== 'accepted') sendErrors.value[id] = result.message || '恢复结果待确认，请刷新会话。'
  } catch (error) {
    sendErrors.value[id] = error instanceof RequestError ? error.message : '恢复结果待确认，请刷新会话。'
  } finally {
    if (selected.value?.id === id) await refreshHistory()
    resuming.value = false
  }
}

async function send() {
  if (canSend.value) await dispatchMessage(draft.value, attachments.value)
}
async function dispatchMessage(text: string, files: DraftAttachment[], cardPreview?: string) {
  const id = selected.value?.id
  if (!id || !readiness.value.allowed) return
  const clientId = crypto.randomUUID()
  const url = threadUrl(id) + '/messages'
  const steering = sharedTurn.value?.active
  sendErrors.value[id] = ''
  suggestionErrors.delete(id)
  if (!cardPreview) submitted.set(clientId, { text, textVersion: textDraftVersions.get(id), attachmentIds: new Set(files.map(file => file.id)) })
  const preview = scope ? [cardPreview ?? text.trim(), ...files.map(file => file.file.name)].filter(Boolean).join('\n') : undefined
  setDelivery(id, { clientId, state: 'sending', preview, progress: files.length ? null : undefined })
  if (preview) void scrollToBottom()
  try {
    const result = files.length
      ? await uploadAttachments(url, text, clientId, files, progress => {
        const record = delivery.value[id]
        if (record?.clientId === clientId && record.state === 'sending') record.progress = progress
      })
      : await json<SendResult>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mobile-Request': '1', ...sharedHeaders() },
        body: JSON.stringify({ text, clientId, ...(cardPreview ? { expectedTurnId: latest.value?.id } : {}) }),
      })
    if (disposed || delivery.value[id]?.clientId !== clientId) return
    setDelivery(id, { clientId, state: result.state === 'accepted' ? 'accepted' : 'unknown', message: result.message, preview })
    if (result.state === 'accepted') {
      clearSubmittedDraft(id, clientId)
      // A steer can be interrupted before a separate user item reaches history.
      if (steering) setDelivery(id)
    }
    if (selected.value?.id === id) void refreshHistory()
  } catch (error) {
    if (disposed || delivery.value[id]?.clientId !== clientId) return
    if (error instanceof RequestError && (error.rejected || (error.status >= 400 && error.status < 500 && error.status !== 408))) {
      submitted.delete(clientId)
      setDelivery(id)
      if (cardPreview) suggestionErrors.set(id, error.message)
      else sendErrors.value[id] = error.message
    } else {
      setDelivery(id, { clientId, state: 'unknown', preview })
    }
    if (selected.value?.id === id) void refreshHistory()
  }
}

function updateComposerViewport() {
  const viewport = window.visualViewport
  mobileViewportHeight.value = !desktop.matches && viewport && Math.abs(viewport.scale - 1) < 0.01 &&
    document.documentElement.clientHeight - viewport.height > 60 ? Math.round(viewport.height) : undefined
}

watch(draft, async () => {
  await nextTick()
  if (!textarea.value) return
  textarea.value.style.height = 'auto'
  textarea.value.style.height = Math.min(136, textarea.value.scrollHeight) + 'px'
}, { flush: 'post' })

let autoOpening: string | undefined
let restoringBookmark: Bookmark | undefined
let positionTimer: ReturnType<typeof setTimeout> | undefined
// Keep only the current ID on this navigation entry. Reload rechecks visibility
// and write permissions against the live server before enabling the composer.
watch(() => sharedTurn.value ? selected.value?.id : undefined, sharedThread => {
  if (!scope && !disposed && history.state?.sharedThread !== sharedThread) {
    history.replaceState({ ...history.state, sharedThread }, '')
  }
})

function rememberVisibleThread() {
  if (scope && !disposed && selected.value && !selected.value.sharedPin && !historyLoading.value &&
      !historyError.value && !previewing.value && !restoringPosition && timeline.value?.clientHeight)
    previews.remember(scope, selected.value, currentBookmark())
}

onMounted(() => {
  void checkSharedMode()
  window.addEventListener('pagehide', rememberVisibleThread)
  try {
    const saved = JSON.parse(sessionStorage.getItem(deliveryKey) || '{}') as Record<string, Delivery>
    for (const [id, record] of Object.entries(saved)) {
      if (record.clientId) delivery.value[id] = { ...record, state: record.state === 'accepted' ? 'accepted' : 'unknown' }
    }
  } catch { /* A new session begins with an empty receipt list. */ }
  window.addEventListener('online', onVisibilityChange)
  window.addEventListener('pageshow', onPageShow)
  window.addEventListener('pagehide', stopListStream)
  window.addEventListener('hashchange', onReplyHash)
  window.addEventListener('offline', onOffline)
  document.addEventListener('visibilitychange', onVisibilityChange)
  desktop.addEventListener('change', onLayoutChange)
  systemTheme.addEventListener('change', applyTheme)
  window.visualViewport?.addEventListener('resize', updateComposerViewport)
  updateComposerViewport()
  document.addEventListener('keydown', onDrawerKey)
  listRefreshTimer = setInterval(() => {
    if (!listActive()) return
    if (!listLive) startList(true)
    else if (tail.length) void loadThreads(false, true, true)
  }, scope ? 90_000 : 30_000)
  if (scope && props.firstPage?.scope === scope) {
    const page = props.firstPage
    if (Array.isArray(page.projects)) projects.value = page.projects
    else void loadProjects()
    acceptHead(page)
    connectList(true)
    initialRepliesTimer = setTimeout(pollReplies, 800)
  } else {
    const snapshot = scope ? previews.directory(scope) : undefined
    if (snapshot?.threads?.length) {
      threads.value = snapshot.threads
      projects.value = snapshot.projects
      firstListReady.value = true
      cachedList.value = true
    }
    const last = scope ? previews.last(scope) : undefined
    if (last && !quickTarget && !location.hash && !handoffLoading.value) {
      autoOpening = last.thread.id
      const current = snapshot?.threads.find(row => row.id === last.thread.id)
      void openThread(current ?? last.thread, true, false, last.bookmark)
    }
    startList()
  }
  if (!handoffLoading.value) {
    onReplyHash()
    const last = history.state?.sharedThread
    if (!scope && !quickTarget && !location.hash && typeof last === 'string' && pushThreadId.test(last)) {
      notificationReply.value = last
    }
  }
})

onBeforeUnmount(() => {
  clearTimeout(positionTimer)
  rememberVisibleThread()
  window.removeEventListener('pagehide', rememberVisibleThread)
  disposed = true
  selectionEpoch++
  stopStream()
  reading?.abort()
  readingAnchorObserver?.disconnect()
  clearAttachmentDrafts()
  window.removeEventListener('online', onVisibilityChange)
  window.removeEventListener('pageshow', onPageShow)
  window.removeEventListener('pagehide', stopListStream)
  stopListStream()
  window.removeEventListener('hashchange', onReplyHash)
  window.removeEventListener('offline', onOffline)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('keydown', onDrawerKey)
  desktop.removeEventListener('change', onLayoutChange)
  systemTheme.removeEventListener('change', applyTheme)
  window.visualViewport?.removeEventListener('resize', updateComposerViewport)
  clearTimeout(feedbackTimer)
  clearTimeout(replyToastTimer)
  if (replyReadFrame !== undefined) cancelAnimationFrame(replyReadFrame)
  clearInterval(listRefreshTimer)
  clearTimeout(initialRepliesTimer)
})
</script>

<template>
  <SharedPanel v-if="!scope" ref="sharedPanel" :request="json" :explain="effortName"
    @created="sharedCreated" @changed="id => controlBusy(false,id)" />
  <div class="workspace" :class="{ 'show-conversation': mobileView || (openingTarget && !listError), 'sidebar-hidden': !sidebarOpen, 'drawer-open': drawerOpen }"
    :style="mobileViewportHeight ? { '--mobile-viewport-height': `${mobileViewportHeight}px` } : undefined">
    <div class="reply-announcement" role="status" aria-atomic="true" :inert="drawerOpen">
      <button v-if="replyToast && !drawerOpen" class="reply-toast" type="button" @click="openReply(replyToast.thread.id)">
        <span class="unread-dot" aria-hidden="true"></span>
        <span>新回复</span>
        <strong :title="titleOf(replyToast.thread)">{{ titleOf(replyToast.thread) }}</strong>
        <ChevronRight :size="16" aria-hidden="true" />
      </button>
    </div>
    <div v-if="drawerOpen" class="drawer-backdrop" aria-hidden="true" @click="closeDrawer()"></div>
    <aside id="thread-navigation" ref="sidebar" class="sidebar" aria-label="会话导航"
      :role="drawerOpen ? 'dialog' : undefined" :aria-modal="drawerOpen || undefined">
      <header class="sidebar-header workspace-nav-title">
        <button v-show="!drawerOpen" ref="mobileMenu" class="icon-button mobile-menu" :class="{ 'has-unread': unreadThreads.length }"
          type="button" :aria-label="unreadThreads.length ? '打开会话侧栏，有未读回复' : '打开会话侧栏'"
          aria-controls="thread-navigation" :aria-expanded="drawerOpen" @click="openDrawer">
          <Menu :size="21" /><span v-if="unreadThreads.length" class="unread-dot" aria-hidden="true"></span>
        </button>
        <h2>{{ tasksOpen ? '任务中心' : '会话' }}</h2>
        <button v-show="!tasksOpen" class="icon-button refresh-list" type="button" aria-label="刷新会话" title="刷新会话" :disabled="listBusy" @click="loadThreads(); if (!scope) loadProjects()">
          <RefreshCw :size="17" :class="{ spinning: listLoading && firstListReady && !loadingMore && !cachedList }" />
        </button>
        <button v-if="drawerOpen" ref="drawerClose" class="icon-button drawer-close" type="button" aria-label="关闭侧栏" @click="closeDrawer()">
          <X :size="21" />
        </button>
        <button class="icon-button desktop-control" type="button" aria-label="收起侧栏" @click="sidebarOpen = false">
          <PanelLeftClose :size="19" />
        </button>
      </header>

      <p v-if="handoffLoading || cachedList" class="inline-feedback" role="status">{{ handoffLoading ? '正在恢复电脑会话' : listBusy ? '正在更新最近会话' : '上次同步的会话' }}</p>
      <PlatformMenu :disabled="!!attachmentDrafts.size || controlling" />
      <button v-if="sharedAvailable" class="shared-new" type="button" @click="sharedPanel?.open()"><SquarePen :size="17"/>新建共享会话</button>
      <OwnerSwitch v-else action="new" />
      <OwnerSwitch :thread="selected?.id" />
      <div class="sidebar-mode" role="group" aria-label="侧栏页面">
        <button class="text-button" type="button" :aria-pressed="!tasksOpen" @click="tasksOpen = false">
          <List :size="16" aria-hidden="true" /> 会话
        </button>
        <button class="text-button" type="button" data-testid="task-center-toggle" :aria-pressed="tasksOpen" @click="tasksOpen = true">
          <ListChecks :size="16" aria-hidden="true" /> 任务中心
        </button>
      </div>
      <TaskCenter v-show="tasksOpen" :poll-interval="scope ? 90_000 : 20_000" :active="taskCenterVisible" :selected-id="selected?.id" :unread-ids="unreadThreadIds"
        :replies="replies" :load="signal => json('/api/tasks', { signal })" @open="openVisitedThread"
        @open-reply="reply => openReply(reply.thread.id, reply)" />

      <p v-if="pinFeedback" class="inline-feedback pin-feedback" role="status">{{ pinFeedback }}</p>
      <nav v-show="!tasksOpen" ref="threadList" class="thread-list" aria-label="会话列表" :aria-busy="listBusy">
        <ThreadLoading v-if="!firstListReady && !listError" />
        <template v-else>
        <p v-if="listError" class="inline-feedback" role="status">{{ listError }}</p>
        <template v-if="scope && listError">
          <button class="text-button" :aria-expanded="diagnostics" @click="diagnostics = !diagnostics">
            {{ diagnostics ? '收起诊断' : '连接诊断' }}
          </button>
          <ConnectionStatus v-if="diagnostics" embedded />
        </template>
        <p v-if="pinNotice" class="inline-feedback" role="status">{{ pinNotice }}</p>
        <section v-if="unreadThreads.length" class="navigation-section" aria-label="未读回复">
          <h2 class="navigation-heading">未读回复</h2>
          <ThreadRow v-for="thread in unreadThreads" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
            unread :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id" @open="openReply(thread.id)" @pin="togglePin" />
        </section>
        <section v-if="pinnedThreads.length" class="navigation-section" aria-label="已置顶">
          <h2 class="navigation-heading"><Pin :size="13" /> 已置顶</h2>
          <ThreadRow v-for="thread in pinnedThreads" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
            :unread="unreadThreadIds.has(thread.id)" :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id"
            @open="openVisitedThread" @pin="togglePin" />
        </section>

        <section v-if="visibleProjects.length || projectsError" class="navigation-section" aria-label="项目">
          <h2 class="navigation-heading">项目</h2>
          <p v-if="projectsError" class="inline-feedback" role="status">{{ projectsError }}</p>
          <div v-for="group in visibleProjects" :key="group.key" class="project">
            <button class="project-button" :class="{ unread: unreadProjectKeys.has(group.key) }" type="button"
              :title="group.name" :aria-expanded="openProjects.has(group.key)"
              @click="toggleProject(group.key)">
              <FolderOpen v-if="openProjects.has(group.key)" :size="17" />
              <Folder v-else :size="17" />
              <span class="project-copy">
                <strong>{{ group.name }}</strong>
                <small v-if="(projectNameCounts.get(group.name) ?? 0) > 1">{{ group.key.slice(0,6) }}</small>
              </span>
              <span v-if="unreadProjectKeys.has(group.key)" class="unread-dot" role="img" aria-label="有未读回复"></span>
              <ChevronDown v-if="openProjects.has(group.key)" :size="15" />
              <ChevronRight v-else :size="15" />
            </button>
            <div v-if="openProjects.has(group.key)" class="project-threads">
              <p v-if="projectPages[group.key]?.sharedRoot" class="inline-feedback">含同名项目共用目录下尚未分配的会话。</p>
              <ThreadRow v-for="thread in group.preview.visible" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
                :unread="unreadThreadIds.has(thread.id)" :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id"
                @open="openVisitedThread" @pin="togglePin" />
              <p v-if="projectPages[group.key]?.error" class="inline-feedback" role="status">{{ projectPages[group.key].error }}
                <button class="text-button" type="button" @click="loadProject(group.key)">重新读取</button>
              </p>
              <p v-else-if="projectPages[group.key]?.loading" class="inline-feedback" role="status">正在加载项目会话…</p>
              <p v-else-if="!projectPages[group.key]?.threads.length" class="inline-feedback">还没有可打开的会话。</p>
              <button v-if="group.preview.hidden" class="text-button" type="button"
                :aria-expanded="group.preview.open" @click="projectPreview.toggle(group.key)">
                {{ group.preview.open ? '收起会话' : '展开更多（' + group.preview.hidden + '）' }}
              </button>
              <button v-if="projectPages[group.key]?.nextCursor && (!group.preview.hidden || group.preview.open)" class="text-button" type="button"
                :disabled="projectPages[group.key].loading" @click="loadProject(group.key, true)">加载更多项目会话 <ChevronDown :size="14" /></button>
            </div>
          </div>
          <button v-if="projects.length > projectPreviewCount" class="text-button project-more" type="button"
            :aria-expanded="showAllProjects" @click="showAllProjects = !showAllProjects">
            <ChevronUp v-if="showAllProjects" :size="15" /><ChevronDown v-else :size="15" />
            {{ showAllProjects ? '收起项目' : '显示全部项目（' + projects.length + '）' }}
          </button>
        </section>

        <section v-if="recentThreads.length || !pinnedThreads.length" class="navigation-section" aria-label="最近会话">
          <h2 class="navigation-heading">最近会话</h2>
          <p v-if="!recentThreads.length && !listError" class="inline-feedback">
            还没有可打开的会话。
          </p>
          <ThreadRow v-for="thread in recentThreads" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
            :unread="unreadThreadIds.has(thread.id)" :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id"
            @open="openVisitedThread" @pin="togglePin" />
        </section>
        <button v-if="threadCursor" class="text-button list-more" :disabled="listBusy" type="button" @click="loadThreads(true)">
          {{ loadingMore ? '正在读取更多会话' : '加载更多会话' }}
          <LoaderCircle v-if="loadingMore" class="spinning" :size="15" /><ChevronDown v-else :size="15" />
        </button>
        </template>
      </nav>

      <footer class="sidebar-footer">
        <UpdateNotice v-if="showUpdate && (!selected || drawerOpen || !mobileView && narrowLayout) && !settingsOpen"
          :warning="updateWarning" :busy="updating" @update="update" @dismiss="dismiss" />
        <div v-if="settingsOpen" class="sidebar-options">
          <div v-if="scope && currentBuild" class="version-row">
            <div>界面版本<small>{{ currentBuild }}</small></div>
            <button class="text-button" type="button" :disabled="checking || updating" @click="available ? update() : checkBuild()">
              <RefreshCw :size="15" :class="{ spinning: checking }" />
              {{ updating ? '正在更新' : checking ? '正在检查' : available ? '立即更新' : '检查更新' }}
            </button>
          </div>
          <p v-if="scope && (updateWarning || versionResult)" class="version-result" role="status">{{ updateWarning || versionResult }}</p>
          <label class="theme-choice">
            外观
            <select v-model="theme">
              <option value="system">跟随系统</option>
              <option value="dark">深色</option>
              <option value="light">浅色</option>
            </select>
          </label>
          <PushSettings :controller="pushSettings" />
          <button class="text-button" type="button" @click="clearDrafts"><Trash2 :size="16" /> {{ scope ? '清除当前账号的全部草稿' : '清除此设备的全部草稿' }}</button>
          <button v-if="scope" class="text-button" type="button" :disabled="cacheCleared" @click="clearPreviews"><Trash2 :size="16" /> {{ cacheCleared ? '会话缓存已清除，本页暂停缓存' : '清除会话缓存' }}</button>
        </div>
        <div class="sidebar-footer-actions">
          <QuickSwitch v-if="!narrowLayout && !selected" :items="quickThreads" current="" :ready="firstListReady"
            :disabled="controlling || preparing || handoffLoading" @select="quickOpen" />
          <button class="text-button sidebar-menu" type="button" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen">
            <Settings :size="17" /> 本地设置 <ChevronUp v-if="settingsOpen" :size="15" /><ChevronDown v-else :size="15" />
          </button>
        </div>
      </footer>
    </aside>

    <main class="conversation" :class="{ 'is-immersive': immersive }" :aria-label="selected ? titleOf(selected) : '会话'" :inert="drawerOpen"
      @pointerdown.capture="conversationChrome.onPointerDown" @focusin="conversationChrome.onFocus"
      @focusout="conversationChrome.onBlur" @compositionstart="conversationChrome.onCompositionStart"
      @compositionend="conversationChrome.onCompositionEnd">
      <template v-if="selected">
        <header ref="conversationHeader" class="conversation-header">
          <button class="icon-button mobile-menu" :class="{ 'has-unread': unreadThreads.length }" type="button"
            :aria-label="unreadThreads.length ? '打开会话侧栏，有未读回复' : '打开会话侧栏'" aria-controls="thread-navigation"
            :aria-expanded="drawerOpen" @click="openDrawer">
            <Menu :size="19" /><span v-if="unreadThreads.length" class="unread-dot" aria-hidden="true"></span>
          </button>
          <button v-if="!sidebarOpen" class="icon-button desktop-control" type="button" aria-label="展开侧栏" @click="sidebarOpen = true"><PanelLeftOpen :size="20" /></button>
          <WorkspaceHeading class="conversation-heading" :title="titleOf(selected)" :context="selected.project || '未分配项目'" />
          <RenameThread v-if="!selected.sharedPin" :key="selected.id" :thread="selected" :save="renameThread" />
          <PinButton :thread="selected" :busy="pinBusy" :waiting="pinBusy && pinActionId === selected.id" @toggle="togglePin" />
          <button class="status-button" type="button" :aria-label="statusLabel + '，重新检查连接'" @click="recover">
            <span class="status-dot" :class="connection"></span><span>{{ statusLabel }}</span>
          </button>
        </header>
        <div ref="timeline" class="timeline" tabindex="-1" @scroll="onTimelineScroll" @keydown="onTimelineKey"
          @pointerdown.self="noteReadingInput"
          @touchstart.passive="conversationChrome.onTouchStart" @touchmove.passive="noteReadingInput(); conversationChrome.onTouchMove($event)"
          @touchend.passive="conversationChrome.onTouchEnd" @touchcancel.passive="conversationChrome.onTouchCancel"
          @wheel.passive="noteReadingInput(); conversationChrome.onWheel($event)" @click="conversationChrome.onTimelineClick">
          <div class="transcript">
            <div v-if="historyCursor" class="load-older">
              <button class="text-button" type="button" :disabled="olderLoading" @click="loadOlder">
                <LoaderCircle v-if="olderLoading" class="spinning" :size="15" /><ChevronUp v-else :size="16" />
                {{ olderLoading ? '正在加载…' : '加载更早的消息' }}
              </button>
              <p v-if="olderError" class="inline-feedback" role="status">{{ olderError }}</p>
            </div>
            <p v-if="historyError" class="inline-feedback" role="status">{{ historyError }} <button class="text-button" type="button" @click="recover">重新检查</button></p>
            <div v-if="!visibleTurns.length && !olderLoading && !historyError && activeStatus !== '进行中'" class="empty-transcript">
              <LoaderCircle v-if="historyLoading" class="spinning" :size="23" />
              <List v-else :size="23" />
              <p>{{ historyLoading ? '正在读取会话…' : '这段会话还没有可见消息。' }}</p>
            </div>
            <div v-if="previewing" class="transcript-date"><span>上次同步的内容</span></div>
            <div v-else-if="visibleTurns.length && selected.updatedAt > 0" class="transcript-date">
              <span>更新于 {{ fullDate.format(new Date(selected.updatedAt * 1000)) }}</span>
            </div>
            <section v-for="turn in visibleTurns" :key="turn.id" class="turn" :data-turn-id="turn.id"
              :data-completed-turn="turn.status.toLowerCase() === 'completed' ? '' : undefined">
              <ChangePreview v-if="editsAt(turn,null)" :edits="editsAt(turn,null)!" />
              <template v-for="item in turn.items" :key="item.id">
                <article v-if="item.kind === 'user'" class="user-message" :data-reading-item="JSON.stringify([turn.id, item.id])">
                  <span class="sr-only">你</span>
                  <dl v-if="item.replies?.length" class="user-bubble question-replies">
                    <template v-for="(reply, index) in item.replies" :key="index">
                      <dt>{{ reply.question }}</dt>
                      <dd>{{ reply.answer }}</dd>
                    </template>
                  </dl>
                  <MessageBody v-else-if="item.text" class="user-bubble" :text="item.text" compact />
                  <ChatImages :scope="scope" v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                  <ul v-if="item.files?.length" class="sent-files" aria-label="已发文件">
                    <li v-for="(name, index) in item.files" :key="index" class="sent-file"><FileText :size="15" aria-hidden="true" />{{ name }}</li>
                  </ul>
                </article>
                <article v-else-if="item.kind === 'answer' && item.automation === true" class="automation-message"
                  :data-reading-item="JSON.stringify([turn.id, item.id])" :data-answer-id="item.id">
                  <p class="message-byline"><Bell :size="15" aria-hidden="true" /> 自动化提醒</p>
                  <MessageBody v-if="item.text" :text="item.text" />
                  <ChatImages :scope="scope" v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                </article>
                <article v-else-if="item.questions?.length" class="answer-message" :data-reading-item="JSON.stringify([turn.id, item.id])"
                  :data-answer-id="item.kind === 'answer' ? item.id : undefined">
                  <div class="answer-body">
                    <span class="sr-only">Codex</span>
                    <p v-if="item.text.trim()" class="question-preface">{{ item.text }}</p>
                    <template v-if="turn.id === latest?.id && latest.items.at(-1)?.id === item.id && item.questions.some(q => !repliesByQuestionKey.get(q.key)?.has(q.title))">
                      <PhoneQuestions :questions="item.questions" :replies="repliesByQuestionKey" current
                        :disabled="!readiness.allowed" @submit="submitChoices(turn.id, item.id, $event)" />
                      <p v-if="suggestionErrors.get(selected.id)" role="alert">{{ suggestionErrors.get(selected.id) }}</p>
                    </template>
                    <QuestionCard v-else :questions="item.questions" :replies="repliesByQuestionKey"
                      :desktop="!!scope" @desktop="controlPanel?.show()" />
                  </div>
                </article>
                <article v-else-if="item.kind === 'answer'" class="answer-message"
                  :data-reading-item="JSON.stringify([turn.id, item.id])" :data-answer-id="item.id">
                  <div class="answer-body">
                    <span class="sr-only">Codex 最终回复</span>
                    <MessageBody v-if="item.text" :text="item.text"
                      :actions="latest?.id === turn.id && suggestion?.itemId === item.id && readiness.allowed ? suggestion.actions : undefined"
                      @agree="agree(turn.id, item.id, $event)" />
                  <ChatImages :scope="scope" v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                    <CopyAnswer v-if="item.text" :text="item.text" />
                    <template v-if="latest?.id === turn.id && suggestion?.itemId === item.id && readiness.allowed">
                      <p v-if="suggestionErrors.get(selected.id)" role="alert">{{ suggestionErrors.get(selected.id) }}</p>
                    </template>
                  </div>
                </article>
                <article v-else-if="item.kind === 'progress'" class="progress-message" :data-reading-item="JSON.stringify([turn.id, item.id])">
                  <p class="message-byline"><span class="progress-dot"></span> 进度</p>
                  <MessageBody v-if="item.text" :text="item.text" />
                  <ChatImages :scope="scope" v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                </article>
                <ChangePreview v-if="editsAt(turn,item.id)" :edits="editsAt(turn,item.id)!" />
              </template>
            </section>
            <article v-if="pending?.preview" class="user-message pending-message" aria-label="你的消息" :key="pending.clientId">
              <div class="user-bubble">{{ pending.preview }}</div>
            </article>
            <p v-else-if="!previewing && !waitingStatus && activeStatus && (activeStatus !== '已完成' || visibleTurns.at(-1)?.id === latest?.id)"
              class="turn-status" :class="{ running: activeStatus === '进行中' }" role="status">
              <LoaderCircle v-if="activeStatus === '进行中'" class="spinning" aria-hidden="true" :size="14" />
              <CircleHelp v-else-if="activeStatus === '状态待确认'" aria-hidden="true" :size="14" />
              <Check v-if="activeStatus === '已完成'" :size="14" aria-hidden="true" />
              {{ activeStatus === '进行中' ? '正在处理…' : activeStatus }}
            </p>
          </div>
          <JumpToLatest :key="selected.id" :message="turns.at(-1)?.items.at(-1)?.id" @follow="scrollToBottom" />
        </div>

        <footer ref="composerRegion" class="composer-region">
          <div class="composer-wrap">
            <UpdateNotice v-if="showUpdate && !drawerOpen && (narrowLayout || !settingsOpen)"
              :warning="updateWarning" :busy="updating" @update="update" @dismiss="dismiss" />
            <p v-if="replyJumpError" class="composer-notice" role="status">{{ replyJumpError }}</p>
            <p v-if="settingsChange && settingsChange.state !== 'confirmed'" class="composer-notice" role="status">
              <span v-if="waitingForModel">{{ settingsChange.state === 'waiting' ? '等待桌面释放' : '正在切换' }} · {{ settingsChange.model }} · {{ effortName(settingsChange.effort) }}思考</span>
              <span v-else>{{ settingsChange.state === 'unknown' ? '模型变更结果待核对' : settingsChange.state === 'expired' ? '模型预约已过期' : '会话状态变化，预约已停止' }}</span>
              <button type="button" class="text-button" @click="controlPanel?.show()">{{ waitingForModel ? '管理预约' : '查看' }}</button>
            </p>
            <p v-if="pinFeedback && pinActionId === selected.id" class="composer-notice pin-feedback" role="status">{{ pinFeedback }}</p>
            <SharedRequests v-if="approvals && connection==='live'" :key="selected.id+approvals.turnId"
              :waiting-status="waitingStatus"
              :notice="notice?.id === selected.id ? notice : undefined"
              :thread="selected.id" :turn="approvals.turnId" :keys="approvals.keys" :request="json" @refresh="refreshHistory()" />
            <WaitingNotice v-else-if="connection==='live'" :status="waitingStatus" @refresh="refreshHistory()" />
            <div v-if="sharedTurn" class="composer-notice" role="status">
              <Monitor :size="14" /> {{ sharedTurn.queueNotice || (sharedTurn.active && writeAccess ? '与桌面共享 · 可追加指令' : '与桌面共享') }}
              <button v-if="sharedTurn.active" type="button" class="text-button"
                :disabled="stoppingShared || connection !== 'live'" @click="interruptShared">
                {{ stoppingShared ? '正在停止…' : '停止当前轮次' }}
              </button>
            </div>
            <p v-if="selected?.sharedPin && writeAccess" class="composer-notice" role="status">其他账号的置顶会话 · 由当前 Desktop 处理</p>
            <div v-if="showSendReason" id="send-reason" class="composer-notice send-reason" role="status">
              <WifiOff v-if="connection === 'offline'" :size="15" />
              <LoaderCircle v-else-if="checkingHistory || connection === 'connecting'" class="spinning" :size="15" />
              <LockKeyhole v-else :size="15" />
              <span>{{ handoffReadOnly || readiness.text }}</span>
              <OwnerSwitch v-if="handoffReadOnly" :thread="selected.id" action="continue" />
              <button v-else-if="readiness.retry" class="text-button" type="button" :disabled="checkingHistory" @click="recover">{{ checkingHistory ? '核对中' : '重新核对' }}</button>
            </div>
            <div v-if="pending && (uploading || pending.state === 'unknown')" class="delivery-notice" :class="{ uncertain: pending.state === 'unknown' }" role="status">
              <LoaderCircle v-if="uploading" class="spinning" :size="16" /><CircleHelp v-else :size="16" />
              <span v-if="uploading" class="upload-progress">
                <span>正在上传附件…</span>
                <progress max="100" :value.attr="pending.progress ?? undefined" aria-label="附件上传进度"></progress>
              </span>
              <span v-else>发送结果待确认，正在核对会话。{{ pending.message }}</span>
              <button v-if="pending.state === 'unknown'" class="text-button" type="button" @click="recover">重新核对</button>
              <button v-if="pending.state === 'unknown' && writeAccess && connection === 'live'" class="text-button" type="button" @click="dismissUnknown">停止等待</button>
            </div>
            <div v-if="sendError" class="composer-notice send-error">
              <span role="alert">{{ sendError }}</span>
              <button class="text-button" type="button" :disabled="!canSend" @click="send">重试发送</button>
            </div>
            <p v-if="attachmentError" class="composer-notice send-error" role="alert">{{ attachmentError }}</p>
            <p v-if="preparing" class="composer-notice" role="status">正在准备附件…</p>
            <p v-else-if="attachments.some(attachment => attachment.renamed)" class="composer-notice" role="status">部分文件名已调整为列表中的名称。</p>
            <div class="workspace-composer">
            <form class="composer" @submit.prevent="send">
              <ul v-if="attachments.length" class="composer-attachments" aria-label="待发送附件">
                <li v-for="attachment in attachments" :key="attachment.id" class="composer-attachment" :class="{ 'is-image': attachment.image }">
                  <button v-if="attachment.image" class="attachment-thumbnail" type="button" :title="attachment.file.name"
                    :aria-label="'预览 ' + attachment.file.name" @click="showAttachment(attachment)">
                    <AttachmentImage :file="attachment.file" :max-side="144" />
                  </button>
                  <AttachmentFile v-else :file="attachment.file" :size="18" @preview="showAttachment(attachment)" />
                  <button type="button" class="attachment-remove" :aria-label="'移除 ' + attachment.file.name"
                    @click="removeAttachment(attachment.id)"><X :size="15" aria-hidden="true" /></button>
                </li>
              </ul>
              <div class="composer-row">
                <AttachmentPicker :key="selected.id" v-model:open="attachmentMenuOpen" :thread-id="selected.id"
                  :disabled="preparing || attachments.length >= attachmentLimit" @files="addAttachments" />
                <textarea ref="textarea" rows="1" :value="draft" aria-label="消息草稿"
                  :placeholder="!writeAccess ? '在此保留草稿…' : sharedTurn?.active ? '追加指令…' : '给 Codex 发消息…'"
                  @input="editDraft(($event.target as HTMLTextAreaElement).value)" v-on="sendKeys" @paste="onComposerPaste"></textarea>
                <ResumeButton v-if="showResume" class="send-button" :busy="resuming"
                  :disabled="resuming || stoppingShared || !readiness.allowed" @click="resumeInterrupted" />
                <button v-else class="send-button" type="submit" :disabled="!canSend" :aria-label="sharedTurn?.active ? '追加指令' : '发送消息'"
                  :aria-describedby="showSendReason ? 'send-reason' : undefined">
                  <LoaderCircle v-if="pending?.state === 'sending' || pending?.state === 'accepted'" class="spinning" :size="19" />
                  <ArrowUp v-else :size="21" />
                </button>
              </div>
            </form>
            <dialog ref="attachmentDialog" class="attachment-preview" :aria-label="attachmentPreview?.image ? '附件图片预览' : '附件差异预览'" @close="attachmentPreview = undefined"
              @click.self="closeAttachmentPreview">
              <div v-if="attachmentPreview" class="attachment-preview-card">
                <div class="attachment-preview-bar">
                  <span>{{ attachmentPreview.file.name }}</span>
                  <button class="icon-button" type="button" :aria-label="attachmentPreview.image ? '关闭附件图片预览' : '关闭附件差异预览'" autofocus @click="closeAttachmentPreview"><X :size="22" /></button>
                </div>
                <AttachmentPreview v-if="attachmentPreview.image" :file="attachmentPreview.file" />
                <AttachmentDiff v-else :file="attachmentPreview.file" />
              </div>
            </dialog>
            <div class="composer-caption">
              <QuickSwitch :items="quickThreads" :current="selected.id"
                :ready="confirmedThread === selected.id && !selected.sharedPin"
                :disabled="controlling || preparing || handoffLoading" @select="quickOpen" />
              <DesktopControls v-if="scope" :key="selected.id" ref="controlPanel" :thread-id="selected.id"
                :change="settingsChange" @reservation="settingsChange = $event"
                :turn-id="latest?.id" :settings="threadSettings" :label="modelLabel" :explain="effortName"
                :writable="writeAccess && !pending && !selected.sharedPin && !historyLoading && !pinBusy && connection === 'live'"
                :request="json" @busy="controlBusy" @changed="threadSettings = $event" />
              <button v-else-if="sharedTurn" type="button" class="model-summary shared-settings"
                :disabled="sharedTurn.active || !!pending || controlling || connection!=='live'"
                :aria-label="'共享会话设置' + (sharedTurn.access ? '，'+accessLabel[sharedTurn.access] : '')" @click="sharedPanel?.open(selected.id,sharedTurn.turnId)">
                <Settings :size="15"/><span>{{modelLabel}}</span>
              </button>
              <span v-else class="model-summary">
                <Box :size="15" aria-hidden="true" />
                <span>{{ modelLabel }}</span>
              </span>
              <ContextUsage :key="selected.id" :used="contextUsage?.used" :size="contextUsage?.size" />
              <span v-if="pending?.state === 'accepted' && slowSend" class="composer-state" role="status">
                等待同步 <button class="text-button" type="button" @click="recover">重新核对</button>
              </span>
              <span v-else class="composer-state">
                <Monitor v-if="writeAccess" :size="14" aria-hidden="true" /><LockKeyhole v-else :size="13" aria-hidden="true" />
                {{ draft || attachments.length ? '本地草稿' : writeAccess ? '桌面端处理' : '只读会话' }}
              </span>
            </div>
            </div>
          </div>
        </footer>
      </template>
      <div v-else-if="openingTarget && !listError" class="empty-conversation" role="status">正在打开会话…</div>
      <div v-else class="empty-conversation">
        <button v-if="!sidebarOpen" class="icon-button desktop-control empty-toggle" type="button" aria-label="展开侧栏" @click="sidebarOpen = true"><PanelLeftOpen :size="20" /></button>
        <Monitor :size="28" aria-hidden="true" />
        <h2>{{ handoffLoading ? '正在恢复电脑会话' : '打开一段会话' }}</h2>
        <p v-if="handoffLoading" role="status">正在核对并打开刚才的会话…</p>
        <p v-else>在最近会话里选择一项，继续桌面端的工作。</p>
      </div>
      <FloatingLinkPreview v-if="selected" :key="selected.id" :source="timeline" :hidden="drawerOpen" />
    </main>
  </div>
</template>

<style scoped>
.sidebar-footer-actions { display: flex; align-items: center; gap: 4px; }
.shared-new{display:flex;gap:10px;align-items:center;padding:0 12px;min-height:43px;color:var(--ink);background:transparent;border:0;border-radius:9px;margin:0 12px 4px;font-size:14px;font-weight:550}
.shared-settings{border:0;background:transparent;color:var(--muted);padding:4px;min-width:0;border-radius:8px}
.shared-new:hover,.shared-settings:hover{background:var(--control-hover)}
</style>
