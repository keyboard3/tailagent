<script setup lang="ts">
import JumpToLatest from './JumpToLatest.vue'
import RemoteWorkspace from './RemoteWorkspace.vue'
import WaitingNotice from './WaitingNotice.vue'
import ConversationLinkDialog from './ConversationLinkDialog.vue'
import WorktreeChanges from './WorktreeChanges.vue'
import { editsAt, showPinAction } from './thread'
import { beforeWebUpdate, type WorkspaceResume } from './updates'
import PlatformMenu from './PlatformMenu.vue'
import WorkspaceHeading from './WorkspaceHeading.vue'
import CombinedThreads from './CombinedThreads.vue'
import ProjectRemove from './ProjectRemove.vue'
import { deviceLabels, groupProjects, type SidebarProject } from './sidebarProjects'
import { useProjectPreview } from './projectPreview'
import { dismissKeyboard, composerKeys, useSlowSend } from './composer'
import DeviceList from "./DeviceList.vue"
import { deviceKey } from "./devices"
import { computed, provide, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  Check, ChevronRight, Folder, Plus, ArrowUp, SquarePen, Pin, FileText, LoaderCircle, Menu, PanelLeft,
  Ellipsis, Forward, MessageSquare, Monitor, RefreshCw, Settings2, Square, X,
} from 'lucide-vue-next'
import { suggestionFor } from './suggestion'
import PhoneQuestions from './PhoneQuestions.vue'
import EditLastMessage from './EditLastMessage.vue'
import ResumeButton from './ResumeButton.vue'
import SharedSteps from './SharedSteps.vue'
import ToolActivity from './ToolActivity.vue'
import PhoneActivity from './PhoneActivity.vue'
import PhoneNew from './PhoneNew.vue'
import OwnerAttachments from './OwnerAttachments.vue'
import { useOwnerAttachments } from './useOwnerAttachments'
import PhoneAccount from './PhoneAccount.vue'
import HermesSessionSearch, { matchingSessions } from './HermesSessionSearch.vue'
import ContextUsage from './ContextUsage.vue'
import PhonePicker from './PhonePicker.vue'
import QuickSwitch from './QuickSwitch.vue'
import ChangePreview from './ChangePreview.vue'
import TaskReview, { type Review } from './TaskReview.vue'
import { matchesRequest, takeNotice, type Notice } from './notificationLink'
import { activate, incomingRequest, takeVisitTarget, visit, type RequestTarget } from './recent'
import { activityKey, sameHead, type ThreadPage } from './activity'
import { extendSharedPages, invalidateSharedList, recentSharedHead, resolveUnread } from './sharedList'
import PinButton from './PinButton.vue'
import CurrentThread from './CurrentThread.vue'
import PinnedThreadRow from './PinnedThreadRow.vue'
import RenameThread from './RenameThread.vue'
import CopyConversation from './CopyConversation.vue'
import { useImmersiveConversation } from './immersive'
import { mergeLive, usePhoneLive } from './phoneLive'
import ChatImages from './ChatImages.vue'
import PictureGallery from './PictureGallery.vue'
import SentPicture from './SentPicture.vue'
import SentDiff from './SentDiff.vue'
import MessageBody from './MessageBody.vue'
import FilePreview from './FilePreview.vue'
import { useFilePreview } from './useFilePreview'
import FloatingLinkPreview from './FloatingLinkPreview.vue'
import AnswerActions from './AnswerActions.vue'
import HermesHandoff from './HermesHandoff.vue'
import HandoffRecords from './HandoffRecords.vue'
import { hermesHandoffKey, useHandoffHistory, type HandoffRecord, type HandoffSource } from './hermesHandoff'
import CopyAnswer from './CopyAnswer.vue'
import { projectLabel, questionReplies, questionReply, type QuestionChoice, titleOf, type Thread, type ThreadSettings, type Turn, type UnreadReply } from './thread'
import { observeReply } from './observeReply'
import './phone-workspace.css'

type Model = { id: string; displayName: string; efforts: string[] }
type Question = {
  id: string
  question: string
  other?: boolean
  options?: { label: string; description?: string }[]
}
type PhoneRequest = {
  id: string
  attentionAccess?: 'view' | 'origin'
  kind: 'approval' | 'question'
  desktopOnly?: boolean
  canAccept?: boolean
  canAcceptForSession?: boolean
  cancelOnly?: boolean
  elicitation?: boolean
  collaboration?: boolean
  title: string
  detail: string
  questions?: Question[]
}
type MacVerificationReport = {
  environment: string
  steps: string
  evidence: string
  unverified: string
  outcome: 'reproduced' | 'not-reproduced' | 'inconclusive'
}
const macVerificationOutcomes: Record<MacVerificationReport['outcome'], string> = {
  reproduced: '报告称已复现',
  'not-reproduced': '报告称未复现',
  inconclusive: '报告称无法判定',
}
const macVerificationHeading = '请邀请 Mac 进行 Safari 只读验证。'
const macVerificationTemplate = [
  macVerificationHeading,
  '验证事项：[填写需要检查的 Safari 行为和预期结果]',
  '请使用 tailagent_discover_macs 查找可用 Mac，再用 tailagent_verify_macos 请求验证。不要发送任何秘密或凭证。',
  '请报告 Safari 和 macOS 版本、复现步骤、观察到的证据，以及未能验证的事项。',
].join('\n')

type Detail = {
  sharedPin?: boolean
  sharedPinWritable?: boolean
  sharedPinSession?: boolean
  contextUsage?: { used: number; size: number }
  worktree?: { name: string; branch: string }
  reviewSupported?: boolean
  review?: Review
  pendingControl?: boolean
  desktopIneligible?: boolean
  fullAccess?: boolean
  macVerificationSupported?: boolean
  collaboration?: { device: string; project: string; state: string; revision: string; taskId: string; child?: string; report?: MacVerificationReport }
  desktop?: { phase: 'opening' | 'desktop' | 'waiting' | 'unknown'; canSend: boolean; message: string }
  turns: Turn[]
  settings: ThreadSettings & {version?:string;access?:string;approval?:string;canChangeAccess?:boolean}
  nextCursor?:string
  activityRevision?: number
  activeId: string | null
  queueNotice?: string
  unreadReply?: UnreadReply
  requests: PhoneRequest[]
  waitingStatus?: string
  blocked?: string
  uncertain?: boolean
}
type Pending = { clientId: string; draft: string; card?: boolean; reviewOf?: string; cleared?: boolean; accepted?: boolean; acceptedAt?: number; steerTurnId?: string; queued?: boolean; attachmentNames?: string[] }
type Action = 'edit' | 'settings' | 'send' | 'steer' | 'interrupt' | 'answer' | 'desktop' | 'reclaim' | 'review' | 'resume'

const props = defineProps<{
  base?: string
  canChooseAccess?: boolean
  threadDesktop?: boolean
  generation: string
  activityRevision?: number
  host: string
  hostAlias?: string
  scope: string
  api: (path: string, body?: Record<string, unknown>) => Promise<any>
  startProject?: string
  initialId?: string
  initialNew?: boolean
  resume?: WorkspaceResume
  busy: boolean
}>()
const emit = defineEmits<{ release: [id?: string]; selected: [id: string]; refresh: [] }>()

// Display aliases can change mid-session. Keep drafts and pending receipts under the original host.
function storageKey(name: string, id = '') {
  return ['tailagent', 'phone', props.host, props.scope, name, id].map(encodeURIComponent).join(':')
}
function restore(name: string, id?: string) {
  try { return localStorage.getItem(storageKey(name, id)) ?? '' }
  catch { return '' }
}
function store(name: string, value: string, id?: string) {
  try {
    const key = storageKey(name, id)
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch { /* The workspace remains usable when storage is unavailable. */ }
}
function resumePending(id: string): Pending | null {
  try {
    const item = JSON.parse(restore('pending', id)) as Pending | null
    return item && typeof item.clientId === 'string' && typeof item.draft === 'string' ? item : null
  } catch { return null }
}

const sourceThreads = ref<Thread[]>([])
const pendingRows = ref(new Map<string, Thread>())
const threads = computed(() => [...pendingRows.value.values(), ...sourceThreads.value])
const models = ref<Model[]>([])
const modelsLoading = ref(true)
const resumed=props.resume?.view==='codex'&&props.resume.scope===props.scope?props.resume:undefined
// The browser may pan the page during unload, after the update captured its anchor.
if (resumed?.id && typeof resumed.reading === 'string') store('reading', resumed.reading, resumed.id)
const feed=inject(activityKey)
const incoming=incomingRequest()
let notice = takeNotice(props.scope)
const requestedThread = notice?.id || activate('codex', props.scope)
const hermesBridge = inject(hermesHandoffKey, undefined)
const arrival = !notice && requestedThread
  ? hermesBridge?.takeOrigin(props.scope, props.generation, requestedThread) : undefined
let origin = arrival?.source
const returnedResult = ref(arrival?.result)
const highlightedOrigin = shallowRef<HandoffSource>()
const earlierOrigin = shallowRef<HandoffSource>()
let originTimer: number | undefined
let pendingVisit = takeVisitTarget('codex', props.scope, requestedThread) ? requestedThread : ''
const quickTarget = requestedThread || resumed?.id
const jump=shallowRef(incoming && incoming.id===quickTarget && incoming.scope===props.scope ? incoming : undefined)
const creating = ref(!quickTarget && (!!props.initialNew || (!props.initialId && (resumed?.creating??(restore('writing') === 'new')))))
const newPage=ref<InstanceType<typeof PhoneNew>>()
const selectedId = ref(creating.value ? '' : quickTarget || props.initialId || restore('selected'))
const previousId = ref(restore('previous'))
const drawerOpen = ref(!notice && !arrival && !jump.value && (resumed?.drawer??(!selectedId.value && !creating.value)))
watch(() => [selectedId.value, props.scope, props.generation], () => {
  origin = undefined
  returnedResult.value = undefined
  earlierOrigin.value = undefined
  highlightedOrigin.value = undefined
  window.clearTimeout(originTimer)
}, { flush: 'sync' })
const detail = ref<Detail>()
// Only transcript content survives navigation within this account and generation.
// Control, receipts and actions always require a fresh detail response.
const recentTurns = new Map<string, Turn[]>()
const cachedTurns = shallowRef<Turn[]>([])
const firstMessage = ref('')
let firstDetailUntil = 0
let creationEcho = ''
let retryCreation = false
const draft = ref(restore('draft', selectedId.value))
const needsReview = ref(false)
const reviewDraft = ref('')
const shared = !!props.base?.endsWith('/shared/workspace')
const remoteShared = shared && props.base !== '/api/shared/workspace'
if (shared) provide('sharedWorkspaceBase',props.base!)
const devices = inject(deviceKey)
const combinedList = computed(() => shared && devices?.autoShared.value && (devices.all.value || devices.filter.value==='all'))
const canRemoveProjects = computed(() => shared && props.base === '/api/shared/workspace' && !devices?.current.value?.id)
const labels = computed(() => deviceLabels(feed?.rows.value ?? []))
const executionHost = computed(() => labels.value.get(devices?.current.value?.id ?? '') || props.hostAlias || props.host)
const reviewTarget = ref(!origin && !shared && quickTarget && !jump.value && feed?.rows.value.some(row =>
  row.platform === 'codex' && row.scope === props.scope && row.id === quickTarget && row.reviewPending) ? quickTarget : '')
watch(selectedId, () => { needsReview.value = false; reviewTarget.value = '' }, {flush:'sync'})
watch(() => [selectedId.value, detail.value?.review?.turnId] as const, ([id, turn], previous) => {
  if (previous && previous[0] === id && previous[1] === turn) return
  reviewDraft.value = turn ? restore('review-' + turn, id) : ''
})
function saveReviewDraft(text: string) {
  reviewDraft.value = text
  const turn = detail.value?.review?.turnId
  if (turn) store('review-' + turn, text, selectedId.value)
}
const direct = shared || !props.base || props.base === '/api/owner'
const attachmentsFor = useOwnerAttachments()
const attachments = computed(() => attachmentsFor(selectedId.value))
function handoffLeaveError() {
  if (attachmentsFor.hasFiles()) return 'Codex 有未发送的附件，请先发送或移除附件，再打开 Hermes。'
  if (restore('draft', selectedId.value) !== draft.value) return 'Codex 草稿尚未保存，请先保留草稿再打开 Hermes。'
  if (action.value || desktopSends.value.size || pending.value || uncertain.value) return '请先核对 Codex 当前操作的结果。'
  return ''
}
const hasContent = computed(() => !!draft.value.trim() || attachments.value.state.items.length > 0)
const pending = ref(resumePending(selectedId.value))
// Acknowledgements can arrive after navigation or a live echo.
const desktopSends = ref(new Map<string, Pending | null>())
const desktopSending = computed(() => desktopSends.value.has(selectedId.value))
const desktopErrors = new Map<string, string>()
const sendKeys = composerKeys()
const slowSend = useSlowSend(() => pending.value?.clientId)
const echoDelayed = ref(false)
watch(() => shared && pending.value?.accepted && pending.value.clientId, (key, _, cleanup) => {
  echoDelayed.value = false
  if (!key) return
  const elapsed = Math.max(0, Date.now() - (pending.value?.acceptedAt ?? Date.now()))
  if (elapsed >= 30000) {
    echoDelayed.value = true
    return
  }
  const timer = window.setTimeout(() => { echoDelayed.value = true }, 30000 - elapsed)
  cleanup(() => window.clearTimeout(timer))
}, { immediate: true, flush: 'sync' })
const lastSend = ref<{ total: number; relay?: number; first?: number }>()
let firstOutput: { thread: string; turn: string; start: number } | undefined
const action = ref<Action>()
const answers = ref<Record<string, string>>({})
const customAnswers = ref(new Set<string>())
const listLoading = ref(true)
const loading = ref(Boolean(selectedId.value))
const syncError = ref('')
const rechecking = ref(false)
const listError = ref('')
const modelsError = ref('')
const actionError = ref('')
const checking = ref(false)
const syncing = ref<string>()
const newNotice = ref('')
const followLatest = ref(!origin)
const diffWidth = ref(0)
const viewportStyle = ref<Record<string, string>>()
const timeline = ref<HTMLElement>()
const requestList = ref<HTMLElement>()
const requestNotice = ref(incoming&&!jump.value?'原请求已失效，请核对设备和账号。':'')
const expiredJump = ref(!!requestNotice.value)
const focusedRequest = ref('')
// Only store identifiers, never a decision or answer. A timeout or reload
// cannot prove whether the relay consumed the request.
type AnswerHold = { requestId:string; turnId:string; accepted:boolean }
function holdKey() { return storageKey('answers-' + props.generation,selectedId.value) }
function savedHolds():AnswerHold[] {
  try {
    const values=JSON.parse(sessionStorage.getItem(holdKey())||'[]')
    return values.filter((v:AnswerHold)=>typeof v?.requestId==='string'&&typeof v.turnId==='string')
  } catch { return [] }
}
const answerHolds=ref(savedHolds())
function setHolds(values:AnswerHold[]){
  answerHolds.value=values
  try {
    if(values.length)sessionStorage.setItem(holdKey(),JSON.stringify(values))
    else sessionStorage.removeItem(holdKey())
  } catch { /* The in-memory guard still applies to this view. */ }
}
const menuButton = ref<HTMLButtonElement>()
const navigationTitle = ref<HTMLElement>()
const narrow = window.matchMedia('(max-width: 700px)')
const isNarrow = ref(narrow.matches)
const sidebarHidden = ref(false)
const accountPanel = ref<InstanceType<typeof PhoneAccount>>()
const settingsVisible = computed(() => isNarrow.value ? drawerOpen.value : !sidebarHidden.value)
function openSettings(event: Event) {
  if ((event as CustomEvent).detail === 'codex') void openProviders()
}
async function openProviders() {
  if (!settingsVisible.value) {
    if (isNarrow.value) toggleDrawer()
    else sidebarHidden.value = false
  }
  await nextTick()
  accountPanel.value?.openSettings()
}

let destroyed = false
let detailRead = 0
let detailInFlight: { id: string; read: number; result: Promise<boolean>; refresh?: boolean } | undefined
let listInFlight = false
let listQueued = false
let lastHeadStart = -Infinity
let listRevision = 0
const listActivityRevision = ref(0)
const pinning = ref('')
const pinFeedback = ref('')
let pinTimer: ReturnType<typeof setTimeout> | undefined
function notifyPin(message: string) {
  clearTimeout(pinTimer)
  pinFeedback.value = message
  pinTimer = setTimeout(() => { pinFeedback.value = '' }, 8000)
}
let modelsInFlight = false
let timer: number | undefined
let pollCount = 0

const linkedThread = ref<Thread>()
const checkingPin = ref<Thread>()
watch(selectedId, () => {
  checkingPin.value = undefined
  if (linkedThread.value?.sharedPin && linkedThread.value.id !== selectedId.value) linkedThread.value = undefined
}, { flush: 'sync' })
const selected = computed(() => threads.value.find(thread => thread.id === selectedId.value)
  ?? (linkedThread.value?.id === selectedId.value ? linkedThread.value : undefined))
const foreignPin = computed(() => shared && !!(checkingPin.value || selected.value?.sharedPin || detail.value?.sharedPin))
const { filePreview, previewKey, openFile, requestPreview } = useFilePreview(() => {
  if (!direct || remoteShared || foreignPin.value || !detail.value || !props.generation) return
  return { threadId: selectedId.value, generation: props.generation, base: props.base ?? '/api/owner' }
})
// Older peers expose history or text-only pins. Require matching live authorization
// before enabling the normal conversation controls and stream.
const limitedPin = computed(() => foreignPin.value &&
  !(selected.value?.sharedPinSession && detail.value?.sharedPinSession))
const readOnlyPin = computed(() => foreignPin.value && (!detail.value?.sharedPinWritable ||
  !selected.value?.sharedPinWritable))
const canReorderPins = ref(false)
const pinOrder = computed(() => canReorderPins.value && !listError.value
  ? sourceThreads.value.filter(row => row.pinned).map(row => row.id) : [])
const desktopProjects = ref<SidebarProject[]>([])
const projects = computed(() => groupProjects(desktopProjects.value, threads.value, projectLabel))
const expanded = ref(new Set(restore('expanded-projects').split(',').filter(Boolean)))
const projectPreview = useProjectPreview()
const showAll = ref(false)
const showPins = ref(false)
const search = ref('')
const searching = computed(() => !!search.value.trim() && !combinedList.value)
watch(combinedList, () => { search.value = '' })
const projectRows = computed(() => {
  const groups = showAll.value ? projects.value : projects.value.slice(0, 5)
  return groups.map(group => ({
    ...group,
    preview: projectPreview.preview(group.key, group.rows, selectedId.value),
  }))
})
function toggleProject(key: string) {
  if (!expanded.value.delete(key)) expanded.value.add(key)
  store('expanded-projects', [...expanded.value].join(','))
}
// A pending first message belongs to one draft. Never move or replay it in another project.
function draftContext(key = '', sources: string[] = []) {
  const id = key ? 'project:' + key : ''
  const scope = (name: string) => name === 'new-model' || name === 'new-effort' ? '' : id
  return { id, sources, groupKey: key,
    restore: (name: string) => restore(name, scope(name)),
    store: (name: string, value: string) => store(name, value, scope(name)) }
}
function resumeDraft() {
  if (creating.value && !props.initialNew) {
    try {
      const {key,sources} = JSON.parse(restore('writing-project'))
      if (typeof key === 'string' && key && Array.isArray(sources) && (shared || sources.length) &&
        sources.every(id => typeof id === 'string')) return draftContext(key,sources)
    } catch { /* No project draft was selected. */ }
  }
  return draftContext()
}
const newDraft = shallowRef(resumeDraft())
const currentActivity = computed(() => {
  const snapshot = detail.value
  if (snapshot && (snapshot.activityRevision ?? 0) >= listActivityRevision.value) return snapshot
})
function isThreadRunning(thread: Thread) {
  // Read-only pin details omit the active turn even while it is running.
  if (thread.id === selectedId.value && currentActivity.value && !readOnlyPin.value) return !!activeId.value
  return !!thread.running
}
const groups = computed(() => {
  if (searching.value) return [{ name: '搜索结果', rows: matchingSessions(threads.value, search.value) }]
  const running: Thread[] = [], unread: Thread[] = [], pinned: Thread[] = [], recent: Thread[] = []
  for (const thread of threads.value) {
    const current = thread.id === selectedId.value ? currentActivity.value : undefined
    if (thread.pinned) pinned.push(thread)
    if (thread.sharedPin && (!shared || !thread.pinned)) continue
    if (isThreadRunning(thread)) {
      if (isNarrow.value) running.push(thread)
      else if (!thread.pinned) recent.push(thread)
    } else if (current ? current.unreadReply : thread.unreadReply) unread.push(thread)
    else if (!thread.pinned) recent.push(thread)
  }
  return [
    { name: '处理中', rows: running },
    { name: '未读回复', rows: unread },
    { name: '已置顶', rows: pinned },
    { name: '项目', rows: [] as Thread[] },
    { name: '最近会话', rows: recent },
  ].filter(group => group.name === '项目' ? projects.value.length : group.rows.length)
})
const replies = computed(() => questionReplies(detail.value?.turns ?? []))
const desktop = computed(() => shared ? undefined : detail.value?.desktop)
const latestTurn = computed(() => detail.value?.turns.at(-1))
const pendingReviewId = computed(() => !shared && detail.value?.review?.state === 'pending' ? detail.value.review.turnId : undefined)
// Desktop progress arrives through history even if the Web client owns no active turn.
const activeId = computed(() => detail.value?.activeId ??
  (desktop.value && latestTurn.value?.status === 'inProgress' ? latestTurn.value.id : null))
const finishedTurnId = computed(() => {
  const turn = latestTurn.value
  if (!turn || turn.status !== 'completed' || desktop.value || pending.value || activeId.value ||
      detail.value?.review?.turnId === turn.id || turn.items.some(item => item.questions?.length)) return
  return turn.id
})
const liveRequests = computed(() => limitedPin.value ? [] : detail.value?.requests ?? [])
const blocked = computed(() => detail.value?.blocked?.trim() ?? '')
const uncertain = computed(() => Boolean(detail.value?.uncertain))
const awaitingEcho = computed(() => !!pending.value && !actionError.value && (!!action.value || desktopSending.value || !!pending.value.accepted))
const pendingStatus = computed(() => {
  const item = pending.value
  if (item?.queued) return '已入队'
  if (!item?.accepted) return desktopSending.value ? '正在发送…' : '尚未确认送达'
  if (!shared) return '已受理，等待同步'
  return item.steerTurnId ? '追加已受理，等待会话显示' : '已受理，等待会话显示'
})
const pendingHint = computed(() => {
  const item = pending.value
  if (!item?.accepted) return '发送结果待核对，请先确认会话中是否已有这条消息。'
  if (shared && item.steerTurnId && item.steerTurnId === activeId.value && !syncError.value && !uncertain.value) {
    return '当前步骤结束后，追加消息可能才会显示。请勿重复发送。'
  }
  return '请核对会话中的消息，避免重复发送。'
})
const desktopSupported = computed(() => props.threadDesktop === true && props.base === '/api/owner' && props.host === 'Windows')
const reclaimWaiting = ref(false)
const reclaiming = ref(new Set<string>())
const reclaimBusy = computed(() => reclaiming.value.has(selectedId.value))
const desktopTooLong = computed(() => !!desktop.value && draft.value.length > 16000)
const blockedNotice = computed(() => !uncertain.value && blocked.value !== desktop.value?.message && blocked.value)
const ready = computed(() => !rechecking.value && !!detail.value && (shared || !detail.value.pendingControl) && !loading.value && !syncError.value && !props.busy && !action.value && !reclaimBusy.value && !desktopSending.value && !checking.value && syncing.value !== selectedId.value)
const canSubmit = computed(() => !readOnlyPin.value && (!limitedPin.value || !activeId.value) && ready.value && !blocked.value && !uncertain.value && !pending.value)
const writeAllowed = computed(() => canSubmit.value && !desktop.value)
const settingsAllowed = computed(() => !limitedPin.value && writeAllowed.value && !activeId.value && !liveRequests.value.length)
const handoffLabel = computed(() => hermesBridge?.base.current.value ? '交给默认基座 Hermes' : '交给 Hermes')
const handoffPanel = ref<InstanceType<typeof HermesHandoff>>()
const localThread = computed(() => !!hermesBridge && direct && !remoteShared && !devices?.current.value?.id &&
  !!selectedId.value && !!detail.value && !creating.value && !foreignPin.value && !selected.value?.sharedPin && !detail.value.sharedPin)
const { records: handoffs, capture: captureHandoff } = useHandoffHistory(
  computed(() => props.scope), computed(() => localThread.value ? selectedId.value : '')
)
const hermesAllowed = computed(() => localThread.value && !!hermesBridge?.available.value && writeAllowed.value &&
  !liveRequests.value.length && !detail.value?.pendingControl)
function showMessageEdit(turn: Turn, item: Turn['items'][number]) {
  return shared && !limitedPin.value && turn.id === latestTurn.value?.id &&
    turn.editItemId === item.id && item.kind === 'user' && !activeId.value
}
function handoffText(item: Turn['items'][number]) {
  return (item.kind === 'user' || item.kind === 'answer') && item.id !== activeMessage.value?.id &&
    !item.automation && !item.questions?.length && !item.replies?.length && !!item.text.trim()
}
const actionSelections = new WeakMap<HTMLDetailsElement, string>()
function captureActionSelection(event: MouseEvent) {
  const menu = (event.currentTarget as HTMLElement).closest('details')!
  if (menu.open) return
  actionSelections.delete(menu)
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return
  const body = menu.closest('.phone-message')?.querySelector(':scope > .markdown')
  const inMessage = selection.rangeCount === 1 && body?.contains(selection.getRangeAt(0).commonAncestorContainer)
  actionSelections.set(menu, inMessage ? selection.toString() : '')
}
function focusActionSummary(event: MouseEvent) {
  if (!event.detail) captureActionSelection(event)
  const summary = event.currentTarget as HTMLElement
  summary.focus({ preventScroll: true })
}
function previewHandoff(event: MouseEvent, turn: Turn, item: Turn['items'][number]) {
  if (!hermesAllowed.value || !handoffText(item)) return
  const menu = (event.currentTarget as HTMLElement).closest('details')!
  const selection = actionSelections.get(menu)
  dismissActions(menu)
  const thread = selectedId.value
  const generation = props.generation
  const original = item.text
  const label = selection !== undefined ? '选中文字' : item.kind === 'user' ? '你的消息' : 'Codex 回复'
  if (item.kind !== 'user' && item.kind !== 'answer') return
  handoffPanel.value?.preview(selection ?? original, label, {
    turn: turn.id, item: item.id, kind: item.kind, mode: selection !== undefined ? 'selection' : 'whole'
  }, () => {
    const source = detail.value?.turns.find(row => row.id === turn.id)?.items.find(row => row.id === item.id)
    return thread === selectedId.value && generation === props.generation && hermesAllowed.value &&
      !!source && handoffText(source) && source.kind === item.kind && source.text === original
  })
}
const showMacVerificationTemplate = computed(() => !shared && direct && props.host === 'Windows' &&
  detail.value?.macVerificationSupported === true && settingsAllowed.value)
const hasMacVerificationTemplate = computed(() => draft.value.includes(macVerificationHeading))
const canHandoff = computed(() => desktopSupported.value && !detail.value?.desktopIneligible && settingsAllowed.value && !!latestTurn.value?.id &&
  ['completed', 'failed', 'interrupted'].includes(latestTurn.value.status) && !pinning.value &&
  !attachments.value.state.preparing && !attachments.value.state.items.length)
const canReclaim = computed(() => desktopSupported.value && ready.value && !!desktop.value && !activeId.value && latestTurn.value?.status !== 'unknown' &&
  !liveRequests.value.length && !pending.value?.queued && !!latestTurn.value?.id)
const canSend = computed(() => {
  if (!canSubmit.value || liveRequests.value.length || !hasContent.value || attachments.value.state.preparing) return false
  if (limitedPin.value) return !!latestTurn.value && !!draft.value.trim() && !attachments.value.state.items.length
  if (!desktop.value) return true
  return desktopSupported.value && desktop.value.phase === 'desktop' && desktop.value.canSend === true &&
    !activeId.value && !!latestTurn.value?.id && !desktopTooLong.value && !attachments.value.state.items.length
})
const showResume = computed(() => latestTurn.value?.status === 'interrupted' && !activeId.value &&
  !desktop.value && !hasContent.value && !blocked.value && !uncertain.value)
const canResume = computed(() => showResume.value && writeAllowed.value && !liveRequests.value.length &&
  !attachments.value.state.preparing)
type Changes = { model?: string; effort?: string; access?: string; approval?: string; confirmFull?: boolean }
type QueuedSettings = { changes: Changes; turn: string; version?: string }
const settingsByThread = ref(new Map<string, QueuedSettings>())
const saving = ref<Changes>()
watch(() => [props.scope, props.generation], () => settingsByThread.value.clear(), { flush: 'sync' })
const nextSettings = computed(() => settingsByThread.value.get(selectedId.value))
const pickedModel = computed(() => saving.value?.model ?? nextSettings.value?.changes.model ?? detail.value?.settings?.model ?? '')
const pickedEffort = computed(() => saving.value?.effort ?? nextSettings.value?.changes.effort ?? detail.value?.settings?.reasoningEffort ?? '')
const currentModel = computed(() => models.value.find(model => model.id === pickedModel.value))
const modelAllowed = computed(() => shared
  ? writeAllowed.value && !liveRequests.value.length && (!!activeId.value || !!detail.value?.settings?.version)
  : settingsAllowed.value)
const canSwitchModel = computed(() => !creating.value && !!selectedId.value && !limitedPin.value &&
  !readOnlyPin.value && modelAllowed.value && models.value.some(model => model.efforts.length > 0))
async function openModelPicker() {
  if (!canSwitchModel.value) return
  if (isNarrow.value && drawerOpen.value) closeDrawer()
  await nextTick()
  composerRegion.value?.querySelector<HTMLButtonElement>('.model-trigger:enabled')?.click()
}
const composerHint = computed(() => desktop.value
  ? (desktop.value.canSend && !activeId.value ? '给桌面 Codex 发文字消息…' : '暂时无法发送，可先写草稿…')
  : shared && blocked.value ? '暂时无法发送，可先写草稿…' : activeId.value ? '追加给当前轮次…' : '继续对话或输入新任务')
const sendLabel = computed(() => limitedPin.value ? '发送消息' : desktop.value ? '发送文字到桌面' : activeId.value ? '追加给当前轮次' : '发送消息')
const syncLabel = computed(() => {
  if (shared && props.busy) return '正在重新连接'
  if (syncError.value) return '连接中断'
  if (detail.value?.waitingStatus) return '等待你处理'
  if (!shared && detail.value?.pendingControl) return '正在核对'
  if (desktop.value) return desktop.value.phase === 'unknown' ? '待核对' : '桌面模式'
  if (awaitingEcho.value) {
    return connected.value ? '实时连接' : '同步中'
  }
  if (!detail.value || checking.value || rechecking.value) return '正在同步'
  if (uncertain.value) return '待核对'
  if (liveRequests.value.length) return '等待你处理'
  if (activeId.value) return connected.value ? '实时连接' : '同步中'
  return '已同步'
})
const phoneTop = ref<HTMLElement>()
const composerRegion = ref<HTMLElement>()

const mobileThread = computed(() => isNarrow.value && !!selectedId.value && !drawerOpen.value)
const chrome = useImmersiveConversation({
  initiallyHidden:resumed?.immersive,
  active: mobileThread, blocked: computed(() => props.busy || !!action.value || checking.value),
  timeline, header: phoneTop, footer: composerRegion,
})
const { immersive } = chrome
const streamThread = computed(() => remoteShared || props.busy || limitedPin.value || (shared && !selected.value && !detail.value) ? '' : selectedId.value)
const { connected, message, activity } = usePhoneLive(streamThread, props.generation, async initial => {
  const id = selectedId.value
  if (initial && detailInFlight?.id === id) return
  const previous = detailInFlight
  if (previous?.id === id) await previous.result
  if (!destroyed && !props.busy && id === selectedId.value) await readDetail()
},props.base)
const renderedTurns = computed(() => mergeLive(detail.value?.turns ?? cachedTurns.value,
  activeId.value === message.value?.turn ? message.value : undefined))
function closeActions(event: FocusEvent) {
  const details = event.currentTarget as HTMLDetailsElement
  if (!details.contains(event.relatedTarget as Node | null)) details.open = false
}
function dismissActions(details: HTMLDetailsElement) {
  details.querySelector('summary')?.focus({ preventScroll: true })
  details.open = false
}
function toggleProcess(id: string, event: MouseEvent) {
  const details = (event.currentTarget as HTMLElement).closest('details')!
  details.open = false
  if (!expandedTurns.value.delete(id)) expandedTurns.value.add(id)
  void nextTick(() => {
    details.querySelector('summary')?.focus({preventScroll:true})
    details.closest('.phone-turn')?.scrollIntoView({block:'start'})
  })
}
const expandedTurns = ref(new Set<string>())
watch(selectedId, () => expandedTurns.value.clear())
const transcriptRows = computed(() => renderedTurns.value.map(turn => {
  const result = shared && turn.status === 'completed' && turn.id !== activeId.value
    ? turn.items.find(item => item.id === turn.finalId && item.kind === 'answer' && item.text.trim())
    : undefined
  const hasProcess = !!result && (!!turn.edits?.files.length ||
    turn.items.some(item => item.kind === 'progress' && item.text && !item.questions?.length))
  const collapsed = hasProcess && !expandedTurns.value.has(turn.id)
  const visibleItems = collapsed ? turn.items.filter(item =>
    item.kind !== 'progress' || item.questions?.length || item.images?.length || item.assistantPreviews?.length ||
    item.files?.length || item.automation) : turn.items
  const compactTools = !shared && isNarrow.value && turn.id !== activeId.value && turn.activity?.total ? turn.activity : undefined
  // Keep earlier answers' copy buttons beside their own text.
  const last = turn.items.at(-1)
  const footerAnswer = compactTools && last?.kind === 'answer' && last.text ? last : undefined
  return { turn, visibleItems, result, hasProcess, collapsed, compactTools, footerAnswer, finished: !shared && turn.id === finishedTurnId.value }
}))

// Group only against messages present in this rendering. Older clients,
// paged-out turns and collapsed items share a separate history entry.
const handoffGroups = computed(() => {
  const byMessage = new Map<Turn['items'][number], HandoffRecord[]>()
  const other: HandoffRecord[] = []
  if (handoffs.value.length) {
    const visible = new Map(transcriptRows.value.map(({ turn, visibleItems }) => [turn.id, visibleItems]))
    for (const row of handoffs.value) {
      const source = row.source
      const item = source && visible.get(source.turn)?.find(i =>
        i.id === source.item && i.kind === source.kind && !!i.text)
      if (!item) other.push(row)
      else {
        const group = byMessage.get(item)
        if (group) group.push(row)
        else byMessage.set(item, [row])
      }
    }
  }
  return { byMessage, other }
})
watch([message, activity], () => { if (followLatest.value) void scrollLatest() })
function checkOutput() {
  const sample = firstOutput
  if (!sample || !lastSend.value || selectedId.value !== sample.thread) return
  const turn = renderedTurns.value.find(t => t.id === sample.turn)
  if (!turn?.items.some(i => i.kind !== 'user' && (i.text || i.questions?.length))) return
  lastSend.value.first = Math.round(performance.now() - sample.start)
  firstOutput = undefined
}
watch(renderedTurns, checkOutput, { flush: 'post' })
watch([syncError, actionError, uncertain], () => {
  if (syncError.value || actionError.value || uncertain.value) chrome.reveal()
})
const dates = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const activeMessage = computed(() => activeId.value && message.value?.turn === activeId.value ? message.value : undefined)
const progressCount = computed(() => renderedTurns.value.find(t => t.id === activeId.value)?.items.filter(i => i.kind === 'progress').length ?? 0)
const observedAt = ref(Date.now())
watch(activeId, turn => {
  if (!turn) return
  const key = storageKey('observed', selectedId.value)
  observedAt.value = Date.now()
  try {
    const last = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (last?.turn === turn && last.at > 0 && last.at <= Date.now()) observedAt.value = last.at
    else sessionStorage.setItem(key, JSON.stringify({ turn, at: observedAt.value }))
  } catch { /* Time from the current view is sufficient without storage. */ }
})
const statusLabels: Record<string, string> = {
  cancelled: '已取消', canceled: '已取消', stopped: '已停止', interrupted: '已停止', failed: '运行失败',
}

function readableError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}
function localDate(timestamp: number) {
  const date = new Date(timestamp > 1e12 ? timestamp : timestamp * 1000)
  return Number.isFinite(date.getTime()) ? dates.format(date) : ''
}
function threadPath(id: string) { return '/threads/' + encodeURIComponent(id) }
function rememberDraft(value: string) {
  draft.value = value
  store('draft', value, selectedId.value)
}
const canInsertResult = computed(() => hermesAllowed.value && !activeId.value && !draft.value &&
  !attachments.value.state.items.length && !attachments.value.state.preparing)
if (returnedResult.value) {
  // Only prefill on initial load. Clearing an existing draft must not insert text later.
  const stop = watch(ready, available => {
    if (!available) return
    stop()
    if (!jump.value) insertResult()
  })
}
function insertResult() {
  if (!returnedResult.value || !canInsertResult.value) return
  rememberDraft('来自 Hermes 的结果：\n' + returnedResult.value)
  returnedResult.value = undefined
}
function appendMacVerificationTemplate() {
  if (!showMacVerificationTemplate.value || hasMacVerificationTemplate.value) return
  rememberDraft(draft.value ? draft.value + '\n\n' + macVerificationTemplate : macVerificationTemplate)
}
function holdPending(value: Pending | null, id = selectedId.value) {
  if (id === selectedId.value) pending.value = value
  if (!value && desktopSends.value.has(id)) desktopSends.value.set(id, null)
  store('pending', value ? JSON.stringify(value) : '', id)
}

function submitChoices(turn: string, itemId: string, choices: QuestionChoice[]) {
  const latest = detail.value?.turns.at(-1)
  if (!writeAllowed.value || liveRequests.value.length || latest?.id !== turn) return
  const item = latest.items.at(-1)
  if (item?.id !== itemId) return
  const reply = questionReply(item, choices, replies.value)
  if (!reply) return
  const { text, draft } = reply
  if (text.length > 100000) { actionError.value = '回答过长，请缩短后提交。'; return }
  const submission = { clientId: requestClientId(), draft, card: true }
  void perform(activeId.value ? 'steer' : 'send', { text, clientId: submission.clientId, turnId: activeId.value }, submission)
}

const permissionSnapshot = ref('')
const accessLabels: Record<string,string> = {'read-only':'只读','workspace-write':'工作区写入','danger-full-access':'完全访问',custom:'自定义'}
const approvalLabels: Record<string,string> = {'on-request':'按需审批',untrusted:'非受信命令需审批',never:'不请求审批',custom:'自定义审批'}
const accessLabel = (key?:string) => accessLabels[key || ''] || '权限未同步'
const approvalLabel = (key?:string) => approvalLabels[key || ''] || '审批未同步'
const permissionAllowed = computed(() => writeAllowed.value && !liveRequests.value.length &&
  !!detail.value?.settings.version && !!detail.value.settings.access && !!latestTurn.value?.id &&
  (shared || detail.value.settings.canChangeAccess === true))
const permissionKey = computed(() => JSON.stringify([props.scope, props.generation, selectedId.value,
  latestTurn.value?.id, detail.value?.settings.version]))
const permissions = computed(() => desktop.value ? undefined : ({
  allowed: permissionAllowed.value,
  stale: permissionKey.value !== permissionSnapshot.value,
  access: nextSettings.value?.changes.access ?? detail.value?.settings.access,
  approval: nextSettings.value?.changes.approval ?? detail.value?.settings.approval,
  label: accessLabel(detail.value?.settings.access),
  hint: approvalLabel(detail.value?.settings.approval),
  full: detail.value?.settings.access === 'danger-full-access',
  queued: !!activeId.value || !!nextSettings.value
}))
function savePermissions(changes: Changes) {
  if (permissionAllowed.value && permissionKey.value === permissionSnapshot.value) chooseSettings(changes)
}
const older = ref<{id:string;turns:Turn[];cursor?:string}>()
const loadingOlder = ref(false)
const olderError = ref('')
watch(selectedId,()=>{ older.value=undefined; olderError.value='' })
async function loadOlder(){
  const id=selectedId.value
  const cursor=detail.value?.nextCursor
  if(!cursor||loadingOlder.value)return
  loadingOlder.value=true
  olderError.value=''
  try{
    const page=await props.api(threadPath(id)+'?cursor='+encodeURIComponent(cursor)+(shared?'&historyOnly=1':'')) as Pick<Detail,'turns'|'nextCursor'>
    if(destroyed||id!==selectedId.value||detail.value?.nextCursor!==cursor)return
    const turns=[...page.turns,...(older.value?.turns||[])]
    older.value={id,turns,cursor:page.nextCursor}
    const latest=detail.value.turns
    detail.value={...detail.value,turns:[...turns.filter(t=>!latest.some(v=>v.id===t.id)),...latest],nextCursor:page.nextCursor}
  }catch{if(id===selectedId.value)olderError.value='早期记录读取失败，请重试。'}
  finally{loadingOlder.value=false}
}
async function renameThread(id: string, name: string) {
  if (props.busy || activeId.value || desktopSends.value.has(id)) throw Error('请等待会话空闲后再改名。')
  const result = await props.api(threadPath(id), { action: 'rename', name })
  if (destroyed) return
  if (result?.state !== 'confirmed' || result.name !== name) {
    void readList(true)
    throw Error('Codex 尚未确认新名称，请刷新会话列表核对。')
  }
  ++listRevision
  listInFlight = false
  for (const row of [...sourceThreads.value, ...loadedPages.flatMap(page => page.threads), linkedThread.value, pendingRows.value.get(id)]) {
    if (row?.id === id) row.title = name
  }
  feed?.refresh()
  void readList(true)
}
async function movePin(id: string, step: -1 | 1) {
  if (props.busy || checking.value || action.value || pinning.value) return
  const order = pinOrder.value
  const from = order.indexOf(id)
  const to = from + step
  if (from < 0 || !order[to]) return
  const beforeThreadId = step === -1 ? order[to] : order[to + 1] ?? null
  pinning.value = id
  clearTimeout(pinTimer)
  pinFeedback.value = '正在调整置顶顺序…'
  try {
    const result = await props.api(threadPath(id), { action: 'reorder', beforeThreadId })
    if (destroyed) return
    const refreshed = await readList(true)
    if (destroyed) return
    notifyPin(result.state === 'confirmed' && refreshed && pinOrder.value[to] === id
      ? '已调整置顶顺序。' : result.message || '置顶顺序待核对，请刷新会话列表。')
  } catch (error) {
    if (!destroyed) {
      notifyPin(readableError(error, '置顶顺序未确认。'))
      void readList(true)
    }
  } finally { pinning.value = '' }
}
function closeSharedPin(id: string) {
  recentTurns.delete(id)
  settingsByThread.value.delete(id)
  if (linkedThread.value?.id === id) linkedThread.value = undefined
  if (selectedId.value !== id) return
  clearSelection()
  store('selected', '')
  drawerOpen.value = true
}
async function togglePin(thread: Thread) {
  if (pinning.value) return
  if (props.busy || checking.value || action.value || !showPinAction(thread)) return notifyPin('暂时无法修改置顶，请稍后刷新重试。')
  const original = sourceThreads.value.find(row=>row.id===thread.id) ?? pendingRows.value.get(thread.id)
    ?? (linkedThread.value?.id === thread.id ? linkedThread.value : undefined)
  if (!original || !showPinAction(original) || original.pinned !== thread.pinned) {
    notifyPin('会话列表已变化，正在刷新，请核对后重试。')
    return readList(true)
  }
  const pinned = !thread.pinned
  let confirmed = false
  pinning.value = thread.id
  clearTimeout(pinTimer)
  pinFeedback.value = pinned ? '正在置顶…' : '正在取消置顶…'
  try {
    const result = await props.api(threadPath(thread.id), { action: 'pin', pinned })
    if (result.state !== 'confirmed' || (result.pinned !== undefined && result.pinned !== pinned)) {
      throw Error(result.message || '置顶状态待核对，请刷新会话列表。')
    }
    confirmed = true
    if (destroyed) return
    if (original.sharedPin && !pinned) {
      sourceThreads.value = sourceThreads.value.filter(row => row.id !== thread.id)
      closeSharedPin(thread.id)
    } else original.pinned = pinned
    if (!original.sharedPin && !sourceThreads.value.some(row => row.id === original.id)) {
      linkedThread.value = original
      pendingRows.value.delete(original.id)
    }
  } catch (error) {
    if (!destroyed) notifyPin(readableError(error, '置顶状态未确认。'))
  } finally {
    const refreshed = !destroyed && await readList(true)
    if (!destroyed && confirmed) {
      const matches = () => {
        const row = sourceThreads.value.find(t => t.id === thread.id)
        return row ? row.pinned === pinned : !pinned
      }
      let synced = refreshed && matches()
      if (refreshed && !synced) synced = await readList(true) && matches()
      if (!destroyed) notifyPin(synced ? (pinned ? '已置顶。' : '已取消置顶。')
        : '服务端已确认修改，会话列表暂未同步，请刷新核对。')
    }
    pinning.value = ''
  }
}
// Restore only verified list metadata. A new workspace still fetches live detail and permissions.
const listCursor = ref<string>()
const savedCatalog=shared && combinedList.value ? feed?.catalogs.value.find(c=>
  c.scope===props.scope && c.generation===props.generation) : undefined
let loadedPages: ThreadPage[] = savedCatalog?.pages ?? []
if(savedCatalog){
  desktopProjects.value=savedCatalog.projects
  listCursor.value=loadedPages.at(-1)?.nextCursor
  sourceThreads.value=[...new Map(loadedPages.flatMap(p=>p.threads).map(t=>[t.id,{...t}])).values()]
}
const loadingListPage = ref(false)
const resolving = new Set<string>()
async function resolveMissing(id: string) {
  if (resolving.has(id) || threads.value.some(row => row.id === id)) return
  resolving.add(id)
  try {
    const {thread} = await props.api(threadPath(id) + '/summary') as {thread:Thread|null}
    if (destroyed || thread?.id !== id || thread.sharedPin || threads.value.some(row => row.id === id)) return
    if (id === selectedId.value) linkedThread.value = thread
  } catch { /* A missing summary must never grant access based on cached metadata. */ }
  finally { resolving.delete(id) }
}
watch(() => shared && !listLoading.value && !selected.value && selectedId.value, id => {
  if (id && !checkingPin.value) void resolveMissing(id)
})
async function loadNextPage() {
  if (!listCursor.value || loadingListPage.value) return
  loadingListPage.value = true
  try { await readList(true, false, true) }
  finally { loadingListPage.value = false }
}
async function readList(force = false, refresh = false, extend = false) {
  if (listInFlight && !force) {
    if (refresh) listQueued = true
    return
  }
  listQueued = false
  const revision = ++listRevision
  listInFlight = true
  try {
    if (shared && !force && listLoading.value && !loadedPages.length) {
      const preview = await props.api('/threads?fast=1').catch(() => undefined) as ThreadPage | undefined
      if (destroyed || revision !== listRevision) return
      if (preview) {
        const previous = new Map(sourceThreads.value.map(row => [row.id, row.unreadReply]))
        for (const row of preview.threads) {
          pendingRows.value.delete(row.id)
          const unread = previous.get(row.id)
          if (unread) row.unreadReply = unread
          filterReceipt(row.id, row)
        }
        sourceThreads.value = preview.threads
        if (preview.projects) desktopProjects.value = preview.projects
        listLoading.value = false
      }
    }
    if (shared && props.base && (force || refresh)) invalidateSharedList(props.base, props.scope, props.generation)
    const expanding = shared && extend && (loadedPages[0]?.indexedPaging || loadedPages.at(-1)?.indexedPage)
    const expanded = expanding ? await extendSharedPages<ThreadPage>(loadedPages, props.api,
      () => !destroyed && revision === listRevision) : undefined
    if (expanding && !expanded) return
    const headStart = performance.now()
    const head: ThreadPage = expanded?.[0] ?? await props.api('/threads')
    if (destroyed || revision !== listRevision) return
    const result = { ...head }
    if (shared) {
      const previous = loadedPages[0]
      // Some servers keep the same cursor even when a chat moves across the boundary.
      const unchanged = previous && sameHead(previous, head)
      const pages = expanded ?? [head]
      const hydrate = (page: ThreadPage) => resolveUnread(page, sourceThreads.value, props.api,
        () => !destroyed && (revision === listRevision || loadedPages.includes(page)),
        () => {
          if (!loadedPages.includes(page)) return
          sourceThreads.value = [...sourceThreads.value]
          trackReplies()
          feed?.rememberPages(props.scope, props.generation, loadedPages)
        }, row => filterReceipt(row.id, row))
      for (const page of pages) if (!loadedPages.includes(page)) void hydrate(page)
      if (!expanded && unchanged && (!force || extend)) pages.push(...loadedPages.slice(1))
      // Rebuild from the new cursor chain. Allow one more page for a displaced tail
      // when the user had reached the end. Never commit a partial or superseded read.
      const wasComplete = loadedPages.length > 1 && !loadedPages.at(-1)?.nextCursor
      const depth = loadedPages.length + Number(extend || (wasComplete && !unchanged))
      const seen = new Set(pages.map(page => page.nextCursor))
      while (!expanded && pages.length < depth && pages.at(-1)?.nextCursor) {
        const cursor = pages.at(-1)!.nextCursor!
        const page = await props.api('/threads?cursor=' + encodeURIComponent(cursor)) as ThreadPage
        if (destroyed || revision !== listRevision) return
        if (page.nextCursor && seen.has(page.nextCursor)) throw Error('会话分页重复，请刷新。')
        seen.add(page.nextCursor)
        pages.push(page)
        void hydrate(page)
      }
      const rows = new Map<string, Thread>()
      for (const page of pages) {
        for (const row of page.threads) if (!rows.has(row.id)) rows.set(row.id, row)
      }
      result.threads = [...rows.values()]
      canReorderPins.value = head.canReorderPins === true
      loadedPages = pages
      feed?.rememberPages(props.scope, props.generation, pages)
      listCursor.value = pages.at(-1)?.nextCursor
      if (head.projects) desktopProjects.value = head.projects
    }
    for (const thread of result.threads) {
      pendingRows.value.delete(thread.id)
      filterReceipt(thread.id, thread)
    }
    listActivityRevision.value = result.activityRevision ?? 0
    // A missing row can mean truncation or a failed pin query. Suspend on the
    // transition out of the list, then let the per-thread check decide access.
    const removedPin = selected.value?.sharedPin && selected.value !== linkedThread.value &&
      !result.threads.some(row => row.id === selectedId.value) ? selected.value : undefined
    if (removedPin) {
      checkingPin.value = removedPin
      ++detailRead
      detail.value = undefined
      older.value = undefined
      cachedTurns.value = []
      loading.value = true
      linkedThread.value = undefined
    }
    sourceThreads.value = result.threads
    if (shared) trackReplies()
    if (removedPin) void readDetail()
    // A separately authorized pin can stay outside the list indefinitely.
    // Keep polling detail without tearing down the stream on every list refresh.
    if (linkedThread.value?.sharedPin) {
      if (result.threads.some(row => row.id === linkedThread.value?.id)) linkedThread.value = undefined
    } else if (linkedThread.value) {
      linkedThread.value = result.threads.find(row => row.id === linkedThread.value?.id)
      if (!linkedThread.value && selectedId.value) void resolveMissing(selectedId.value)
    }
    if (!expanded && shared) lastHeadStart = headStart
    for (const id of recentTurns.keys()) {
      if (!result.threads.some(row => row.id === id)) recentTurns.delete(id)
    }
    listError.value = ''
    return true
  } catch (error) {
    if (!destroyed && revision === listRevision) listError.value = readableError(error, '暂时无法读取最近会话。')
  } finally {
    if (revision === listRevision) {
      listLoading.value = false
      listInFlight = false
      if (!destroyed && listQueued) void readList(false, true)
    }
  }
}
async function projectRemoved() {
  await readList(true)
  feed?.refresh()
}
async function readModels() {
  if (modelsInFlight) return
  modelsInFlight = true
  try {
    const result = await props.api('/models') as { models: Model[] }
    if (destroyed) return
    models.value = result.models
    modelsError.value = ''
  } catch (error) {
    if (!destroyed) modelsError.value = readableError(error, '暂时无法读取可选模型。')
  } finally {
    modelsInFlight = false
    modelsLoading.value = false
  }
}
function readDetail(refresh = false, passive = false) {
  const id = selectedId.value
  if (!id || shared && desktopSends.value.has(id)) return Promise.resolve(false)
  if (detailInFlight?.id === id && detailInFlight.read === detailRead) {
    if (refresh) detailInFlight.refresh = true
    return detailInFlight.result
  }
  const read = ++detailRead
  const preview = desktopSupported.value && !notice && !origin && !jump.value && !answerHolds.value.length && (!detail.value || passive)
  const result = readThread(id, read, preview)
  detailInFlight = { id, read, result }
  void result.finally(() => {
    if (detailInFlight?.read !== read) return
    const queued = detailInFlight.refresh
    detailInFlight = undefined
    if (queued && !destroyed && id === selectedId.value) void readDetail()
  })
  return result
}
async function readThread(id: string, read: number, preview = false): Promise<boolean> {
  try {
    const known = preview && desktop.value?.canSend && latestTurn.value?.status === 'completed' ? latestTurn.value.id : ''
    const query = preview ? '?preview=1' + (known ? '&knownTurn=' + encodeURIComponent(known) : '') : ''
    const result = await props.api(threadPath(id) + query) as Detail & { unchanged?: boolean }
    if (destroyed || read !== detailRead || selectedId.value !== id) return false
    // An idle poll can leave an unchanged, already verified view in place.
    // Explicit refreshes and writes always go through the full checks.
    if (known && result.unchanged) return true
    if (checkingPin.value && !result.sharedPin) {
      closeSharedPin(id)
      return false
    }
    if (result.sharedPin && !threads.value.some(row => row.id === id)) {
      const prior = checkingPin.value ?? selected.value
      linkedThread.value = {
        id, title: prior?.title ?? '', updatedAt: prior?.updatedAt ?? 0, project: '',
        pinned: true, sharedPin: true, canPin: !!result.sharedPinWritable,
        sharedPinWritable: result.sharedPinWritable, sharedPinSession: result.sharedPinSession
      }
    }
    checkingPin.value = undefined
    if(shared&&older.value?.id===id){
      const recent=result.turns
      result.turns=[...older.value.turns.filter(t=>!recent.some(v=>v.id===t.id)),...recent]
      result.nextCursor=older.value.cursor
    }
    filterReceipt(id, result)
    const resume = !detail.value && !cachedTurns.value.length && !!restore('reading', id)
    cachedTurns.value = []
    recentTurns.delete(id)
    if (!result.sharedPin && result.turns.length) recentTurns.set(id, result.turns)
    if (recentTurns.size > 5) recentTurns.delete(recentTurns.keys().next().value!)
    if (preview && result.pendingControl && detail.value?.waitingStatus && !result.waitingStatus &&
        detail.value.turns.at(-1)?.id === result.turns.at(-1)?.id && result.turns.at(-1)?.status === 'inProgress')
      result.waitingStatus = detail.value.waitingStatus
    detail.value = result
    retryCreation = false
    if (pendingVisit === id) rememberVisit(id)
    if (result.turns.length) firstMessage.value = ''
    if (result.turns.some(turn =>
      turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted')) {
      firstDetailUntil = 0
      creationEcho = ''
    }
    if (!result.desktop) reclaimWaiting.value = false
    syncError.value = ''
    if(!props.busy)rechecking.value=false
    const sent = pending.value
    if (sent && result.turns.some(turn => turn.items.some(item => item.clientId === sent.clientId))) {
      if (sent.reviewOf) store('review-' + sent.reviewOf, '', id)
      if (!sent.card) needsReview.value = false
      if (!sent.card && !sent.cleared && draft.value === sent.draft) rememberDraft('')
      if (sent.attachmentNames) attachmentsFor(id).clear()
      holdPending(null)
      actionError.value = ''
    }
    if (preview && result.pendingControl && !destroyed && read === detailRead) {
      loading.value = false
      return await readThread(id, read)
    }
    if(!result.pendingControl && focusedRequest.value && !result.requests.some(r=>r.id===focusedRequest.value)){
      if(result.requests.length && !answerHolds.value.some(h=>h.requestId===focusedRequest.value)){
        expiredJump.value=true
        requestNotice.value='原请求已失效，请核对当前请求后再处理。'
        chrome.reveal()
      }
      focusedRequest.value=''
    }
    if(action.value!=='answer')reconcileHolds(result)
    if (notice?.id === id) {
      const target = notice
      notice = undefined
      const current = () => !destroyed && read === detailRead && selectedId.value === id
      const found = await locateNotice(target, result, current).catch(() => false)
      if (current() && !found) target.fallback()
      return true
    }
    if (origin && !jump.value) {
      const source = origin
      const current = () => !destroyed && read === detailRead && selectedId.value === id &&
        origin === source && !jump.value && !notice
      await locateOrigin(source, current, 3)
      if (current()) origin = undefined
      return true
    }
    const target=jump.value
    if(target){
      origin = undefined
      earlierOrigin.value = undefined
      jump.value=undefined
      if(target.id!==id||target.scope!==props.scope||target.generation!==props.generation||
          !result.activeId||result.desktop||!result.requests.some(r=>r.id===target.requestId)){
        expiredJump.value=true
        requestNotice.value='原请求已失效或控制权已变化，请核对当前会话。'
        chrome.reveal()
        feed?.refresh()
      }else await focusRequest(target.requestId)
    }else if(reviewTarget.value===id){
      reviewTarget.value=''
      if(result.review?.state==='pending'){
        chrome.reveal()
        followLatest.value=false
        await nextTick()
        if(!destroyed&&id===selectedId.value){
          const card=timeline.value?.querySelector<HTMLElement>('.task-review[data-state=pending]')
          card?.focus({preventScroll:true})
          card?.scrollIntoView({block:'nearest'})
        }
      }else{
        actionError.value='验收状态已变化，请核对最新回复。'
        feed?.refresh()
      }
    }else if (resume) await restoreReading(id)
    else if (followLatest.value) void scrollLatest()
    return true
  } catch (error) {
    if (!destroyed && read === detailRead && selectedId.value === id) {
      cachedTurns.value = []
      recentTurns.delete(id)
      if (foreignPin.value && error instanceof Error && 'status' in error && error.status === 404) {
        closeSharedPin(id)
        void readList(true)
        return false
      }
      if (shared) detail.value = undefined
      // Discovery can lag even after the first successful read. Only show the
      // local message while access is unverified, never cached server content.
      retryCreation = shared && performance.now() < firstDetailUntil &&
        error instanceof Error && 'status' in error && error.status === 404 &&
        error.message === '找不到当前可访问的会话。' && !syncError.value
      if (retryCreation) {
        firstMessage.value = creationEcho
        return false
      }
      if (shared) firstMessage.value = ''
      if (notice?.id === id) { notice.fallback(); notice = undefined }
      if (origin) {
        origin = undefined
        actionError.value = '未找到原消息，请重新同步会话。'
      }
      syncError.value = readableError(error, '无法同步会话。')
    }
    return false
  } finally {
    if (read === detailRead) loading.value = false
  }
}

function closeDrawer() {
  drawerOpen.value = false
  if (narrow.matches) void nextTick(() => menuButton.value?.focus())
}
function toggleDrawer() {
  if (drawerOpen.value) {
    closeDrawer()
    return
  }
  saveReading()
  drawerOpen.value = true
  void readList(true)
  if (combinedList.value) feed?.refresh()
  void nextTick(() => navigationTitle.value?.focus())
}
let bookmarkTimer = 0
function topEdge(el: HTMLElement) {
  return el.getBoundingClientRect().top + (mobileThread.value && !immersive.value ? phoneTop.value?.offsetHeight ?? 0 : 0)
}
function saveReading() {
  // The page can pan during unload. Preserve the bookmark captured before navigation.
  if (window.history.state?.returnToWorkspace) return true
  window.clearTimeout(bookmarkTimer)
  const el = timeline.value
  if (!el || !detail.value || !selectedId.value || !el.clientHeight || (isNarrow.value && drawerOpen.value)) return true
  if (followLatest.value) {
    store('reading', '', selectedId.value)
    return !restore('reading',selectedId.value)
  }
  const top = topEdge(el)
  const node = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(item => item.getBoundingClientRect().bottom > top)
  if (!node)return false
  const bookmark=JSON.stringify({item:node.dataset.message,dy:node.getBoundingClientRect().top-top})
  store('reading',bookmark,selectedId.value)
  return restore('reading',selectedId.value)===bookmark
}
beforeWebUpdate(()=>{
  const id=selectedId.value
  if(attachmentsFor.hasFiles())return '新版已就绪，发送或移除附件后自动更新'
  if(props.busy||checking.value||action.value||desktopSends.value.size||pinning.value||pending.value||uncertain.value||loading.value)
    return '新版已就绪，待当前操作确认后自动更新'
  if(liveRequests.value.length||document.querySelector('.phone-questions[data-incomplete]'))
    return '新版已就绪，处理完当前问题后自动更新'
  if(creating.value?!newPage.value?.canReload():id&&restore('draft',id)!==draft.value)
    return '草稿尚未安全保存，已暂停更新'
  if(!saveReading())return '正在保留阅读位置，暂缓更新'
  return {view:'codex',scope:props.scope,id:id||undefined,drawer:drawerOpen.value,creating:creating.value,immersive:immersive.value,
    reading:id ? restore('reading',id) : undefined}
})
async function restoreReading(id: string) {
  followLatest.value = false
  await nextTick()
  const el = timeline.value
  if (!el || id !== selectedId.value || destroyed) return
  try {
    const mark = JSON.parse(restore('reading', id))
    const node = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(item => item.dataset.message === mark.item)
    if (node && Number.isFinite(mark.dy)) {
      el.scrollTop += node.getBoundingClientRect().top - topEdge(el) - mark.dy
      updateFollow()
      return
    }
  } catch { /* Fall back to the newest visible turn when the bookmark is stale. */ }
  follow()
}
function clearSelection() {
  ++detailRead
  pendingVisit = ''
  jump.value=undefined
  chrome.reset()
  firstOutput = undefined
  selectedId.value = ''
  retryCreation = false
  creationEcho = ''
  firstDetailUntil = 0
  pending.value = null
  loading.value = false
  checking.value = false
  syncError.value = ''
  actionError.value = ''
  cachedTurns.value = []
  detail.value = undefined
  emit('selected', '')
}
function composeNew(key = '', rows: Thread[] = []) {
  if (action.value || props.busy) return
  const sources = rows.map(row => row.id)
  const context = draftContext(key, sources)
  newDraft.value = context
  store('writing-project', key ? JSON.stringify({key,sources}) : '')
  newNotice.value = context.restore('new-pending') ? '上次新建的消息还在核对，请查看下方结果。'
    : context.restore('new-text') ? '已恢复未发送的草稿。发送首条消息后创建会话。'
    : key && restore('new-pending') ? '已打开独立的项目草稿。上次发送的结果可在侧栏「新建会话」中核对。'
    : ''
  closeDrawer()
  if (selectedId.value) {
    previousId.value = selectedId.value
    store('previous', previousId.value)
  }
  clearSelection()
  creating.value = true
  store('writing', 'new')
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.new-work textarea:not([readonly])')?.focus())
}
function created(id: string, message: string) {
  action.value = undefined
  const now = Date.now()
  if (!sourceThreads.value.some(row => row.id === id)) {
    pendingRows.value.set(id, {id, title:message.trim().split('\n')[0].slice(0, 240) || '新会话',
      project:'', createdAt:now, updatedAt:Math.floor(now / 1000), pinned:false, canPin:false})
  }
  selectOpened(id)
  if(combinedList.value)feed?.refresh()
  if (selectedId.value === id) {
    firstMessage.value = message
    if (shared) {
      creationEcho = message
      firstDetailUntil = performance.now() + 12000
    }
  }
  void readList(true)
}
const linkPanel = ref<InstanceType<typeof ConversationLinkDialog>>()
async function openConversationLink(event: MouseEvent) {
  if (!(event.target instanceof Element)) return
  const anchor = event.target.closest<HTMLAnchorElement>('a[href]')
  if (!anchor) return
  if (!shared && !anchor.getAttribute('href')?.startsWith('#reply=')) return
  const url = new URL(anchor.href)
  const chat = ['https://chatgpt.com','https://chat.openai.com'].includes(url.origin)
  const local = url.origin === location.origin && (url.pathname === '/' || anchor.getAttribute('href')?.startsWith('#reply='))
  if ((!chat && !local) || url.username || url.password) return
  const path = chat ? url.pathname : url.hash
  const id = path.match(/^(?:\/(?:g\/[^/]+\/)?c\/|#reply=)([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/?$/i)?.[1]?.toLowerCase()
  if (!id) return
  event.preventDefault()
  if (action.value || checking.value || props.busy) {
    actionError.value = '请等待当前操作完成后再切换会话。'
    return
  }
  if (!shared || threads.value.some(t => t.id === id)) return selectOpened(id)
  const source = selectedId.value
  const finish = linkPanel.value!.lookup(chat ? url.href : '')
  try {
    const {thread} = await props.api(threadPath(id) + '/summary') as {thread:Thread|null}
    if (destroyed || selectedId.value !== source) {
      finish()
      return
    }
    if (!thread || thread.id !== id) {
      finish('当前设备的 Codex 工作区中没有找到这段会话。')
      return
    }
    if (!finish()) return
    linkedThread.value = thread
    selectOpened(id)
  } catch {
    finish('暂时无法核对目标会话，请稍后重试。')
  }
}
function rememberVisit(id: string) {
  pendingVisit = ''
  const row = threads.value.find(item => item.id === id) ??
    feed?.rows.value.find(item => item.id === id && item.scope === props.scope && item.platform === 'codex')
  if (!row?.sharedPin && !foreignPin.value) visit('codex', id, row?.title || '')
}
function selectOpened(id: string, target?: RequestTarget) {
  select(id, target, true)
}
function select(id: string, target?:RequestTarget, opened = false) {
  if (!id || action.value || checking.value) return
  if (opened) {
    if (id === selectedId.value && detail.value) rememberVisit(id)
    else pendingVisit = id
  } else if (pendingVisit !== id) pendingVisit = ''
  if (id !== selectedId.value && !drawerOpen.value) saveReading()
  if (drawerOpen.value) closeDrawer()
  if (id === selectedId.value && !target) return
  jump.value=target
  requestNotice.value=''
  expiredJump.value=false
  focusedRequest.value=''
  if(id===selectedId.value){
    ++detailRead
    loading.value=true
    void readDetail()
    return
  }
  if (selectedId.value) {
    previousId.value = selectedId.value
    store('previous', previousId.value)
  }
  chrome.reset()
  creating.value = false
  store('writing', '')
  firstOutput = undefined
  selectedId.value = id
  firstMessage.value = ''
  retryCreation = false
  creationEcho = ''
  firstDetailUntil = 0
  answerHolds.value=savedHolds()
  emit('selected', id)
  store('selected', id)
  draft.value = restore('draft', id)
  pending.value = desktopSends.value.has(id) ? desktopSends.value.get(id) ?? null : resumePending(id)
  reclaimWaiting.value = false
  answers.value = {}
  customAnswers.value.clear()
  detail.value = undefined
  syncError.value = ''
  actionError.value = desktopErrors.get(id) ?? ''
  desktopErrors.delete(id)
  followLatest.value = true
  loading.value = true
  cachedTurns.value = recentTurns.get(id) ?? []
  if (cachedTurns.value.length && !target) {
    if (restore('reading', id)) void restoreReading(id)
    else void scrollLatest()
  }
  void readDetail()
}
async function scrollLatest() {
  await nextTick()
  if (timeline.value && !origin) timeline.value.scrollTop = timeline.value.scrollHeight
}
function updateFollow() {
  const element = timeline.value
  if (element) followLatest.value = element.scrollHeight - element.scrollTop - element.clientHeight < 100
  window.clearTimeout(bookmarkTimer)
  bookmarkTimer = window.setTimeout(saveReading, 190)
}
function follow() {
  followLatest.value = true
  void scrollLatest()
}
function openRequest(target:RequestTarget){
  if(target.scope!==props.scope || target.generation!==props.generation){
    expiredJump.value=true
    requestNotice.value='原请求已失效，请核对设备和账号。'
    chrome.reveal()
    feed?.refresh()
    return
  }
  selectOpened(target.id,target)
}
function openReview(id:string) {
  if (action.value || checking.value || props.busy) return
  const same = selectedId.value === id
  selectOpened(id)
  reviewTarget.value = id
  if (same) {
    ++detailRead
    loading.value = true
    void readDetail()
  }
}
async function locateNotice(target: Notice, result: Detail, current: () => boolean) {
  followLatest.value = false
  if ('digest' in target) {
    const kind = target.kind === 'waitingAnswer' ? 'question' : 'approval'
    for (const request of result.requests ?? []) {
      if (request.kind !== kind || (target.digest && !await matchesRequest(request.id, target.digest))) continue
      if (!current() || !result.activeId) return false
      await focusRequest(request.id)
      return focusedRequest.value === request.id
    }
    return false
  }
  const turn = await locateTurn(target.turnId, current)
  if (!turn || !current()) return false
  const node = target.kind === 'reply'
    ? Array.from(turn.querySelectorAll<HTMLElement>('[data-message]')).find(el => el.dataset.message === target.itemId)
    : turn.querySelector<HTMLElement>('.phone-turn-status') ?? turn
  if (!node) return false
  node.scrollIntoView({ block: 'center' })
  return true
}
async function locateTurn(turnId: string, current: () => boolean, originLimit?: number) {
  const cursors = new Set<string>()
  for (let page = 0; page <= (originLimit ?? 3); page++) {
    await nextTick()
    if (!current()) return
    const turn = Array.from(timeline.value?.querySelectorAll<HTMLElement>('[data-turn-id]') ?? [])
      .find(node => node.dataset.turnId === turnId)
    if (turn) return turn
    const cursor = detail.value?.nextCursor
    if (!cursor || page === (originLimit ?? 3)) break
    if (originLimit !== undefined && cursors.has(cursor)) {
      olderError.value = '早期记录分页重复，请重试。'
      break
    }
    cursors.add(cursor)
    await loadOlder()
    if (originLimit !== undefined && olderError.value) break
  }
}
function isOriginMessage(turn: Turn, item: Turn['items'][number]) {
  const source = highlightedOrigin.value
  return source?.turn === turn.id && source.item === item.id && source.kind === item.kind && !!item.text.trim()
}
async function continueOrigin() {
  const source = earlierOrigin.value
  if (!source || loadingOlder.value) return
  const read = detailRead
  const current = () => !destroyed && read === detailRead && earlierOrigin.value === source && !jump.value && !notice
  await locateOrigin(source, current, 1)
}
async function locateOrigin(source: HandoffSource, current: () => boolean, limit: number) {
  followLatest.value = false
  const turn = await locateTurn(source.turn, current, limit)
  if (!current()) return
  if (!turn && detail.value?.nextCursor && localThread.value) {
    earlierOrigin.value = source
    return
  }
  const missing = '未找到原消息，请核对这段会话的记录。'
  if (!turn || !localThread.value) {
    earlierOrigin.value = undefined
    actionError.value = missing
    return
  }
  const original = detail.value?.turns.find(row => row.id === source.turn)?.items.find(item =>
    item.id === source.item && item.kind === source.kind && item.text.trim())
  if (!original) {
    earlierOrigin.value = undefined
    actionError.value = missing
    return
  }
  highlightedOrigin.value = source
  await nextTick()
  const article = turn.querySelector<HTMLElement>('article[data-message][data-handoff-origin]')
  const valid = current()
  if (valid) earlierOrigin.value = undefined
  if (!valid || !article || !article.isConnected) {
    highlightedOrigin.value = undefined
    if (valid) actionError.value = missing
    return
  }
  article.focus({ preventScroll: true })
  article.scrollIntoView({ block: 'center', behavior: 'instant' })
  originTimer = window.setTimeout(() => { highlightedOrigin.value = undefined }, 3500)
}
async function focusRequest(id:string) {
  const thread=selectedId.value
  followLatest.value=false
  chrome.reveal()
  await nextTick()
  if(destroyed||thread!==selectedId.value)return
  const card=Array.from(requestList.value?.querySelectorAll<HTMLElement>('[data-request-id]')??[])
    .find(el=>el.dataset.requestId===id)
  if(!card)return
  focusedRequest.value=id
  card.focus({preventScroll:true})
  card.scrollIntoView({block:'start'})
}
function showRequests() {
  const requests=liveRequests.value
  const next=requests.findIndex(r=>r.id===focusedRequest.value)+1
  if(requests.length)void focusRequest(requests[next%requests.length].id)
}
function reconcileHolds(snapshot:Detail){
  if(!answerHolds.value.length||snapshot.pendingControl||!Array.isArray(snapshot.requests))return
  const remaining=answerHolds.value.filter(h=>h.turnId===snapshot.activeId&&snapshot.requests.some(r=>r.id===h.requestId))
  if(remaining.length===answerHolds.value.length)return
  if(answerHolds.value.some(h=>!h.accepted&&!remaining.includes(h))){
    requestNotice.value='原请求已失效或已处理，请查看会话确认实际结果。'
    chrome.reveal()
  }
  setHolds(remaining)
}
async function checkRequests(){
  if(checking.value||action.value||props.busy)return
  checking.value=true
  ++detailRead
  requestNotice.value=''
  if(answerHolds.value.length)actionError.value=''
  emit('refresh')
  feed?.refresh()
  try {
    if(await readDetail()){
      expiredJump.value=false
      const held=answerHolds.value[0]
      if(held)await focusRequest(held.requestId)
    }
  }finally{checking.value=false}
}
async function checkSync() {
  if (syncing.value !== undefined || checking.value || action.value) return
  syncing.value = selectedId.value
  emit('refresh')
  try { await Promise.all([readList(true), readModels(), readDetail()]) }
  finally { syncing.value = undefined }
}
async function clearPendingAfterCheck() {
  if (!pending.value || pending.value.queued || desktopSending.value || checking.value || action.value) return
  checking.value = true
  try {
    if (await readDetail() && !uncertain.value) {
      const item = pending.value
      if (item && !item.accepted && !item.card && !draft.value) rememberDraft(item.draft)
      const missingFiles = item && !item.accepted && item.attachmentNames && !attachments.value.state.items.length
      holdPending(null)
      actionError.value = missingFiles ? '请重新选择附件后再发送。' : ''
    }
  } finally { checking.value = false }
}
function requestClientId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function sendDesktop(id: string, submission: Pending, expectedTurnId: string | null) {
  const current = () => id === selectedId.value
  const matches = () => !destroyed && desktopSends.value.get(id)?.clientId === submission.clientId && (current() ? pending.value : resumePending(id))?.clientId === submission.clientId
  function fail(message: string, rejected: boolean) {
    if (!matches()) return
    const restoreText = !(current() ? draft.value : restore('draft', id))
    if (restoreText) {
      if (current()) rememberDraft(submission.draft)
      else store('draft', submission.draft, id)
    }
    if (rejected) holdPending(null, id)
    else if (restoreText) holdPending({ ...submission, cleared: false }, id)
    if (current()) actionError.value = message
    else desktopErrors.set(id, message)
  }
  try {
    const result = await props.api(threadPath(id), {
      action: 'send', desktop: true, text: submission.draft, clientId: submission.clientId, expectedTurnId, turnId: null,
    })
    if (!matches()) return
    if (result?.state === 'queued') holdPending({ ...submission, queued: true }, id)
    else if (result?.state === 'rejected') fail(result.message || '桌面未接收消息。', true)
    else fail(result?.message || '未确认桌面是否收到消息，请勿重发。', false)
  } catch (error) {
    fail(readableError(error, '操作未确认，请重新同步。'), false)
  } finally {
    desktopSends.value.delete(id)
    if (!destroyed && current()) {
      ++detailRead
      void readDetail()
    }
  }
}

async function reclaimThread(id: string) {
  reclaiming.value.add(id)
  reclaimWaiting.value = false
  actionError.value = ''
  const expectedTurnId = detail.value?.turns.at(-1)?.id ?? null
  ++detailRead
  try {
    const result = await props.api(threadPath(id), { action: 'reclaim', expectedTurnId })
    if (destroyed || selectedId.value !== id) return
    if (!['requested', 'confirmed', 'waiting'].includes(result?.state)) {
      throw new Error(result?.message || '交接结果待核对，请重新同步。')
    }
    reclaimWaiting.value = result.state === 'waiting'
  } catch (error) {
    if (!destroyed && selectedId.value === id) actionError.value = error instanceof Error ? error.message : '接回结果待核对。'
  } finally {
    try {
      if (!destroyed && selectedId.value === id) {
        ++detailRead
        await readDetail()
      }
    } finally {
      reclaiming.value.delete(id)
    }
  }
}
async function perform(kind: Action, payload: Record<string, unknown>, submission?: Pending) {
  if (limitedPin.value && kind !== 'send' && kind !== 'resume') return
  if (kind === 'desktop') {
    if (!canHandoff.value) return
  } else if (kind === 'reclaim') {
    if (!canReclaim.value) return
    return reclaimThread(selectedId.value)
  } else if (kind === 'send' && payload.desktop === true) {
    if (!desktop.value || !canSend.value || !submission) return
  } else if (kind === 'resume') {
    if (!canResume.value) return
  } else if (!writeAllowed.value) return
  const id = selectedId.value
  const started = performance.now()
  const expectedTurnId = detail.value?.turns.at(-1)?.id ?? null
  const desktopSend = kind === 'send' && payload.desktop === true
  if (submission) desktopSends.value.set(id, submission)
  else action.value = kind
  reclaimWaiting.value = false
  actionError.value = ''
  if (submission) {
    firstOutput = undefined
    if (shared) syncError.value = ''
    holdPending(submission)
    if (!submission.card && submission.draft === draft.value) rememberDraft('')
    follow()
  }
  ++detailRead
  if (desktopSend && submission) return sendDesktop(id, submission, expectedTurnId)
  let rejected = false
  let openRequested = false
  try {
    const result = await props.api(threadPath(id), { action: kind, ...payload, expectedTurnId })
    if (destroyed) return
    if (kind === 'resume' && result?.state !== 'accepted') {
      throw Error(result?.message || '未收到恢复执行回执，请核对会话后重试。')
    }
    if (kind === 'review') {
      if (result?.state !== 'confirmed') throw Error('验收结果待核对，请刷新原会话。')
      saveReviewDraft('')
    }
    if(kind==='answer'){
      if(result?.state!=='accepted')throw Error(result?.message||'未收到答复回执。')
      setHolds(answerHolds.value.map(h=>h.requestId===payload.requestId?{...h,accepted:true}:h))
    }
    if (kind === 'desktop' && !['requested', 'confirmed', 'waiting'].includes(result?.state)) {
      throw new Error(result?.message || '交接结果待核对，请重新同步。')
    }
    if (kind === 'desktop') openRequested = result.state === 'requested'
    if (submission) {
      if (desktopSends.value.get(id)?.clientId !== submission.clientId) return
      const accepted = () => holdPending({
        ...submission, accepted: true,
        ...(shared ? { acceptedAt: Date.now() } : {}),
        ...(shared && kind === 'steer' && typeof payload.turnId === 'string' ? { steerTurnId: payload.turnId } : {})
      }, id)
      if (id !== selectedId.value) {
        rejected = result?.state === 'rejected'
        if (result?.state !== 'accepted') throw Error(result?.message || '没有收到提交回执。')
        if (submission.attachmentNames) attachmentsFor(id).clear()
        accepted()
        return
      }
      if (result?.state === 'rejected') {
        if (!submission.card && !draft.value) rememberDraft(submission.draft)
        holdPending(null)
        actionError.value = result.message || '消息未发送，草稿已保留。'
        return
      }
      if (result?.state !== 'accepted') throw new Error(result?.message || '没有收到提交回执。')
      if (submission.attachmentNames) attachmentsFor(id).clear()
      lastSend.value = { total: Math.round(performance.now() - started), relay: result.relayMs }
      if (kind === 'send' && result.turnId) {
        firstOutput = { thread: id, turn: result.turnId, start: started }
        checkOutput()
      }
      if (pending.value?.clientId === submission.clientId) accepted()
    }
  } catch (error) {
    if (!destroyed && submission && id !== selectedId.value && desktopSends.value.get(id)?.clientId === submission.clientId) {
      desktopErrors.set(id, readableError(error, '操作未确认，请重新同步。'))
      if (!submission.card && !restore('draft', id)) {
        store('draft', submission.draft, id)
        holdPending({ ...submission, cleared: false }, id)
      }
      if (rejected) holdPending(null, id)
    } else if (!destroyed && (!submission || pending.value?.clientId === submission.clientId)) {
      actionError.value = readableError(error, '操作未确认，请重新同步。')
      if (submission && !submission.card && !draft.value) {
        rememberDraft(submission.draft)
        holdPending({ ...submission, cleared: false })
      }
    }
  } finally {
    if (kind === 'review' || payload.review || payload.reviewOf) {
      feed?.refresh()
      if (!destroyed) void readList(false, true)
    }
    if (submission) {
      desktopSends.value.delete(id)
      if (!destroyed && selectedId.value === id) void readDetail(true)
    } else if (!destroyed) {
      // A live refresh may have begun before the handoff was acknowledged.
      if (kind === 'desktop' || kind === 'answer' || kind === 'review' || kind === 'resume') ++detailRead
      if (kind === 'desktop' && detail.value) {
        detail.value = { ...detail.value, pendingControl: true, desktop: {
          phase: 'opening', canSend: false, message: openRequested ? '已请求打开会话，正在确认桌面是否接手…' : '正在核对桌面状态…'
        } }
        action.value = undefined
        void readDetail()
        return
      }
      if(kind==='answer')feed?.refresh()
      const fresh=await readDetail()
      if(kind==='answer'&&fresh&&detail.value&&!destroyed)reconcileHolds(detail.value)
      action.value = undefined
    }
  }
}
const suggestion = computed(() => suggestionFor(detail.value?.turns.at(-1)))
function decideReview(turn: string, text?: string) {
  const review = detail.value?.review
  if (!settingsAllowed.value || review?.state !== 'pending' || review.turnId !== turn ||
      latestTurn.value?.id !== turn || latestTurn.value.status !== 'completed' || !review.replyId) return
  if (text === undefined) {
    void perform('review', { decision:'accept' })
  } else if (text.trim() && text.length <= 4000) {
    const submission = { clientId:requestClientId(), draft:text.trim(), card:true, reviewOf:turn }
    void perform('send', { text:submission.draft, clientId:submission.clientId, turnId:null, reviewOf:turn }, submission)
  }
}
function agree(turn: string, item: string, text: string) {
  if (!settingsAllowed.value || detail.value?.turns.at(-1)?.id !== turn || suggestion.value?.itemId !== item || !suggestion.value.actions.some(a => a.text === text)) return
  const submission = { clientId: requestClientId(), draft: text, card: true }
  void perform('send', { text: submission.draft, clientId: submission.clientId, turnId: null }, submission)
}
function resend(turn: Turn, itemId: string, text: string) {
  if (!shared || !settingsAllowed.value || latestTurn.value?.id !== turn.id ||
      latestTurn.value.editItemId !== itemId || draft.value || attachments.value.state.items.length) return
  const submission = { clientId: requestClientId(), draft: text }
  void perform('edit', { text, clientId: submission.clientId, editItemId: itemId, confirmReplace: true }, submission)
}
async function updateSettings(changes: Changes, queued?: QueuedSettings) {
  const id = selectedId.value
  const { scope, generation } = props
  const expectedTurnId = latestTurn.value?.id
  const version = detail.value?.settings.version
  const text = draft.value
  const files = attachments.value.state.items.map(item => item.file)
  const current = () => !destroyed && props.scope === scope && props.generation === generation && selectedId.value === id
  if (!settingsAllowed.value || !detail.value) return false
  action.value = 'settings'
  saving.value = changes
  actionError.value = ''
  ++detailRead
  try {
    if (shared && !version) throw Error('请先刷新会话设置。')
    if (queued && (queued.turn !== expectedTurnId || (queued.version && queued.version !== version)))
      throw Error('轮次或设置已变化，请取消预选后重新选择。')
    const result = await props.api(threadPath(id), { action: 'settings', ...changes, version, expectedTurnId: expectedTurnId ?? null })
    if (!current()) return false
    const settings = shared ? result?.version && { model: result.model, reasoningEffort: result.effort,
      access: result.access, approval: result.approval, version: result.version }
      : result?.state === 'confirmed' && result.settings
    if (!settings || latestTurn.value?.id !== expectedTurnId || activeId.value ||
        (detail.value.settings.version !== version && detail.value.settings.version !== settings.version) ||
        (changes.model && (settings.model !== changes.model || settings.reasoningEffort !== changes.effort)) ||
        (changes.access && settings.access !== changes.access) || (changes.approval && settings.approval !== changes.approval))
      throw Error('无法确认会话设置，请核对后重试。')
    ++detailRead
    detail.value = { ...detail.value, settings, ...(settings.access ? {fullAccess: settings.access === 'danger-full-access'} : {}) }
    if (queued) {
      if (nextSettings.value !== queued) throw Error('预选已变化。')
      settingsByThread.value.delete(id)
      if (props.busy || liveRequests.value.length || text !== draft.value || files.length !== attachments.value.state.items.length ||
          files.some((file, i) => file !== attachments.value.state.items[i].file))
        throw Error('设置已更新，会话或草稿已变化。')
    }
    return true
  } catch (error) {
    if (current()) {
      actionError.value = readableError(error, '无法确认设置。') + (queued ? ' 草稿已保留，请核对后重新发送。' : '')
      saving.value = undefined
      await readDetail(true)
    }
    return false
  } finally {
    saving.value = undefined
    action.value = undefined
  }
}
async function send() {
  if (!canSend.value) return
  if (nextSettings.value && !activeId.value) {
    if (!await updateSettings(nextSettings.value.changes, nextSettings.value) || !canSend.value || activeId.value) return
  }
  const files = attachments.value.state.items.map(item => item.file)
  const submission = { clientId: requestClientId(), draft: draft.value, cleared: true,
    ...(files.length ? { attachmentNames: files.map(file => file.name) } : {}) }
  void perform(activeId.value ? 'steer' : 'send', {
    text: submission.draft, clientId: submission.clientId, turnId: activeId.value,
    ...(!shared && !activeId.value && !desktop.value && detail.value?.reviewSupported && needsReview.value ? {review:true} : {}),
    ...(desktop.value ? { desktop: true } : {}),
    ...(files.length ? { files } : {}),
  }, submission)
}
async function resume() {
  if (!canResume.value) return
  const id = selectedId.value
  const turn = latestTurn.value?.id
  if (nextSettings.value && !await updateSettings(nextSettings.value.changes, nextSettings.value)) return
  if (selectedId.value !== id || latestTurn.value?.id !== turn || !canResume.value) return
  void perform('resume', { clientId: requestClientId() })
}
function changeModel(value: string) {
  const model = models.value.find(item => item.id === value)
  const previous = pickedEffort.value
  if (!modelAllowed.value || !model) return
  const effort = previous && model.efforts.includes(previous)
    ? previous : model.efforts.includes('medium') ? 'medium' : model.efforts[0]
  if (effort) chooseModel(model.id, effort)
}
function changeEffort(effort: string) {
  const model = currentModel.value
  if (modelAllowed.value && model?.efforts.includes(effort)) chooseModel(model.id, effort)
}
function chooseModel(model: string, effort: string) {
  if (model === pickedModel.value && effort === pickedEffort.value) return
  chooseSettings({model, effort})
}
function chooseSettings(changes: Changes) {
  if (!activeId.value && !nextSettings.value) return void updateSettings(changes)
  const previous = nextSettings.value
  const turn = activeId.value || latestTurn.value?.id
  if (!turn) return
  settingsByThread.value.set(selectedId.value, {
    changes: {...previous?.changes, ...changes}, turn: previous?.turn ?? turn,
    version: previous?.version ?? detail.value?.settings.version
  })
}
function answerKey(request: PhoneRequest, question: Question) { return JSON.stringify([request.id, question.id]) }
function hasAnswers(request: PhoneRequest) {
  return Boolean(request.questions?.length && request.questions.every(question =>
    answers.value[answerKey(request, question)]?.trim()))
}
function manualAnswer(request: PhoneRequest) {
  return request.questions?.some(q => !q.options?.length || customAnswers.value.has(answerKey(request, q)))
}
function mayRespond(request:PhoneRequest,accept=true){
  return !request.desktopOnly && writeAllowed.value && !!activeId.value && !jump.value && !expiredJump.value &&
    liveRequests.value.includes(request) && !answerHolds.value.some(h=>h.requestId===request.id) &&
    (!request.attentionAccess||(!accept&&request.attentionAccess==='origin'))
}
function chooseAnswer(request: PhoneRequest, question: Question, option: string) {
  if (!mayRespond(request)) return
  const key = answerKey(request, question)
  customAnswers.value.delete(key)
  answers.value[key] = option
  if (hasAnswers(request) && !manualAnswer(request)) respond(request, true)
}
function respond(request: PhoneRequest, accept: boolean, forSession = false, cancel = false) {
  if (!mayRespond(request,accept)||!activeId.value) return
  if (accept && !forSession && request.canAccept===false) return
  if (request.kind === 'question' && !hasAnswers(request)) return
  if (forSession && (!direct || !accept || !request.canAcceptForSession)) return
  const payload: Record<string, unknown> = { requestId: request.id, accept, turnId: activeId.value,
    ...(request.elicitation ? { mcpAction: cancel ? 'cancel' : accept ? 'accept' : 'decline' } : {}),
    ...(forSession ? { forSession: true } : {}) }
  if (request.kind === 'question') {
    payload.answers = Object.fromEntries((request.questions ?? []).map(question =>
      [question.id, answers.value[answerKey(request, question)].trim()]))
  }
  setHolds([...answerHolds.value,{requestId:request.id,turnId:activeId.value,accepted:false}])
  requestNotice.value=''
  void perform('answer', payload)
}
function online() { void checkSync() }
function offline() { syncError.value = '网络已断开。重新连接后会自动同步。' }
function setViewport() {
  const view = window.visualViewport
  // iOS may pan the visual viewport independently of the keyboard resize.
  // Leave pinch zoom and transient zero-height frames to the browser.
  if (!view || view.height <= 0 || Math.abs(view.scale - 1) > 0.01) return
  viewportStyle.value = {
    '--phone-height': view.height + 'px',
    '--phone-top': Math.max(0, view.offsetTop) + 'px',
  }
}
function updateNarrow(event: MediaQueryListEvent) { isNarrow.value = event.matches }
function refreshSidebar() {
  if(combinedList.value)feed?.refresh()
  void checkSync()
}
function refreshActivity() {
  void readList(false, true)
  void readDetail(true)
}
watch(() => props.busy, busy => {
  if(!shared)return
  rechecking.value=!!selectedId.value
  if(!busy)refreshActivity()
})
watch(() => props.activityRevision, () => {
  if (!document.hidden) refreshActivity()
})

const unreadTarget = computed(() => {
  const reply = detail.value?.unreadReply
  if (!reply || props.busy || syncError.value || (isNarrow.value && drawerOpen.value)) return
  if (!currentActivity.value && selected.value && !sameReply(selected.value.unreadReply, reply)) return
  const turn = detail.value?.turns.find(t => t.id === reply.turnId)
  const item = turn?.items.find(i => i.id === reply.itemId)
  // Shared history already filters silent automation and identifies the eligible answer.
  if (turn?.status !== 'completed' || item?.kind !== 'answer' || (!shared && item.automation)) return
  if (item.text.trim() || item.questions?.length || (shared && direct && !limitedPin.value && item.images?.length)) return reply
})
function sameReply(a: UnreadReply | undefined, b: UnreadReply) {
  return a?.turnId === b.turnId && a.itemId === b.itemId
}
const reads = new Set<string>()
const receipts = new Set<string>()
function replyKey(id: string, reply: UnreadReply) {
  return JSON.stringify([id, reply.turnId, reply.itemId])
}
const unreadRows = computed(() => shared && !props.busy && !listError.value
  ? threads.value.filter(row => row.unreadReply && !row.running && (!row.sharedPin || row.pinned))
  : [])
const unreadCount = computed(() => drawerOpen.value ? 0 : unreadRows.value.length)
const alertKey = ref('')
const replyAlert = computed(() => alertKey.value && selectedId.value && !(isNarrow.value && drawerOpen.value)
  ? unreadRows.value.find(row => row.id !== selectedId.value && replyKey(row.id, row.unreadReply!) === alertKey.value)
  : undefined)
let alertTimer: number | undefined
// A newly discovered row (including its first deferred lookup) is a baseline.
// Keep only identities from this account's current authorized list.
let knownReplies = new Map<string, string>()
function trackReplies() {
  const pending = new Set(loadedPages.flatMap(page => page.unreadPending ?? []))
  const next = new Map<string, string>()
  for (const row of sourceThreads.value) {
    const key = row.unreadReply ? replyKey(row.id, row.unreadReply) : ''
    if (!key && pending.has(row.id) && !knownReplies.has(row.id)) continue
    next.set(row.id, key)
    if (!key || !knownReplies.has(row.id) || knownReplies.get(row.id) === key ||
        row.id === selectedId.value || !selectedId.value || document.hidden || props.busy ||
        (isNarrow.value && drawerOpen.value)) continue
    alertKey.value = key
    window.clearTimeout(alertTimer)
    alertTimer = window.setTimeout(() => { alertKey.value = '' }, immersive.value ? 3000 : 10000)
  }
  knownReplies = next
}
watch(selectedId, () => { alertKey.value = '' })
function openReply(row: Thread) {
  if (!row.unreadReply || action.value || checking.value || props.busy) return
  const id = row.id
  notice = { id, scope: props.scope, kind: 'reply', turnId: row.unreadReply.turnId, itemId: row.unreadReply.itemId, at: Date.now(),
    fallback: () => { if (selectedId.value === id) actionError.value = '暂时无法定位该回复，请核对会话。' } }
  selectOpened(id)
}
function pushArrived(event: MessageEvent) {
  if (event.origin && event.origin !== location.origin) return
  if (document.hidden || props.busy) return
  if (event.data?.type === 'inbox-arrived' || event.data?.type === 'reply-arrived') refreshActivity()
}
function filterReceipt(id: string, snapshot: { unreadReply?: UnreadReply }) {
  if (snapshot.unreadReply && receipts.has(replyKey(id, snapshot.unreadReply))) delete snapshot.unreadReply
}
function applyRead(id: string, reply: UnreadReply) {
  receipts.add(replyKey(id, reply))
  feed?.acknowledge(props.scope, props.generation, id, reply)
  const thread = sourceThreads.value.find(t => t.id === id)
  if (thread && sameReply(thread.unreadReply, reply)) delete thread.unreadReply
  if (id === selectedId.value && detail.value && sameReply(detail.value.unreadReply, reply)) {
    delete detail.value.unreadReply
  }
}
const batchReading = ref(false)
const batchNotice = ref('')
async function readGroup(rows: Thread[]) {
  if (!shared || props.busy || batchReading.value) return
  const targets = rows.flatMap(row => {
    const current = row.id === selectedId.value ? currentActivity.value : undefined
    const reply = current ? current.unreadReply : row.unreadReply
    return reply ? [{ id: row.id, turnId: reply.turnId, itemId: reply.itemId }] : []
  })
  if (!targets.length || !window.confirm(`将当前列表中的 ${targets.length} 条未读回复标为已读？不会处理审批。`)) return
  batchReading.value = true
  batchNotice.value = ''
  let cleared = 0
  const queue = targets.values()
  async function worker() {
    for (const {id, ...reply} of queue) {
      if (destroyed || props.busy) break
      try {
        const result = await props.api(threadPath(id) + '/read', reply)
        if (destroyed) return
        if (result.cleared) {
          applyRead(id, reply)
          cleared++
        }
      } catch { /* Leave unconfirmed replies visible for another attempt. */ }
    }
  }
  try {
    await Promise.all([worker(), worker()])
    if (!destroyed) {
      if (cleared < targets.length) batchNotice.value = `已标记 ${cleared} 条，另有 ${targets.length - cleared} 条已变化或未能确认，请核对列表。`
      refreshActivity()
      void readList(true)
    }
  } finally { batchReading.value = false }
}
watch(() => {
  const reply = unreadTarget.value
  return reply && replyKey(selectedId.value, reply)
}, (key, _, cleanup) => {
  const id = selectedId.value
  const reply = unreadTarget.value
  if (!key || !reply || receipts.has(key)) return
  const article = timeline.value?.querySelector<HTMLElement>('[data-unread-reply]')
  if (!article) return
  let retry = 0
  const observer = observeReply(article, async () => {
    if (reads.has(key) || receipts.has(key) || retry) return
    reads.add(key)
    try {
      const result = await props.api(threadPath(id) + '/read', { turnId: reply.turnId, itemId: reply.itemId })
      if (destroyed) return
      // A snapshot started before this receipt can still show the same unread reply.
      if (result.cleared === true) {
        applyRead(id, reply)
      }
      refreshActivity()
    } catch {
      // Retry only after a delay and another visibility check.
      if (article.isConnected) retry = window.setTimeout(() => {
        retry = 0
        observer.check()
      }, 15000)
    } finally {
      reads.delete(key)
    }
  })
  cleanup(() => {
    observer.stop()
    window.clearTimeout(retry)
  })
}, { flush: 'post' })

function visibilityChanged() {
  if (document.hidden) saveReading()
  if (!document.hidden && !props.busy && !action.value && !checking.value) {
    void readList(true)
    void readDetail(true)
    if (combinedList.value) feed?.refresh()
  }
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && drawerOpen.value && narrow.matches) closeDrawer()
}

watch(() => props.initialId, id => { if (id) select(id) })

onMounted(() => {
  window.addEventListener('tailagent:open-settings', openSettings)
  if(props.startProject!==undefined)composeNew(props.startProject)
  if (creating.value) store('writing', 'new')
  if (selectedId.value) { store('selected', selectedId.value); store('writing', '') }
  emit('selected', selectedId.value)
  void readList()
  void readModels()
  void readDetail()
  setViewport()
  narrow.addEventListener('change', updateNarrow)
  window.visualViewport?.addEventListener('resize', setViewport)
  window.visualViewport?.addEventListener('scroll', setViewport)
  window.addEventListener('pageshow', setViewport)
  window.addEventListener('pagehide', saveReading)
  window.addEventListener('online', online)
  window.addEventListener('offline', offline)
  document.addEventListener('visibilitychange', visibilityChanged)
  if (shared && !remoteShared) navigator.serviceWorker?.addEventListener('message', pushArrived)
  timer = window.setInterval(() => {
    if (document.hidden || props.busy || action.value || checking.value) return
    ++pollCount
    const fast = shared ? retryCreation || !!activeId.value || performance.now() < firstDetailUntil :
      desktop.value && (activeId.value || pending.value?.queued || latestTurn.value?.status === 'unknown')
    const full = pollCount % 15 === 0
    if (fast || shared && pending.value?.accepted && !activeId.value || (pollCount % 3 === 0 && (desktop.value || pending.value?.queued || !connected.value)) || full)
      void readDetail(false, !full && !fast && !!desktop.value?.canSend && !pending.value && !syncError.value)
    if (pollCount % (shared ? 5 : 15) === 0 &&
        !(shared && props.base && !listError.value && recentSharedHead(props.base, props.scope, props.generation, lastHeadStart))) {
      void readList()
    }
    if (modelsError.value && pollCount % 15 === 0) void readModels()
  }, 1000)
})
onBeforeUnmount(() => {
  window.removeEventListener('tailagent:open-settings', openSettings)
  window.clearTimeout(originTimer)
  clearTimeout(pinTimer)
  window.clearTimeout(alertTimer)
  if (shared && !remoteShared) navigator.serviceWorker?.removeEventListener('message', pushArrived)
  saveReading()
  window.removeEventListener('pagehide', saveReading)
  destroyed = true
  window.clearInterval(timer)
  narrow.removeEventListener('change', updateNarrow)
  window.visualViewport?.removeEventListener('resize', setViewport)
  window.visualViewport?.removeEventListener('scroll', setViewport)
  window.removeEventListener('pageshow', setViewport)
  window.removeEventListener('online', online)
  window.removeEventListener('offline', offline)
  document.removeEventListener('visibilitychange', visibilityChanged)
})
</script>

<template>
  <FilePreview v-if="previewKey" :key="previewKey" ref="filePreview" :request="requestPreview" />
  <div class="phone-workspace" :style="[viewportStyle, { '--diff-width': diffWidth + 'px' }]"
    :class="{ 'phone-mobile-thread': mobileThread, 'phone-reading': immersive, 'phone-submitting': desktopSending || pending?.accepted,
      'sidebar-hidden': sidebarHidden && !isNarrow }"
    @pointerdown.capture="chrome.onPointerDown" @focusin="chrome.onFocus" @focusout="chrome.onBlur"
    @compositionstart="chrome.onCompositionStart" @compositionend="chrome.onCompositionEnd" @keydown="onKey">
    <ConversationLinkDialog v-if="shared" ref="linkPanel" />
    <div v-if="immersive && replyAlert" class="reading-reply" role="status">新回复 · {{ titleOf(replyAlert) }}</div>

    <div ref="phoneTop"  class="phone-top" :inert="immersive">
      <header class="phone-header session-header">
        <div v-if="!immersive && replyAlert" class="reply-alert" role="status">
          <button type="button" :disabled="!!action || checking" @click="openReply(replyAlert)">新回复 · {{ titleOf(replyAlert) }}</button>
          <button type="button" aria-label="关闭新回复提醒" @click="alertKey = ''"><X :size="16" /></button>
        </div>
        <button v-if="!isNarrow && sidebarHidden" class="phone-icon" type="button" aria-label="展开侧栏" @click="sidebarHidden = false">
          <PanelLeft :size="17" />
        </button>
        <button ref="menuButton" class="phone-icon phone-menu" type="button" aria-label="最近会话"
          aria-controls="phone-navigation" :aria-expanded="drawerOpen" @click="toggleDrawer">
          <X v-if="drawerOpen" :size="21" /><Menu v-else :size="21" />
          <span v-if="unreadCount" class="reply-count" role="status" :aria-label="unreadCount + ' 条会话有未读回复'">{{ unreadCount > 99 ? '99+' : unreadCount }}</span>
        </button>
        <WorkspaceHeading web :shared="shared" :full-access="detail?.fullAccess" :context="shared && devices?.autoShared.value && selectedId ? undefined : hostAlias || host"
          :title="selected ? titleOf(selected) : !selectedId ? (creating ? '新建会话' : '会话工作区') : undefined" />
        <RemoteWorkspace v-if="direct && !remoteShared" @before-desktop="saveReading" />
        <template v-if="selectedId && (!isNarrow || !drawerOpen)">
          <button v-if="liveRequests.length" class="phone-request-link" type="button" @click="showRequests">
            {{ liveRequests.length }} 项待处理
          </button>
          <WorktreeChanges v-if="!foreignPin && detail?.worktree" :key="[base, selectedId, detail.worktree.name, detail.worktree.branch].join(':')"
            :tree="detail.worktree" @dock="diffWidth = $event" :api="api" :path="threadPath(selectedId) + '/changes'"
            :revision="activeId || latestTurn?.id + ':' + latestTurn?.status" />
          <span v-if="shared && devices?.autoShared.value" class="execution-host" :title="'执行设备 · ' + executionHost">
            <Monitor :size="13" aria-hidden="true" /><span>{{ executionHost }}</span>
          </span>
          <RenameThread v-if="selected && (foreignPin ? !readOnlyPin && !activeId && !blocked : !selected.sharedPin)" :key="selected.id" :thread="selected" :save="renameThread" />
          <CopyConversation v-if="selected && detail && !limitedPin" :key="'copy-'+selected.id" :thread="selected" :turns="detail.turns" :api="api" :direct="direct" />
          <button class="phone-sync" type="button" :disabled="checking || !!action"
            :class="{ 'has-error': syncError || (uncertain && !awaitingEcho) }"
            aria-label="重新同步会话" :title="syncLabel" @click="checkSync">
            <span class="phone-sync-dot" aria-hidden="true"></span><span class="phone-sync-label">{{ syncLabel }}</span><RefreshCw :size="14" aria-hidden="true" />
          </button>
        </template>
        <button v-if="!shared" class="phone-release" type="button" aria-label="全部交还电脑" title="全部交还电脑" :disabled="busy || !!action" @click="emit('release', selectedId || undefined)">
          <Monitor :size="16" aria-hidden="true" /><span>全部交还电脑</span>
        </button>
      </header>
    </div>

    <button v-if="drawerOpen" type="button" class="phone-scrim" aria-label="关闭会话列表" @click="closeDrawer"></button>
    <aside v-show="isNarrow || !sidebarHidden" id="phone-navigation" class="phone-navigation" :class="{ 'is-open': drawerOpen }" aria-label="最近会话">
      <div class="phone-navigation-top">
        <div ref="navigationTitle" tabindex="-1" class="phone-navigation-title workspace-nav-title">
          <h2 v-if="shared && devices?.autoShared.value">会话</h2>
          <PlatformMenu v-else :disabled="busy || !!action" />
          <button class="phone-icon" type="button" aria-label="刷新会话" title="刷新会话"
            :disabled="checking || !!action" @click="refreshSidebar()"><RefreshCw :size="17" /></button>
          <button v-if="shared && devices?.autoShared.value" class="phone-icon" type="button" aria-label="设备管理"
            title="设备管理" @click="devices.open()"><Settings2 :size="18" /></button>
          <button v-if="!isNarrow" class="phone-icon" type="button" aria-label="收起侧栏" @click="sidebarHidden = true">
            <PanelLeft :size="17" />
          </button>
        </div>
        <div v-if="shared && devices?.autoShared.value" class="phone-switches">
          <DeviceList :disabled="busy || !!action" />
          <PlatformMenu compact :disabled="busy || !!action" />
        </div>
        <button v-if="!combinedList" type="button" class="phone-new-action" :disabled="busy || !!action" @click="composeNew()">
          <SquarePen :size="17" />{{ busy ? '正在连接…' : action ? '正在提交…' : '新建会话' }}
        </button>
        <HermesSessionSearch v-if="!combinedList" v-model="search" />
        <CurrentThread v-if="isNarrow && selectedId && !searching" :title="selected ? titleOf(selected) : '未命名会话'"
          :disabled="busy || !!action || checking" @open="selectOpened(selectedId)">
          <PinButton v-if="selected" :thread="selected" :busy="busy || !!pinning || !!action || checking"
            :aria-label="(selected.pinned ? '取消置顶当前会话：' : '置顶当前会话：') + titleOf(selected)"
            :waiting="pinning === selectedId" @toggle="togglePin" />
        </CurrentThread>
        <p v-if="pinFeedback" class="phone-list-note" role="status">{{ pinFeedback }}</p>
      </div>
      <CombinedThreads v-if="combinedList" :narrow="isNarrow" :selected="selectedId" :scope="scope" :disabled="busy || !!action || checking"
        :pin-order="pinOrder" @move-pin="movePin" :list-error="listError" :loading-more="loadingListPage"
        :local-rows="(listLoading || listError) && !loadedPages.length ? undefined : threads" :projects="(listLoading || listError) && !loadedPages.length ? undefined : desktopProjects" :pinning="pinning" :more="!!listCursor"
        :api="props.api" :can-remove-projects="canRemoveProjects" @project-removed="projectRemoved"
        @open="row=>row.request?openRequest(row.request):selectOpened(row.id)" @toggle-pin="togglePin" @create="composeNew" @more="loadNextPage" />
      <nav v-else class="phone-thread-list" aria-label="会话">
        <p v-if="batchNotice" class="phone-list-note" role="status">{{ batchNotice }}</p>
        <p v-if="listError" class="phone-list-note" role="status">{{ listError }}</p>
        <p v-else-if="listLoading" class="phone-list-note" role="status">正在读取会话…</p>
        <p v-else-if="!threads.length && !projects.length" class="phone-list-note">暂无最近会话。</p>
        <section v-for="group in groups" :key="group.name" class="phone-group" :data-group="group.name">
          <h3 v-if="shared && group.name === '未读回复'" class="unread-heading">
            {{ group.name }}
            <button type="button" class="phone-more" :disabled="busy || batchReading" @click="readGroup(group.rows)">
              {{ batchReading ? '正在标记…' : '全部已读（' + group.rows.length + '）' }}
            </button>
          </h3>
          <h3 v-else>{{ group.name }}</h3>
          <p v-if="searching && !group.rows.length" class="phone-list-note" role="status">已加载的会话中没有匹配结果。</p>
          <template v-if="group.name === '项目'">
            <div v-for="p in projectRows" :key="p.key" class="phone-folder">
              <div class="phone-folder-bar">
                <button class="phone-folder-toggle" type="button" :aria-expanded="expanded.has(p.key)" @click="toggleProject(p.key)">
                  <Folder :size="17" aria-hidden="true" />
                  <strong>{{ p.name }}</strong><ChevronRight :size="14" aria-hidden="true" />
                </button>
                <button type="button" class="phone-icon phone-folder-add" :aria-label="'在 ' + p.name + ' 新建会话'"
                  :title="'在 ' + p.name + ' 新建会话'" :disabled="busy || !!action" @click="composeNew(p.key, p.rows)"><Plus :size="17" /></button>
                <ProjectRemove v-if="canRemoveProjects && desktopProjects.some(project => project.key === p.key)"
                  :api="props.api" :project="p" @removed="projectRemoved" />
              </div>
              <div v-if="expanded.has(p.key)" class="phone-folder-list">
                <template v-if="!p.rows.length">
                  <button v-if="listCursor" class="phone-more" type="button" :disabled="busy || loadingListPage" @click="loadNextPage">
                    {{ loadingListPage ? '正在加载…' : '加载更早的会话' }}
                  </button>
                  <p v-else class="phone-list-note">暂无聊天</p>
                </template>
                <div v-for="row in p.preview.visible" :key="row.id" class="folder-session">
                  <button class="phone-folder-thread" type="button"
                    :aria-current="row.id === selectedId ? 'true' : undefined" :disabled="!!action || checking" @click="selectOpened(row.id)">
                    <Pin v-if="row.pinned" :size="13" aria-label="已置顶" />
                    <span>{{ titleOf(row) }}</span><time>{{ localDate(row.updatedAt) }}</time>
                  </button>
                  <PinButton v-if="!isNarrow" :thread="row" :busy="busy || !!pinning || !!action || checking" :waiting="pinning === row.id" @toggle="togglePin" />
                </div>
                <button v-if="p.preview.hidden" class="phone-more" type="button"
                  :aria-expanded="p.preview.open" @click="projectPreview.toggle(p.key)">
                  {{ p.preview.open ? '收起会话' : '展开更多（' + p.preview.hidden + '）' }}
                </button>
              </div>
            </div>
            <button v-if="projects.length > 5" class="phone-more" type="button" @click="showAll = !showAll">
              {{ showAll ? '收起项目' : '查看全部 ' + projects.length + ' 个项目' }}
            </button>
          </template>
          <template v-if="group.name === '已置顶'">
            <PinnedThreadRow v-for="thread in (showPins ? group.rows : group.rows.slice(0, 5))" :key="thread.id"
              :pin-order="pinOrder" @move="movePin(thread.id, $event)"
              :thread="thread" :selected="thread.id === selectedId" :disabled="!!action || checking"
              :busy="busy || !!pinning || !!action || checking" :waiting="pinning === thread.id"
              :running="isThreadRunning(thread)"
              :unread="!!(thread.id === selectedId && currentActivity ? currentActivity.unreadReply : thread.unreadReply)"
              @select="selectOpened(thread.id)" @toggle-pin="togglePin(thread)" />
          </template>
          <PinnedThreadRow v-else-if="group.name === '处理中' || searching" v-for="thread in group.rows" :key="thread.id"
              :desktop-pin="!isNarrow"
              :thread="thread" :selected="thread.id === selectedId" :disabled="!!action || checking"
              :busy="busy || !!pinning || !!action || checking" :waiting="pinning === thread.id"
              :running="isThreadRunning(thread)"
              :unread="!!(thread.id === selectedId && currentActivity ? currentActivity.unreadReply : thread.unreadReply)"
              :subtitle="thread.project ? projectLabel(thread.project) : undefined"
              @select="selectOpened(thread.id)" @toggle-pin="togglePin(thread)">
            <template #device><time v-if="thread.updatedAt">{{ localDate(thread.updatedAt) }}</time></template>
          </PinnedThreadRow>
          <div v-else v-for="thread in group.rows" :key="thread.id" class="phone-row" :data-thread-id="thread.id">
            <button class="phone-thread" type="button"
              :aria-current="thread.id === selectedId ? 'true' : undefined" :disabled="!!action || checking" @click="selectOpened(thread.id)">
              <LoaderCircle v-if="isThreadRunning(thread)" class="phone-running phone-spin" :size="16" aria-label="处理中" />
              <span v-else-if="group.name === '未读回复'" class="phone-unread" aria-hidden="true"></span>
              <Pin v-else-if="thread.pinned" :size="16" aria-hidden="true" /><MessageSquare v-else :size="16" aria-hidden="true" />
              <span class="phone-thread-copy">
                <strong>{{ titleOf(thread) }}</strong>
                <small v-if="thread.project">{{ projectLabel(thread.project) }}</small>
              </span>
              <time v-if="thread.updatedAt">{{ localDate(thread.updatedAt) }}</time>
            </button>
            <PinButton :thread="thread" :busy="busy || !!pinning || !!action || checking" :waiting="pinning === thread.id" @toggle="togglePin(thread)" />
          </div>
          <button v-if="group.name === '已置顶' && group.rows.length > 5" type="button" class="phone-more" @click="showPins = !showPins">
            {{ showPins ? '收起置顶' : '查看全部 ' + group.rows.length + ' 条置顶' }}
          </button>
        </section>
        <button v-if="shared&&listCursor" type="button" class="phone-more" :disabled="busy||loadingListPage" @click="loadNextPage">加载更多会话</button>
      </nav>
      <PhoneAccount ref="accountPanel" :last-send="lastSend" :api="api" :visible="settingsVisible" :thread="selectedId" :host="hostAlias || host"
        :model="currentModel?.displayName || pickedModel" :can-switch="canSwitchModel" :disabled="busy || !!action" @model="openModelPicker"
        :shared="shared" :push-scope="shared ? scope : undefined" :push-generation="direct && !remoteShared ? generation : undefined" />
    </aside>

    <main class="phone-main" :aria-label="selected ? titleOf(selected) : undefined" :inert="isNarrow && drawerOpen">
      <PhoneNew v-if="creating" :shared="shared" :can-choose-access="canChooseAccess" ref="newPage" :key="newDraft.id" :sources="newDraft.sources" :group-key="newDraft.groupKey" :api="api" :models="models" :models-loading="modelsLoading" :previous="previousId" :busy="busy"
        :store="newDraft.store" :restore="newDraft.restore" :new-id="requestClientId" :direct="direct" :attachments="attachmentsFor(newDraft.id)"
        :notice="newNotice" @open="created" />
      <div v-else-if="!selectedId" class="phone-empty">
        <MessageSquare :size="28" aria-hidden="true" />
        <p>选择会话，继续在浏览器中工作。</p>
        <button v-if="!drawerOpen" class="phone-secondary phone-menu" type="button" @click="toggleDrawer">打开最近会话</button>
      </div>
      <template v-else>
        <div ref="timeline" class="phone-timeline" tabindex="0" aria-label="会话消息" @click.capture="openConversationLink" @scroll.passive="updateFollow"
          @touchstart.passive="chrome.onTouchStart" @touchmove.passive="chrome.onTouchMove"
          @touchend.passive="chrome.onTouchEnd" @touchcancel.passive="chrome.onTouchCancel"
          @wheel.passive="chrome.onWheel" @click="chrome.onTimelineClick">
          <div class="phone-transcript" :class="{ 'shared-chat': shared }">
            <div v-if="earlierOrigin" class="phone-note">
              <p role="status">{{ olderError || '原消息可能在更早的记录中。' }}</p>
              <button type="button" class="phone-secondary" :disabled="busy || loadingOlder" @click="continueOrigin">
                {{ loadingOlder ? '正在读取…' : olderError ? '重试查找原消息' : '继续查找原消息' }}
              </button>
            </div>
            <button v-else-if="shared&&detail?.nextCursor" class="phone-secondary" :disabled="busy||loadingOlder" @click="loadOlder">
              {{ loadingOlder ? '正在读取…' : olderError || '加载更早的消息' }}
            </button>
            <article v-if="firstMessage && !renderedTurns.length && !liveRequests.length" class="phone-message phone-message--user phone-local" aria-label="你的消息">
              <div class="phone-user-bubble phone-echo">{{ firstMessage }}</div>
              <span class="phone-byline" role="status">已发送，等待回复…</span>
            </article>
            <div v-else-if="loading && !detail && !cachedTurns.length" class="phone-empty">
              <span class="launch-spinner" aria-hidden="true"></span><p role="status">正在读取会话…</p>
            </div>
            <div v-else-if="!detail && syncError" class="phone-empty">
              <p>暂时无法打开这段会话。</p>
              <button class="phone-secondary" type="button" :disabled="checking" @click="checkSync">重新同步</button>
            </div>
            <div v-else-if="detail && !detail.turns.length && !pending && !liveRequests.length" class="phone-empty">
              <MessageSquare :size="25" aria-hidden="true" /><p>这段会话还没有可见消息。</p>
            </div>
            <section v-for="{ turn, visibleItems, result, hasProcess, collapsed, compactTools, footerAnswer, finished } in transcriptRows" :key="turn.id" class="phone-turn" :data-turn-id="turn.id">
              <ChangePreview v-if="!collapsed && turn.id !== pendingReviewId && editsAt(turn,null)" :edits="editsAt(turn,null)!" />
              <template v-for="item in visibleItems" :key="item.id">
              <PictureGallery>
              <article v-if="!shared || item.text || !item.questions?.length || item.questions.some(q => !replies.get(q.key)?.has(q.title)) || item.images?.length || item.files?.length || item.missingImages" class="phone-message" :data-message="item.id"
                :data-handoff-origin="isOriginMessage(turn, item) ? '' : undefined"
                :tabindex="isOriginMessage(turn, item) ? -1 : undefined"
                :data-unread-reply="unreadTarget?.turnId === turn.id && unreadTarget?.itemId === item.id ? '' : undefined"
                :class="['phone-message--' + item.kind, { 'phone-streaming': activeMessage?.id === item.id }]">
                <p v-if="item.automation" class="phone-byline">自动化提醒</p>
                <p v-else-if="!shared && item.kind === 'progress' && (!item.text || item.questions?.length)" class="phone-byline">进度</p>
                <span v-else-if="item.kind === 'user' || item.kind === 'answer'" class="sr-only">{{ item.kind === 'user' ? '你' : 'Codex' }}</span>
                <dl v-if="item.replies?.length" class="phone-user-bubble question-replies">
                  <template v-for="(reply, index) in item.replies" :key="index">
                    <dt>{{ reply.question }}</dt><dd>{{ reply.answer }}</dd>
                  </template>
                </dl>
                <details v-else-if="!shared && item.kind === 'progress' && item.text && !item.questions?.length" class="phone-progress-note" :open="turn.id === activeId">
                  <summary><ChevronRight :size="14" />进度<span>{{ item.text.slice(0, 72) }}</span></summary>
                  <MessageBody :text="item.text" :pictures="direct ? item.assistantPreviews : undefined"
                    :thread-id="selectedId" :shared="shared" :generation="props.generation" />
                </details>
                <MessageBody v-else-if="item.text" :class="{ 'phone-user-bubble': item.kind === 'user' }"
                  :text="item.text" :compact="item.kind === 'user'"
                  :open-file="item.kind === 'answer' && !item.automation ? openFile : undefined"
                  :actions="settingsAllowed && turn.id === detail?.turns.at(-1)?.id && suggestion?.itemId === item.id ? suggestion.actions : undefined"
                  @agree="agree(turn.id, item.id, $event)"
                  :pictures="direct && !foreignPin && item.kind !== 'user' ? item.assistantPreviews : undefined"
                  :thread-id="selectedId" :shared="shared" :generation="props.generation" />
                <PhoneQuestions v-if="item.questions?.length" :hide-answered="shared" :questions="item.questions" :replies="replies"
                  :current="!limitedPin && turn.id === detail?.turns.at(-1)?.id && turn.items.at(-1)?.id === item.id && !liveRequests.length"
                  :disabled="!writeAllowed" @submit="submitChoices(turn.id, item.id, $event)" />
                <p v-if="shared && item.missingImages" class="phone-byline">有 {{ item.missingImages }} 张粘贴图片已失效或无法读取</p>
                <ChatImages v-if="direct && !limitedPin && item.images?.length" :thread-id="selectedId" :scope="scope" :shared-generation="shared ? generation : undefined" :images="item.images" />
                <component v-if="showMessageEdit(turn, item) || (shared && item.kind === 'answer' && item.text && !item.questions?.length) || (hermesAllowed && handoffText(item))"
                  :is="shared && item.kind === 'answer' ? AnswerActions : 'div'"
                  :text="shared && item.kind === 'answer' ? item.text : undefined"
                  :class="{ 'message-actions': !shared || item.kind !== 'answer' }">
                  <EditLastMessage v-if="showMessageEdit(turn, item)"
                    :text="item.text" :disabled="!settingsAllowed || !!draft || !!attachments.state.items.length"
                    @resend="resend(turn, item.id, $event)" />
                  <CopyAnswer v-if="!shared && item.kind === 'answer' && item !== footerAnswer" :text="item.text" />
                  <details v-if="(item === result && hasProcess) || (hermesAllowed && handoffText(item))" class="message-action-menu"
                    @keydown.esc.stop="dismissActions($event.currentTarget as HTMLDetailsElement)" @focusout="closeActions">
                    <summary aria-label="更多操作" title="更多操作" @pointerdown="captureActionSelection" @mousedown.prevent @click="focusActionSummary">
                      <Ellipsis :size="16" aria-hidden="true" />
                    </summary>
                    <div class="message-action-options">
                      <button v-if="item === result && hasProcess" type="button" @click="toggleProcess(turn.id, $event)">
                        {{ collapsed ? '查看执行过程' : '收起执行过程' }}
                      </button>
                      <button v-if="hermesAllowed && handoffText(item)" type="button" class="hermes-handoff-trigger"
                        :aria-label="handoffLabel" @mousedown.prevent @click.stop="previewHandoff($event, turn, item)">
                        <Forward :size="15" aria-hidden="true" />{{ handoffLabel }}
                      </button>
                    </div>
                  </details>
                </component>
                <CopyAnswer v-else-if="!shared && item.kind === 'answer' && item.text && item !== footerAnswer" :text="item.text" />
                <ul v-if="item.files?.length" class="sent-files" aria-label="已发文件"
                  :class="{ 'sent-files--pictures': direct && item.files.some((_, index) => item.uploadPreviews?.[index]) }">
                  <template v-for="(file, index) in item.files" :key="index">
                    <SentPicture v-if="direct && !foreignPin && item.uploadPreviews?.[index]"
                      :key="selectedId + ':' + props.generation + ':' + item.uploadPreviews[index]"
                      :thread-id="selectedId" :shared="shared" :generation="props.generation" :token="item.uploadPreviews[index]" :name="file" />
                    <SentDiff v-else-if="direct && !foreignPin && item.diffPreviews?.[index]"
                      :key="selectedId + ':' + props.generation + ':' + item.diffPreviews[index]"
                      :thread-id="selectedId" :shared="shared" :generation="props.generation" :token="item.diffPreviews[index]" :name="file" />
                    <li v-else class="sent-file"><FileText :size="15" />{{ file }}</li>
                  </template>
                </ul>
                <HandoffRecords v-if="handoffGroups.byMessage.has(item)" :key="selectedId" :rows="handoffGroups.byMessage.get(item)!" :leave-error="handoffLeaveError" />
              </article>
              </PictureGallery>
              <ChangePreview v-if="!collapsed && turn.id !== pendingReviewId && editsAt(turn,item.id)" :edits="editsAt(turn,item.id)!" />
              </template>
              <SharedSteps v-if="shared && turn.steps?.length" :steps="turn.steps" :active="turn.id === activeId" />
              <div v-if="compactTools" class="phone-turn-tools">
                <ToolActivity :activity="compactTools" />
                <p v-if="finished" class="phone-finished"><Check :size="14" /> 已完成</p>
                <CopyAnswer v-if="footerAnswer" :text="footerAnswer.text" compact />
              </div>
              <ToolActivity v-else-if="!shared && turn.activity?.total && !(desktop && turn.id === activeId)" :activity="turn.activity" />
              <TaskReview v-if="!desktop && !shared && detail?.review?.turnId===turn.id && latestTurn?.id===turn.id" :key="turn.id"
                :review="detail.review" :turn="turn" :disabled="!settingsAllowed"
                :unconfirmed="pending?.reviewOf===turn.id" :model-value="reviewDraft" @update:model-value="saveReviewDraft"
                @accept="decideReview" @return="decideReview" />
              <p v-else-if="finished && !compactTools" class="phone-finished">
                <Check :size="14" /> 已完成
              </p>
              <p v-else-if="statusLabels[turn.status.toLowerCase()]" class="phone-turn-status">{{ statusLabels[turn.status.toLowerCase()] }}</p>
            </section>

            <HandoffRecords v-if="handoffGroups.other.length" :key="'history-' + selectedId" :rows="handoffGroups.other" :leave-error="handoffLeaveError" legacy />
            <HermesHandoff v-if="localThread" ref="handoffPanel" :key="selectedId" :capture="captureHandoff" />
            <article v-if="pending" class="phone-message phone-message--user phone-local" aria-label="你的消息">
              <div class="phone-user-bubble phone-echo">{{ [pending.draft, ...(pending.attachmentNames ?? [])].filter(Boolean).join('\n') }}</div>
              <span class="phone-byline" role="status">{{ pendingStatus }}</span>
            </article>
            <PhoneActivity v-if="activeId" :key="activeId" :activity="desktop || shared ? latestTurn?.activity : activity?.turn === activeId ? activity : undefined" :started="observedAt" :updates="shared ? 0 : progressCount"
              :connected="(shared ? !busy : connected) && !syncError" :polling="shared" :inline-summary="shared && latestTurn?.id === activeId && !!latestTurn.steps?.length" :waiting="!!liveRequests.length || !!detail?.waitingStatus" :stopping="action === 'interrupt'"
              :effort="detail?.settings?.reasoningEffort" :latest="activeMessage" />
            <section v-if="!shared && detail?.collaboration && !liveRequests.some(r => r.collaboration)" class="phone-requests" aria-label="Mac 协作">
              <details class="phone-request mac-result" :key="detail.collaboration.taskId">
                <summary role="status">Mac 协作 · {{ detail.collaboration.device }} · {{ detail.collaboration.state }}</summary>
                <template v-if="detail.collaboration.report">
                  <h2>{{ macVerificationOutcomes[detail.collaboration.report.outcome] }}</h2>
                  <p>以下为 Mac 助手自述，Safari 实测情况需另行核对。</p>
                  <dl>
                    <dt>验证环境</dt>
                    <dd>{{ detail.collaboration.report.environment }}</dd>
                    <dt>操作步骤</dt>
                    <dd>{{ detail.collaboration.report.steps }}</dd>
                    <dt>观察证据</dt>
                    <dd>{{ detail.collaboration.report.evidence }}</dd>
                    <dt>未验证事项</dt>
                    <dd>{{ detail.collaboration.report.unverified }}</dd>
                  </dl>
                </template>
                <div class="mac-source">
                  <p>{{ detail.collaboration.project }} · {{ detail.collaboration.revision }}</p>
                  <p>任务编号 {{ detail.collaboration.taskId }}</p>
                  <p v-if="detail.collaboration.child">Mac 会话 {{ detail.collaboration.child }}</p>
                </div>
              </details>
            </section>
            <section v-if="liveRequests.length" ref="requestList" class="phone-requests" aria-label="待处理请求">
              <article v-for="request in liveRequests" :key="request.id" class="phone-request"
                tabindex="-1" :data-request-id="request.id" :aria-label="request.title">
                <p class="phone-request-type">{{ request.collaboration ? '跨设备协作' : request.kind === 'approval' ? '需要审批' : '需要回答' }}</p>
                <h2>{{ request.title }}</h2>
                <p v-if="request.attentionAccess==='view'" class="phone-request-type">仅查看，请在有控制权的直连页面处理。</p>
                <p v-else-if="request.attentionAccess==='origin'" class="phone-request-type">仅发起协作的浏览器可批准。这里仍可拒绝。</p>
                <p v-if="request.kind === 'approval'" style="white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: plaintext">{{ request.detail }}</p>
                <MessageBody v-else-if="request.detail" :text="request.detail" />
                <p v-if="request.desktopOnly">请在电脑上的 Codex 中处理。</p>
                <template v-else-if="request.kind === 'approval'">
                  <div class="phone-request-actions">
                    <button v-if="request.elicitation" class="phone-secondary" type="button" :disabled="!mayRespond(request,false)" @click="respond(request, false, false, true)">取消</button>
                    <button v-if="!request.elicitation || !request.cancelOnly" class="phone-secondary" type="button" :disabled="!mayRespond(request,false)" @click="respond(request, false)">{{ request.cancelOnly ? '取消执行' : '拒绝' }}</button>
                    <button v-if="direct && request.canAcceptForSession" class="phone-secondary" type="button" :disabled="!mayRespond(request)" @click="respond(request, true, true)">本次会话允许</button>
                    <button v-if="request.canAccept !== false" class="phone-primary" type="button" :disabled="!mayRespond(request)" @click="respond(request, true)">{{ request.collaboration ? '允许本次协作' : request.elicitation ? '允许本次' : '批准' }}</button>
                  </div>
                </template>
                <form v-else class="phone-answer" @submit.prevent="respond(request, true)">
                  <fieldset v-for="question in request.questions ?? []" :key="question.id" :disabled="!mayRespond(request)">
                    <legend>{{ question.question }}</legend>
                    <template v-if="question.options?.length">
                      <label v-for="option in question.options" :key="option.label" class="phone-answer-option">
                        <input type="radio" :name="answerKey(request, question)" :value="option.label"
                          :checked="!customAnswers.has(answerKey(request, question)) && answers[answerKey(request, question)] === option.label"
                          @click="chooseAnswer(request, question, option.label)" />
                        <span>{{ option.label }}<small v-if="option.description">{{ option.description }}</small></span>
                      </label>
                    </template>
                    <textarea v-if="question.other && question.options?.length"
                      :value="customAnswers.has(answerKey(request, question)) ? answers[answerKey(request, question)] : ''"
                      :aria-label="'其他回答，' + question.question" rows="2" placeholder="或填写其他回答"
                      @input="customAnswers.add(answerKey(request, question)); answers[answerKey(request, question)] = ($event.target as HTMLTextAreaElement).value"></textarea>
                    <textarea v-else-if="!question.options?.length" v-model="answers[answerKey(request, question)]" rows="2" placeholder="填写你的回答"
                      :aria-label="question.question"></textarea>
                  </fieldset>
                  <div v-if="manualAnswer(request)" class="phone-request-actions">
                    <button class="phone-primary" type="submit" :disabled="!mayRespond(request) || !hasAnswers(request)">提交回答</button>
                  </div>
                </form>
              </article>
            </section>
          </div>
          <JumpToLatest :key="selectedId" :composer-visible="mobileThread && !immersive && !readOnlyPin"
            :message="renderedTurns.at(-1)?.items.at(-1)?.id" @follow="follow" />
        </div>

        <div ref="composerRegion" class="phone-composer-region" :inert="immersive">
          <div v-if="readOnlyPin" class="phone-composer-wrap">
            <p class="phone-note" role="status">{{ syncError || blocked || (loading ? '正在核对共享置顶会话…' : '其他账号的置顶会话仅供查看。') }}</p>
          </div>
          <div v-else class="phone-composer-wrap">
            <WaitingNotice v-if="!syncError && !answerHolds.length" :status="detail?.waitingStatus"
              :approval="liveRequests.some(r=>r.kind==='approval' && !r.collaboration)"
              :question="liveRequests.some(r=>r.kind==='question')" :busy="busy || checking || !!action" @refresh="checkRequests" />
            <div v-if="requestNotice || (answerHolds.length && action!=='answer') || expiredJump"
              class="phone-notice phone-request-check" role="status">
              <span v-if="requestNotice">{{ requestNotice }}</span>
              <span v-else-if="answerHolds.some(h=>!h.accepted)">答复回执未确认。请核对原会话，勿重复提交。</span>
              <span v-else-if="answerHolds.length">答复已受理，等待会话同步。</span>
              <span v-else>请核对当前请求后再处理。</span>
              <button type="button" class="phone-secondary" :disabled="busy || checking || !!action" @click="checkRequests">核对请求</button>
            </div>
            <div v-if="shared && detail?.queueNotice && !syncError && !blocked" class="phone-note" role="status">{{ detail.queueNotice }}</div>
            <div v-if="syncError || blockedNotice || (uncertain && !pending) || actionError || modelsError || desktopTooLong" class="phone-notice" role="status">
              <p v-if="syncError">{{ syncError }} 草稿已保留。</p>
              <p v-if="blockedNotice">{{ blockedNotice }}</p>
              <p v-if="desktopTooLong">桌面消息最多 16000 字，请缩短后再发送。</p>
              <p v-if="uncertain && !pending">当前操作结果待核对。会话同步后再继续。</p>
              <p v-if="actionError">{{ actionError }}</p>
              <p v-if="modelsError">{{ modelsError }}</p>
            </div>
            <div v-if="desktop || action === 'desktop'" class="phone-thread-desktop" role="status">
              <Monitor :size="17" aria-hidden="true" />
              <span v-if="desktopSending && desktop?.phase === 'waiting'">桌面模式</span>
              <span v-else><strong v-if="reclaimWaiting">尚未接回。</strong>{{ desktop?.message || (desktop ? '正在核对桌面状态…' : '正在请求桌面打开此会话…') }}</span>
              <button v-if="desktop && desktopSupported" type="button" class="phone-secondary" :disabled="!canReclaim"
                @click="perform('reclaim', {})">{{ reclaimBusy ? '核对中…' : '核对并接回' }}</button>
            </div>
            <div v-if="pending?.queued" class="phone-byline" role="status">消息已入队，等待桌面处理。请勿重复发送。</div>
            <div v-else-if="pending && !action && !desktopSending && (!pending.accepted || (shared ? echoDelayed : slowSend))" class="phone-byline" role="status">
              <span>{{ pendingHint }}</span>
              <button v-if="!uncertain" class="phone-secondary" type="button"
                :disabled="checking" @click="clearPendingAfterCheck">已核对会话，恢复操作</button>
            </div>
            <div v-if="returnedResult" class="phone-note" role="status">
              Hermes 结果尚未发送。请先处理原会话中的草稿、附件或待办，待会话可用后填入。
              <button type="button" class="phone-secondary" :disabled="!canInsertResult" @click="insertResult">填入结果</button>
              <button type="button" class="phone-secondary" @click="returnedResult = undefined">取消回传</button>
            </div>
            <div v-if="showMacVerificationTemplate" class="mac-template">
              <button type="button" aria-describedby="mac-verification-template-help"
                :disabled="hasMacVerificationTemplate" @click="appendMacVerificationTemplate">Mac 验证模板</button>
              <span id="mac-verification-template-help">仅填入草稿，由主模型决定是否调用</span>
            </div>
            <form class="phone-composer workspace-composer" @submit.prevent="send(); dismissKeyboard($event)">
              <label v-if="!shared && detail?.reviewSupported && !desktop && !activeId && (hasContent || needsReview)" class="phone-review-option">
                <input v-model="needsReview" type="checkbox" :disabled="!settingsAllowed" />完成后验收
              </label>
              <OwnerAttachments :direct="direct && !desktop && !limitedPin" :key="selectedId" :thread-id="selectedId" :draft="attachments"
                :disabled="limitedPin || !writeAllowed || !!liveRequests.length">
                <textarea :value="draft" :placeholder="composerHint" aria-label="会话草稿" rows="2"
                  v-on="sendKeys" @input="rememberDraft(($event.target as HTMLTextAreaElement).value)"></textarea>
              </OwnerAttachments>
              <small v-if="shared && !limitedPin && detail && !detail.settings?.version && !activeId && !blocked" class="phone-note">暂未获取会话设置，可继续编辑草稿。请刷新会话后再调整设置。</small>
              <small v-if="nextSettings" class="phone-note" role="status">
                <span v-if="nextSettings.changes.access">{{ accessLabel(nextSettings.changes.access) }} · </span>
                <span v-if="nextSettings.changes.approval">{{ approvalLabel(nextSettings.changes.approval) }} · </span>
                下轮生效，本轮追加沿用当前设置。
                <button type="button" :disabled="!!action" @click="settingsByThread.delete(selectedId)">取消预选</button>
              </small>
              <div class="phone-tools">
                <div v-if="!limitedPin" class="phone-model-options">
                  <QuickSwitch v-if="!isNarrow || !drawerOpen" :items="threads" :current="selectedId"
                    :unread-rows="unreadRows" :unread-count="unreadCount"
                    :ready="!!detail" :disabled="busy || !!action || checking || !!listError"
                    :open-request="openRequest" :open-review="openReview" @select="selectOpened" />
                  <PhonePicker :models="models" :model="pickedModel"
                    :permissions="permissions" @opening-permissions="permissionSnapshot = permissionKey" @permissions="savePermissions"
                    :effort="pickedEffort" :disabled="!modelAllowed"
                    has-model-action @model="changeModel" @effort="changeEffort">
                    <template #model-action="{ close }">
                      <button type="button" class="phone-handoff" @click="close(); openProviders()">
                        <Settings2 :size="18" aria-hidden="true" />管理模型与供应商
                      </button>
                      <button v-if="desktopSupported && detail?.turns.length" type="button" class="phone-handoff"
                        :disabled="!canHandoff" @click="close(); perform('desktop', {})">
                        <Monitor :size="18" aria-hidden="true" />
                        <span>将此会话交给桌面<small>{{ detail?.desktopIneligible ? '无法确认此会话由当前账号创建，请继续在 Web 中使用。' : canHandoff ? '用于原生 Computer Use。其他会话仍由 Web 主控，草稿不会自动发送。' : '请先移除附件或等待当前操作结束。' }}</small></span>
                      </button>
                    </template>
                  </PhonePicker>
                  <ContextUsage :key="selectedId" :used="detail?.contextUsage?.used" :size="detail?.contextUsage?.size" />
                </div>
                <button v-if="activeId && !desktop && !limitedPin" class="phone-stop phone-icon" type="button" aria-label="停止当前轮次"
                  title="停止当前轮次" :disabled="!writeAllowed" @click="perform('interrupt', { turnId: activeId })">
                  <Square :size="15" aria-hidden="true" />
                </button>
                <ResumeButton v-if="showResume" class="phone-send" :disabled="!canResume" :busy="action === 'resume'" @click="resume" />
                <button v-else class="phone-send" type="submit" @mousedown.prevent :aria-label="sendLabel" :title="sendLabel" :disabled="!canSend">
                  <LoaderCircle v-if="desktopSending || pending?.accepted" :size="19" class="phone-spin" aria-hidden="true" />
                  <ArrowUp v-else :size="20" aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>
        </div>
      </template>
      <FloatingLinkPreview v-if="selectedId && !creating" :key="selectedId" :source="timeline" :hidden="drawerOpen" />
    </main>
  </div>
</template>

<style scoped src="./codex-workspace.css"></style>
<style scoped>
.phone-message[data-handoff-origin] {
  outline: 2px solid var(--muted);
  outline-offset: 4px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--ink) 7%, transparent);
}
</style>
