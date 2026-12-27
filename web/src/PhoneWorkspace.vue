<script setup lang="ts">
import PlatformMenu from './PlatformMenu.vue'
import { useProjectPreview } from './projectPreview'
import { composerKeys, useSlowSend } from './composer'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Check, ChevronRight, Folder, Plus, ArrowDown, ArrowUp, SquarePen, Pin, FileText, Globe, History, LoaderCircle, Menu,
  MessageSquare, Monitor, RefreshCw, Search, Square, X,
} from 'lucide-vue-next'
import AgreeButton from './AgreeButton.vue'
import ConfirmReply from './ConfirmReply.vue'
import { needsConfirmation, suggestionFor } from './suggestion'
import PhoneQuestions from './PhoneQuestions.vue'
import ToolActivity from './ToolActivity.vue'
import PhoneActivity from './PhoneActivity.vue'
import PhoneNew from './PhoneNew.vue'
import OwnerAttachments from './OwnerAttachments.vue'
import { useOwnerAttachments } from './useOwnerAttachments'
import PhoneAccount from './PhoneAccount.vue'
import PhonePicker from './PhonePicker.vue'
import QuickSwitch from './QuickSwitch.vue'
import ChangePreview from './ChangePreview.vue'
import { activate } from './recent'
import PinButton from './PinButton.vue'
import { useImmersiveConversation } from './immersive'
import { mergeLive, usePhoneLive } from './phoneLive'
import ChatImages from './ChatImages.vue'
import MessageBody from './MessageBody.vue'
import { projectLabel, questionReplies, titleOf, type Thread, type ThreadSettings, type Turn } from './thread'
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
  kind: 'approval' | 'question'
  title: string
  detail: string
  questions?: Question[]
}
type Detail = {
  turns: Turn[]
  settings: ThreadSettings
  activeId: string | null
  requests: PhoneRequest[]
  blocked?: string
  uncertain?: boolean
}
type Pending = { clientId: string; draft: string; card?: boolean; cleared?: boolean; accepted?: boolean; attachmentNames?: string[] }
type Action = 'settings' | 'send' | 'steer' | 'interrupt' | 'answer'

const props = defineProps<{
  base?: string
  generation: string
  host: string
  scope: string
  api: (path: string, body?: Record<string, unknown>) => Promise<any>
  initialId?: string
  initialNew?: boolean
  busy: boolean
}>()
const emit = defineEmits<{ release: [id?: string]; selected: [id: string]; refresh: [] }>()

function storageKey(name: string, id = '') {
  return ['mobidesk', 'phone', props.host, props.scope, name, id].map(encodeURIComponent).join(':')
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

const threads = ref<Thread[]>([])
const models = ref<Model[]>([])
const quickTarget = activate('codex', props.scope)
const creating = ref(!quickTarget && (!!props.initialNew || (!props.initialId && restore('writing') === 'new')))
const selectedId = ref(creating.value ? '' : quickTarget || props.initialId || restore('selected'))
const previousId = ref(restore('previous'))
const query = ref('')
const drawerOpen = ref(!selectedId.value && !creating.value)
const detail = ref<Detail>()
const draft = ref(restore('draft', selectedId.value))
const direct = !props.base || props.base === '/api/owner'
const attachmentsFor = useOwnerAttachments()
const attachments = computed(() => attachmentsFor(selectedId.value))
const hasContent = computed(() => !!draft.value.trim() || attachments.value.state.items.length > 0)
const pending = ref(resumePending(selectedId.value))
const sendKeys = composerKeys()
const slowSend = useSlowSend(() => pending.value?.clientId)
const lastSend = ref<{ total: number; relay?: number; first?: number }>()
let firstOutput: { thread: string; turn: string; start: number } | undefined
const action = ref<Action>()
const answers = ref<Record<string, string>>({})
const listLoading = ref(true)
const loading = ref(Boolean(selectedId.value))
const syncError = ref('')
const listError = ref('')
const modelsError = ref('')
const actionError = ref('')
const checking = ref(false)
const followLatest = ref(true)
const viewportHeight = ref<number>()
const timeline = ref<HTMLElement>()
const requestList = ref<HTMLElement>()
const menuButton = ref<HTMLButtonElement>()
const navigationTitle = ref<HTMLElement>()
const narrow = window.matchMedia('(max-width: 700px)')
const isNarrow = ref(narrow.matches)

let destroyed = false
let detailRead = 0
let detailInFlight: { id: string; read: number; result: Promise<boolean> } | undefined
let listInFlight = false
let listRevision = 0
const pinning = ref('')
const pinError = ref('')
let modelsInFlight = false
let timer: number | undefined
let pollCount = 0

const selected = computed(() => threads.value.find(thread => thread.id === selectedId.value))
const visibleThreads = computed(() => {
  const term = query.value.trim().toLocaleLowerCase()
  return threads.value.filter(thread => `${thread.title} ${thread.project}`.toLocaleLowerCase().includes(term))
})
const projects = computed(() => {
  const grouped = new Map<string, { key: string; name: string; rows: Thread[]; total: number }>()
  const matches = new Set(visibleThreads.value)
  for (const row of threads.value) {
    if (!row.project || !row.projectKey) continue
    const key = row.projectKey
    if (!grouped.has(key)) grouped.set(key, { key, name: projectLabel(row.project), rows: [], total: 0 })
    const group = grouped.get(key)!
    group.total++
    if (matches.has(row)) group.rows.push(row)
  }
  return [...grouped.values()].filter(group => group.rows.length)
    .sort((a, b) => Math.max(...b.rows.map(t => t.updatedAt)) - Math.max(...a.rows.map(t => t.updatedAt)))
})
const expanded = ref(new Set(restore('expanded-projects').split(',').filter(Boolean)))
const projectPreview = useProjectPreview()
const showAll = ref(false)
const showPins = ref(false)
const projectRows = computed(() => {
  const searching = !!query.value.trim()
  const groups = searching || showAll.value ? projects.value : projects.value.slice(0, 5)
  return groups.map(group => ({
    ...group,
    preview: projectPreview.preview(group.key, group.rows, selectedId.value, searching),
  }))
})
function toggleProject(key: string) {
  if (!expanded.value.delete(key)) expanded.value.add(key)
  store('expanded-projects', [...expanded.value].join(','))
}
const projectTarget = ref<string[]>([])
function newInProject(rows: Thread[]) {
  if (action.value || checking.value || props.busy || restore('new-pending')) return
  const keys = new Set(rows.map(t => t.projectKey))
  projectTarget.value = threads.value.filter(t => keys.has(t.projectKey)).map(t => t.id)
  composeNew()
}
const groups = computed(() => [
  { name: '已置顶', rows: visibleThreads.value.filter(t => t.pinned) },
  { name: '项目', rows: [] as Thread[] },
  { name: '最近会话', rows: visibleThreads.value.filter(t => !t.pinned) },
].filter(group => group.name === '项目' ? projects.value.length : group.rows.length))
const replies = computed(() => questionReplies(detail.value?.turns ?? []))
const activeId = computed(() => detail.value?.activeId ?? null)
const liveRequests = computed(() => detail.value?.requests ?? [])
const blocked = computed(() => detail.value?.blocked?.trim() ?? '')
const uncertain = computed(() => Boolean(detail.value?.uncertain))
const awaitingEcho = computed(() => !!pending.value && !actionError.value && (!!action.value || !!pending.value.accepted))
const writeAllowed = computed(() =>
  Boolean(detail.value && !loading.value && !syncError.value && !blocked.value && !uncertain.value &&
    !pending.value && !props.busy && !action.value && !checking.value))
const settingsAllowed = computed(() => writeAllowed.value && !activeId.value && !liveRequests.value.length)
const currentModel = computed(() => models.value.find(model => model.id === detail.value?.settings?.model))
const composerHint = computed(() => activeId.value ? '追加给当前轮次…' : '给 Codex 发消息…')
const syncLabel = computed(() => {
  if (syncError.value) return '连接中断'
  if (awaitingEcho.value) {
    return connected.value ? '实时连接' : '同步中'
  }
  if (!detail.value || checking.value) return '正在同步'
  if (uncertain.value) return '待核对'
  if (liveRequests.value.length) return '等待你处理'
  if (activeId.value) return connected.value ? '实时连接' : '同步中'
  return '已同步'
})
const phoneTop = ref<HTMLElement>()
const composerRegion = ref<HTMLElement>()

const mobileThread = computed(() => isNarrow.value && !!selectedId.value && !drawerOpen.value)
const chrome = useImmersiveConversation({
  active: mobileThread, blocked: computed(() => props.busy || !!action.value || checking.value),
  timeline, header: phoneTop, footer: composerRegion,
})
const { immersive } = chrome
const streamThread = computed(() => props.busy ? '' : selectedId.value)
const { connected, message, activity } = usePhoneLive(streamThread, props.generation, async initial => {
  const id = selectedId.value
  if (initial && detailInFlight?.id === id) return
  const previous = detailInFlight
  if (previous?.id === id) await previous.result
  if (!destroyed && !props.busy && id === selectedId.value) await readDetail()
},props.base)
const renderedTurns = computed(() => mergeLive(detail.value?.turns ?? [],
  activeId.value === message.value?.turn ? message.value : undefined))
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
function threadTitle(id: string) {
  const thread = threads.value.find(item => item.id === id)
  return thread ? titleOf(thread) : '上次会话'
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
function holdPending(value: Pending | null) {
  pending.value = value
  store('pending', value ? JSON.stringify(value) : '', selectedId.value)
}

function submitChoices(itemId: string, choices: { index: number; answer: string }[]) {
  if (!writeAllowed.value || liveRequests.value.length || !choices.length) return
  const item = detail.value?.turns.at(-1)?.items.find(entry => entry.id === itemId)
  if (!item?.questions) return
  const rows = []
  for (const { index, answer } of choices) {
    const q = item.questions[index]
    if (!q || !answer.trim() || replies.value.get(q.key)?.has(q.title)) return
    rows.push({ questionItemId: JSON.stringify(['request_user_input_async', item.id, index]), question: q.title, answer })
  }
  const text = '<send_user_message_question_reply>\n' + JSON.stringify(rows) + '\n</send_user_message_question_reply>'
  if (text.length > 100000) { actionError.value = '回答过长，请缩短后提交。'; return }
  const submission = { clientId: requestClientId(), draft: rows.map(r => r.question + '\n' + r.answer).join('\n\n'), card: true }
  void perform(activeId.value ? 'steer' : 'send', { text, clientId: submission.clientId, turnId: activeId.value }, submission)
}

async function togglePin(thread: Thread) {
  if (pinning.value || checking.value || action.value || !thread.canPin) return
  pinning.value = thread.id
  pinError.value = ''
  try {
    const result = await props.api(threadPath(thread.id), { action: 'pin', pinned: !thread.pinned })
    if (result.state !== 'confirmed') throw Error('置顶状态待核对。')
  } catch (error) {
    pinError.value = readableError(error, '置顶状态未确认。')
  } finally {
    if (!destroyed) await readList(true)
    pinning.value = ''
  }
}
async function readList(force = false) {
  if (listInFlight && !force) return
  const revision = ++listRevision
  listInFlight = true
  try {
    const result = await props.api('/threads') as { threads: Thread[] }
    if (destroyed || revision !== listRevision) return
    threads.value = result.threads
    listError.value = ''
  } catch (error) {
    if (!destroyed && revision === listRevision) listError.value = readableError(error, '暂时无法读取最近会话。')
  } finally {
    if (revision === listRevision) {
      listLoading.value = false
      listInFlight = false
    }
  }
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
  }
}
function readDetail() {
  const id = selectedId.value
  if (!id) return Promise.resolve(false)
  if (detailInFlight?.id === id && detailInFlight.read === detailRead) return detailInFlight.result
  const read = ++detailRead
  const result = readThread(id, read)
  detailInFlight = { id, read, result }
  void result.finally(() => {
    if (detailInFlight?.read === read) detailInFlight = undefined
  })
  return result
}
async function readThread(id: string, read: number) {
  try {
    const result = await props.api(threadPath(id)) as Detail
    if (destroyed || read !== detailRead) return false
    const resume = !detail.value && !!restore('reading', id)
    detail.value = result
    syncError.value = ''
    const sent = pending.value
    if (sent && result.turns.some(turn => turn.items.some(item => item.clientId === sent.clientId))) {
      if (!sent.card && !sent.cleared && draft.value === sent.draft) rememberDraft('')
      if (sent.attachmentNames) attachmentsFor(id).clear()
      holdPending(null)
      actionError.value = ''
    }
    if (resume) await restoreReading(id)
    else if (followLatest.value) void scrollLatest()
    return true
  } catch (error) {
    if (!destroyed && read === detailRead) syncError.value = readableError(error, '无法同步会话。')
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
  void nextTick(() => navigationTitle.value?.focus())
}
let bookmarkTimer = 0
function topEdge(el: HTMLElement) {
  return el.getBoundingClientRect().top + (mobileThread.value && !immersive.value ? phoneTop.value?.offsetHeight ?? 0 : 0)
}
function saveReading() {
  window.clearTimeout(bookmarkTimer)
  const el = timeline.value
  if (!el || !detail.value || !selectedId.value || !el.clientHeight || (isNarrow.value && drawerOpen.value)) return
  if (followLatest.value) return store('reading', '', selectedId.value)
  const top = topEdge(el)
  const node = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(item => item.getBoundingClientRect().bottom > top)
  if (node) store('reading', JSON.stringify({ item: node.dataset.message, dy: node.getBoundingClientRect().top - top }), selectedId.value)
}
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
function composeNew() {
  if (action.value || checking.value || props.busy) return
  closeDrawer()
  if (selectedId.value) {
    previousId.value = selectedId.value
    store('previous', previousId.value)
  }
  ++detailRead
  chrome.reset()
  firstOutput = undefined
  selectedId.value = ''
  detail.value = undefined
  creating.value = true
  store('writing', 'new')
  emit('selected', '')
}
function created(id: string) {
  action.value = undefined
  select(id)
  void readList(true)
}
function select(id: string) {
  if (!id || action.value || checking.value) return
  if (id !== selectedId.value && !drawerOpen.value) saveReading()
  if (drawerOpen.value) closeDrawer()
  if (id === selectedId.value) return
  if (selectedId.value) {
    previousId.value = selectedId.value
    store('previous', previousId.value)
  }
  chrome.reset()
  creating.value = false
  store('writing', '')
  firstOutput = undefined
  selectedId.value = id
  emit('selected', id)
  store('selected', id)
  draft.value = restore('draft', id)
  pending.value = resumePending(id)
  answers.value = {}
  detail.value = undefined
  syncError.value = ''
  actionError.value = ''
  followLatest.value = true
  loading.value = true
  void readDetail()
}
async function scrollLatest() {
  await nextTick()
  if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight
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
function showRequests() {
  requestList.value?.scrollIntoView({ block: 'end' })
}
async function checkSync() {
  if (checking.value || action.value) return
  checking.value = true
  emit('refresh')
  try { await Promise.all([readList(), readModels(), readDetail()]) }
  finally { checking.value = false }
}
async function clearPendingAfterCheck() {
  if (!pending.value || checking.value || action.value) return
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

async function perform(kind: Action, payload: Record<string, unknown>, submission?: Pending) {
  if (!writeAllowed.value) return
  const id = selectedId.value
  const started = performance.now()
  const expectedTurnId = detail.value?.turns.at(-1)?.id ?? null
  action.value = kind
  actionError.value = ''
  if (submission) {
    firstOutput = undefined
    holdPending(submission)
    if (!submission.card && submission.draft === draft.value) rememberDraft('')
    follow()
  }
  ++detailRead
  try {
    const result = await props.api(threadPath(id), { action: kind, ...payload, expectedTurnId })
    if (destroyed) return
    if (submission) {
      if (result?.state === 'rejected' && submission.attachmentNames) {
        if (!draft.value) rememberDraft(submission.draft)
        holdPending(null)
        actionError.value = result.message || '消息未发送，草稿已保留。'
        return
      }
      if (result?.state !== 'accepted') throw new Error('没有收到提交回执。')
      if (submission.attachmentNames) attachmentsFor(id).clear()
      lastSend.value = { total: Math.round(performance.now() - started), relay: result.relayMs }
      if (kind === 'send' && result.turnId) {
        firstOutput = { thread: id, turn: result.turnId, start: started }
        checkOutput()
      }
      if (pending.value?.clientId === submission.clientId) holdPending({ ...submission, accepted: true })
    }
  } catch (error) {
    if (!destroyed && (!submission || pending.value?.clientId === submission.clientId)) {
      actionError.value = readableError(error, '操作未确认，请重新同步。')
      if (submission && !submission.card && !draft.value) {
        rememberDraft(submission.draft)
        holdPending({ ...submission, cleared: false })
      }
    }
  } finally {
    if (!destroyed) {
      await readDetail()
      action.value = undefined
    }
  }
}
const suggestion = computed(() => suggestionFor(detail.value?.turns.at(-1)))
function agree(turn: string, item: string, text: string) {
  if (!settingsAllowed.value || detail.value?.turns.at(-1)?.id !== turn || suggestion.value?.itemId !== item || !suggestion.value.actions.some(a => a.text === text)) return
  const submission = { clientId: requestClientId(), draft: text, card: true }
  void perform('send', { text: submission.draft, clientId: submission.clientId, turnId: null }, submission)
}
function send() {
  if (!writeAllowed.value || liveRequests.value.length || !hasContent.value || attachments.value.state.preparing) return
  const files = attachments.value.state.items.map(item => item.file)
  const submission = { clientId: requestClientId(), draft: draft.value, cleared: true,
    ...(files.length ? { attachmentNames: files.map(file => file.name) } : {}) }
  void perform(activeId.value ? 'steer' : 'send', {
    text: submission.draft, clientId: submission.clientId, turnId: activeId.value,
    ...(files.length ? { files } : {}),
  }, submission)
}
function changeModel(value: string) {
  const model = models.value.find(item => item.id === value)
  const previous = detail.value?.settings?.reasoningEffort
  if (!settingsAllowed.value || !model) return
  const effort = previous && model.efforts.includes(previous)
    ? previous : model.efforts.includes('medium') ? 'medium' : model.efforts[0]
  if (effort) void perform('settings', { model: model.id, effort })
}
function changeEffort(effort: string) {
  const model = currentModel.value
  if (settingsAllowed.value && model?.efforts.includes(effort)) void perform('settings', { model: model.id, effort })
}
function answerKey(request: PhoneRequest, question: Question) { return JSON.stringify([request.id, question.id]) }
function hasAnswers(request: PhoneRequest) {
  return Boolean(request.questions?.length && request.questions.every(question =>
    answers.value[answerKey(request, question)]?.trim()))
}
function manualAnswer(request: PhoneRequest) {
  return request.questions?.some(q => !q.options?.length ||
    (answers.value[answerKey(request, q)] && !q.options.some(o => o.label === answers.value[answerKey(request, q)])))
}
function chooseAnswer(request: PhoneRequest, question: Question, option: string) {
  if (!writeAllowed.value) return
  answerConfirmation.value = undefined
  answers.value[answerKey(request, question)] = option
  if (hasAnswers(request) && !manualAnswer(request)) respond(request, true)
}
const answerConfirmation = ref<{ key: string; message: string; id: string; approval: boolean }>()
function selectedAnswer(request: PhoneRequest, q: Question) {
  const answer = answers.value[answerKey(request, q)]?.trim()
  const description = q.options?.find(o => o.label === answer)?.description
  return [answer, description].filter(Boolean).join('\n')
}
function responseSummary(request: PhoneRequest) {
  const rows = request.questions?.map(q => [q.question, selectedAnswer(request, q)].join('\n')) ?? []
  return [request.title, request.detail, ...rows].filter(Boolean).join('\n\n')
}
function responseKey(request: PhoneRequest) {
  if (request.kind === 'approval') return JSON.stringify([selectedId.value, activeId.value, request.id, request.kind, responseSummary(request)])
  return JSON.stringify([selectedId.value, activeId.value, request, responseSummary(request)])
}
function confirmAnswer() {
  const pendingAnswer = answerConfirmation.value
  answerConfirmation.value = undefined
  const request = liveRequests.value.find(r => r.id === pendingAnswer?.id)
  if (request && pendingAnswer && responseKey(request) === pendingAnswer.key) {
    respond(request, true, pendingAnswer.key)
  }
}
watch([selectedId, activeId, liveRequests, answers, writeAllowed], () => {
  const current = answerConfirmation.value
  if (current && ((!current.approval && !writeAllowed.value) || !liveRequests.value.some(r => responseKey(r) === current.key))) answerConfirmation.value = undefined
}, { deep: true, flush: 'sync' })
watch(draft, () => {
  if (!answerConfirmation.value?.approval) answerConfirmation.value = undefined
}, { flush: 'sync' })
function respond(request: PhoneRequest, accept: boolean, confirmedKey?: string) {
  if (!writeAllowed.value) return
  if (request.kind === 'question' && !hasAnswers(request)) return
  const approval = request.kind === 'approval'
  const confirm = approval || request.questions?.some(q =>
    needsConfirmation(selectedAnswer(request, q), [request.title, request.detail, q.question].join('\n')))
  if (accept && confirm && confirmedKey !== responseKey(request)) {
    answerConfirmation.value = { key: responseKey(request), message: responseSummary(request), id: request.id, approval }
    return
  }
  const payload: Record<string, unknown> = { requestId: request.id, accept, turnId: activeId.value }
  if (request.kind === 'question') {
    payload.answers = Object.fromEntries((request.questions ?? []).map(question =>
      [question.id, answers.value[answerKey(request, question)].trim()]))
  }
  void perform('answer', payload)
}
function online() { void checkSync() }
function offline() { syncError.value = '网络已断开。重新连接后会自动同步。' }
function setViewport() {
  viewportHeight.value = window.visualViewport?.height
}
function updateNarrow(event: MediaQueryListEvent) { isNarrow.value = event.matches }
function visibilityChanged() {
  if (document.hidden) saveReading()
  if (!document.hidden && !props.busy && !action.value && !checking.value) {
    void readList()
    void readDetail()
  }
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && drawerOpen.value && narrow.matches) closeDrawer()
}

watch(() => props.initialId, id => { if (id) select(id) })

onMounted(() => {
  if (creating.value) store('writing', 'new')
  if (selectedId.value) { store('selected', selectedId.value); store('writing', '') }
  emit('selected', selectedId.value)
  void readList()
  void readModels()
  void readDetail()
  setViewport()
  narrow.addEventListener('change', updateNarrow)
  window.visualViewport?.addEventListener('resize', setViewport)
  window.addEventListener('pagehide', saveReading)
  window.addEventListener('online', online)
  window.addEventListener('offline', offline)
  document.addEventListener('visibilitychange', visibilityChanged)
  timer = window.setInterval(() => {
    if (document.hidden || props.busy || action.value || checking.value) return
    ++pollCount
    if (!connected.value || pollCount % 5 === 0) void readDetail()
    if (pollCount % 5 === 0) void readList()
    if (modelsError.value && pollCount % 5 === 0) void readModels()
  }, 3000)
})
onBeforeUnmount(() => {
  saveReading()
  window.removeEventListener('pagehide', saveReading)
  destroyed = true
  window.clearInterval(timer)
  narrow.removeEventListener('change', updateNarrow)
  window.visualViewport?.removeEventListener('resize', setViewport)
  window.removeEventListener('online', online)
  window.removeEventListener('offline', offline)
  document.removeEventListener('visibilitychange', visibilityChanged)
})
</script>

<template>
  <div class="phone-workspace" :style="viewportHeight ? { '--phone-height': viewportHeight + 'px' } : undefined"
    :class="{ 'phone-mobile-thread': mobileThread, 'phone-reading': immersive, 'phone-submitting': action === 'send' || action === 'steer' || pending?.accepted }"
    @pointerdown.capture="chrome.onPointerDown" @focusin="chrome.onFocus" @focusout="chrome.onBlur"
    @compositionstart="chrome.onCompositionStart" @compositionend="chrome.onCompositionEnd" @keydown="onKey">
    <div ref="phoneTop" class="phone-top" :inert="immersive">
      <header class="phone-header">
        <button ref="menuButton" class="phone-icon phone-menu" type="button" aria-label="最近会话"
          aria-controls="phone-navigation" :aria-expanded="drawerOpen" @click="toggleDrawer">
          <X v-if="drawerOpen" :size="21" /><Menu v-else :size="21" />
        </button>
        <div class="phone-heading">
          <div class="phone-owner"><Globe :size="15" aria-hidden="true" />Web 主控<span class="phone-host">· {{ host }}</span></div>
          <h1 v-if="!selectedId">{{ creating ? '新建会话' : '会话工作区' }}</h1>
        </div>
        <template v-if="selectedId && (!isNarrow || !drawerOpen)">
          <button v-if="liveRequests.length" class="phone-request-link" type="button" @click="showRequests">
            {{ liveRequests.length }} 项待处理
          </button>
          <button v-else-if="!followLatest" class="phone-latest" type="button" aria-label="最新消息" @click="follow">
            <ArrowDown :size="16" aria-hidden="true" /><span>最新消息</span>
          </button>
          <button class="phone-sync" type="button" :disabled="checking || !!action"
            :class="{ 'has-error': syncError || (uncertain && !awaitingEcho) }"
            aria-label="重新同步会话" :title="syncLabel" @click="checkSync">
            <span class="phone-sync-dot" aria-hidden="true"></span><span class="phone-sync-label">{{ syncLabel }}</span><RefreshCw :size="14" aria-hidden="true" />
          </button>
        </template>
        <button class="phone-release" type="button" :disabled="busy || !!action" @click="emit('release', selectedId || undefined)">
          <Monitor :size="16" aria-hidden="true" />交还电脑
        </button>
      </header>
    </div>

    <button v-if="drawerOpen" type="button" class="phone-scrim" aria-label="关闭会话列表" @click="closeDrawer"></button>
    <aside id="phone-navigation" class="phone-navigation" :class="{ 'is-open': drawerOpen }" aria-label="最近会话">
      <div class="phone-navigation-top">
        <div class="phone-navigation-title">
          <h2 ref="navigationTitle" tabindex="-1">会话</h2>
          <button class="phone-icon" type="button" aria-label="刷新会话" title="刷新会话"
            :disabled="checking || !!action" @click="checkSync"><RefreshCw :size="17" /></button>
        </div>
        <PlatformMenu :disabled="busy || !!action" />
        <button type="button" class="phone-new-action" :disabled="busy || !!action || checking" @click="projectTarget = []; composeNew()">
          <SquarePen :size="17" />新建会话
        </button>
        <label class="phone-search">
          <Search :size="18" aria-hidden="true" />
          <input v-model="query" type="search" placeholder="搜索会话或项目" aria-label="搜索会话或项目" />
        </label>
        <button v-if="previousId && previousId !== selectedId" class="phone-previous" type="button"
          :title="threadTitle(previousId)" :disabled="!!action || checking" @click="select(previousId)">
          <History :size="17" aria-hidden="true" />
          <span>回到上次会话<small>{{ threadTitle(previousId) }}</small></span>
        </button>
      </div>
      <nav class="phone-thread-list" aria-label="会话">
        <p v-if="listError" class="phone-list-note" role="status">{{ listError }}</p>
        <p v-else-if="listLoading" class="phone-list-note" role="status">正在读取会话…</p>
        <p v-else-if="!visibleThreads.length" class="phone-list-note">{{ query ? '没有匹配的会话。' : '暂无最近会话。' }}</p>
        <p v-if="pinError" class="phone-list-note" role="alert">{{ pinError }}</p>
        <section v-for="group in groups" :key="group.name" class="phone-group">
          <h3>{{ group.name }}</h3>
          <template v-if="group.name === '项目'">
            <div v-for="p in projectRows" :key="p.key" class="phone-folder">
              <div class="phone-folder-bar">
                <button class="phone-folder-toggle" type="button" :aria-expanded="expanded.has(p.key)" @click="toggleProject(p.key)">
                  <ChevronRight :size="14" aria-hidden="true" /><Folder :size="16" aria-hidden="true" />
                  <strong>{{ p.name }}</strong><small>{{ p.total }}</small>
                </button>
                <button type="button" class="phone-icon phone-folder-add" :aria-label="'在 ' + p.name + ' 新建会话'"
                  :disabled="busy || !!action || checking || !!restore('new-pending')" @click="newInProject(p.rows)"><Plus :size="17" /></button>
              </div>
              <div v-if="expanded.has(p.key)" class="phone-folder-list">
                <button v-for="row in p.preview.visible" :key="row.id" class="phone-folder-thread" type="button"
                  :aria-current="row.id === selectedId ? 'true' : undefined" :disabled="!!action || checking" @click="select(row.id)">
                  <Pin v-if="row.pinned" :size="13" aria-label="已置顶" />
                  <span>{{ titleOf(row) }}</span><time>{{ localDate(row.updatedAt) }}</time>
                </button>
                <button v-if="p.preview.hidden" class="phone-more" type="button"
                  :aria-expanded="p.preview.open" @click="projectPreview.toggle(p.key)">
                  {{ p.preview.open ? '收起会话' : '展开更多（' + p.preview.hidden + '）' }}
                </button>
              </div>
            </div>
            <button v-if="projects.length > 5 && !query.trim()" class="phone-more" type="button" @click="showAll = !showAll">
              {{ showAll ? '收起项目' : '查看全部 ' + projects.length + ' 个项目' }}
            </button>
          </template>
          <div v-for="thread in (group.name === '已置顶' && !showPins && !query.trim() ? group.rows.slice(0, 5) : group.rows)" :key="thread.id" class="phone-row">
            <button class="phone-thread" type="button"
              :aria-current="thread.id === selectedId ? 'true' : undefined" :disabled="!!action || checking" @click="select(thread.id)">
              <Pin v-if="thread.pinned" :size="16" aria-hidden="true" /><MessageSquare v-else :size="16" aria-hidden="true" />
              <span class="phone-thread-copy">
                <strong>{{ titleOf(thread) }}</strong>
                <small v-if="thread.project">{{ projectLabel(thread.project) }}</small>
              </span>
              <time v-if="thread.updatedAt">{{ localDate(thread.updatedAt) }}</time>
            </button>
            <PinButton :thread="thread" :busy="!!pinning || !!action || checking" :waiting="pinning === thread.id" @toggle="togglePin" />
          </div>
          <button v-if="group.name === '已置顶' && group.rows.length > 5 && !query.trim()" type="button" class="phone-more" @click="showPins = !showPins">
            {{ showPins ? '收起置顶' : '查看全部 ' + group.rows.length + ' 条置顶' }}
          </button>
        </section>
      </nav>
      <PhoneAccount :last-send="lastSend" :api="api" :visible="!isNarrow || drawerOpen" />
    </aside>

    <main class="phone-main" :aria-label="selected ? titleOf(selected) : undefined" :inert="isNarrow && drawerOpen">
      <PhoneNew v-if="creating" :key="projectTarget.join(',')" :sources="projectTarget" :api="api" :models="models" :previous="previousId" :busy="busy"
        :store="store" :restore="restore" :new-id="requestClientId" :direct="direct" :attachments="attachmentsFor('')"
        @lock="action = $event ? 'send' : undefined" @open="created" />
      <div v-else-if="!selectedId" class="phone-empty">
        <MessageSquare :size="28" aria-hidden="true" />
        <p>选择会话，继续在浏览器中工作。</p>
        <button v-if="!drawerOpen" class="phone-secondary phone-menu" type="button" @click="toggleDrawer">打开最近会话</button>
      </div>
      <template v-else>
        <div ref="timeline" class="phone-timeline" tabindex="0" aria-label="会话消息" @scroll.passive="updateFollow"
          @touchstart.passive="chrome.onTouchStart" @touchmove.passive="chrome.onTouchMove"
          @touchend.passive="chrome.onTouchEnd" @touchcancel.passive="chrome.onTouchCancel"
          @wheel.passive="chrome.onWheel" @click="chrome.onTimelineClick">
          <div class="phone-transcript">
            <div v-if="loading && !detail" class="phone-empty">
              <LoaderCircle class="phone-spin" :size="25" aria-hidden="true" /><p role="status">正在读取会话…</p>
            </div>
            <div v-else-if="!detail && syncError" class="phone-empty">
              <p>暂时无法打开这段会话。</p>
              <button class="phone-secondary" type="button" :disabled="checking" @click="checkSync">重新同步</button>
            </div>
            <div v-else-if="detail && !detail.turns.length && !pending && !liveRequests.length" class="phone-empty">
              <MessageSquare :size="25" aria-hidden="true" /><p>这段会话还没有可见消息。</p>
            </div>
            <section v-for="turn in renderedTurns" :key="turn.id" class="phone-turn">
              <article v-for="item in turn.items" :key="item.id" class="phone-message" :data-message="item.id" :class="['phone-message--' + item.kind, { 'phone-streaming': activeMessage?.id === item.id }]">
                <p v-if="item.automation" class="phone-byline">自动化提醒</p>
                <p v-else-if="item.kind === 'progress' && (!item.text || item.questions?.length)" class="phone-byline">进度</p>
                <span v-else-if="item.kind === 'user' || item.kind === 'answer'" class="sr-only">{{ item.kind === 'user' ? '你' : 'Codex' }}</span>
                <dl v-if="item.replies?.length" class="phone-user-bubble question-replies">
                  <template v-for="(reply, index) in item.replies" :key="index">
                    <dt>{{ reply.question }}</dt><dd>{{ reply.answer }}</dd>
                  </template>
                </dl>
                <details v-else-if="item.kind === 'progress' && item.text && !item.questions?.length" class="phone-progress-note" :open="turn.id === activeId">
                  <summary><ChevronRight :size="14" />进度<span>{{ item.text.slice(0, 72) }}</span></summary>
                  <MessageBody :text="item.text" />
                </details>
                <MessageBody v-else-if="item.text" :class="{ 'phone-user-bubble': item.kind === 'user' }"
                  :text="item.text" :compact="item.kind === 'user'" />
                <PhoneQuestions v-if="item.questions?.length" :questions="item.questions" :replies="replies"
                  :current="turn.id === detail?.turns.at(-1)?.id && !liveRequests.length"
                  :disabled="!writeAllowed" :draft="draft" @submit="submitChoices(item.id, $event)" />
                <ChatImages v-if="direct && item.images?.length" :thread-id="selectedId" :scope="scope" :images="item.images" />
                <AgreeButton v-if="settingsAllowed && turn.id === detail?.turns.at(-1)?.id && suggestion?.itemId === item.id"
                  :key="turn.id + item.id" :actions="suggestion.actions" :draft="draft" @agree="agree(turn.id, item.id, $event)" />
                <ul v-if="item.files?.length" class="sent-files" aria-label="已发文件">
                  <li v-for="(file, index) in item.files" :key="index" class="sent-file"><FileText :size="15" />{{ file }}</li>
                </ul>
              </article>
              <ChangePreview v-if="turn.edits" :edits="turn.edits" />
              <ToolActivity v-if="turn.activity?.total" :activity="turn.activity" />
              <p v-if="turn.status === 'completed' && turn.id === detail?.turns.at(-1)?.id && !pending && !activeId && !turn.items.some(i => i.questions?.length)" class="phone-finished">
                <Check :size="14" /> 已完成
              </p>
              <p v-else-if="statusLabels[turn.status.toLowerCase()]" class="phone-turn-status">{{ statusLabels[turn.status.toLowerCase()] }}</p>
            </section>

            <article v-if="pending" class="phone-message phone-message--user phone-local" aria-label="你的消息">
              <div class="phone-user-bubble phone-echo">{{ [pending.draft, ...(pending.attachmentNames ?? [])].filter(Boolean).join('\n') }}</div>
            </article>
            <PhoneActivity v-if="activeId" :key="activeId" :activity="activity?.turn === activeId ? activity : undefined" :started="observedAt" :updates="progressCount"
              :connected="connected && !syncError" :waiting="!!liveRequests.length" :stopping="action === 'interrupt'"
              :effort="detail?.settings?.reasoningEffort" :latest="activeMessage" />
            <section v-if="liveRequests.length" ref="requestList" class="phone-requests" aria-label="待处理请求">
              <article v-for="request in liveRequests" :key="request.id" class="phone-request">
                <p class="phone-request-type">{{ request.kind === 'approval' ? '需要审批' : '需要回答' }}</p>
                <h2>{{ request.title }}</h2>
                <MessageBody v-if="request.detail" :text="request.detail" />
                <template v-if="request.kind === 'approval'">
                  <div class="phone-request-actions">
                    <button class="phone-secondary" type="button" :disabled="!writeAllowed" @click="respond(request, false)">拒绝</button>
                    <button class="phone-primary" type="button" :disabled="!writeAllowed" @click="respond(request, true)">批准</button>
                  </div>
                </template>
                <form v-else class="phone-answer" @submit.prevent="respond(request, true)">
                  <fieldset v-for="question in request.questions ?? []" :key="question.id" :disabled="!writeAllowed">
                    <legend>{{ question.question }}</legend>
                    <template v-if="question.options?.length">
                      <label v-for="option in question.options" :key="option.label" class="phone-answer-option">
                        <input type="radio" :name="answerKey(request, question)" :value="option.label"
                          :checked="answers[answerKey(request, question)] === option.label"
                          @click="chooseAnswer(request, question, option.label)" />
                        <span>{{ option.label }}<small v-if="option.description">{{ option.description }}</small></span>
                      </label>
                    </template>
                    <textarea v-if="question.other && question.options?.length"
                      :value="question.options.some(o => o.label === answers[answerKey(request, question)]) ? '' : answers[answerKey(request, question)] ?? ''"
                      :aria-label="'其他回答，' + question.question" rows="2" placeholder="或填写其他回答"
                      @input="answers[answerKey(request, question)] = ($event.target as HTMLTextAreaElement).value"></textarea>
                    <textarea v-else-if="!question.options?.length" v-model="answers[answerKey(request, question)]" rows="2" placeholder="填写你的回答"
                      :aria-label="question.question"></textarea>
                  </fieldset>
                  <div v-if="manualAnswer(request)" class="phone-request-actions">
                    <button class="phone-primary" type="submit" :disabled="!writeAllowed || !hasAnswers(request)">提交回答</button>
                  </div>
                  <ConfirmReply v-if="answerConfirmation?.id === request.id && !answerConfirmation.approval"
                    :key="answerConfirmation.key" :message="answerConfirmation.message"
                    @cancel="answerConfirmation = undefined" @send="confirmAnswer" />
                </form>
              </article>
            </section>
          </div>
        </div>

        <div ref="composerRegion" class="phone-composer-region" :inert="immersive">
          <div class="phone-composer-wrap">
            <div v-if="syncError || (blocked && !uncertain) || (uncertain && !pending) || actionError || modelsError" class="phone-notice" role="status">
              <p v-if="syncError">{{ syncError }} 草稿已保留。</p>
              <p v-if="blocked && !uncertain">{{ blocked }}</p>
              <p v-if="uncertain && !pending">当前操作结果待核对。会话同步后再继续。</p>
              <p v-if="actionError">{{ actionError }}</p>
              <p v-if="modelsError">{{ modelsError }}</p>
            </div>
            <div v-if="pending && !action && (!pending.accepted || slowSend)" class="phone-byline" role="status">
              <span>{{ pending.accepted ? '等待同步' : '发送结果待核对，请先确认会话中是否已有这条消息。' }}</span>
              <button v-if="!uncertain" class="phone-secondary" type="button"
                :disabled="checking" @click="clearPendingAfterCheck">已核对会话，恢复操作</button>
            </div>
            <form class="phone-composer" @submit.prevent="send">
              <OwnerAttachments :direct="direct" :key="selectedId" :thread-id="selectedId" :draft="attachments"
                :disabled="!writeAllowed || !!liveRequests.length">
                <textarea :value="draft" :placeholder="composerHint" aria-label="会话草稿" rows="2"
                  v-on="sendKeys" @input="rememberDraft(($event.target as HTMLTextAreaElement).value)"></textarea>
              </OwnerAttachments>
              <div class="phone-tools">
                <QuickSwitch v-if="isNarrow" :items="threads" :current="selectedId" :previous="previousId"
                  :storage="storageKey('quick')" :ready="!!detail" :disabled="busy || !!action || checking || !!listError"
                  @select="select" />
                <PhonePicker :models="models" :model="detail?.settings?.model ?? ''"
                  :effort="detail?.settings?.reasoningEffort ?? ''" :disabled="!settingsAllowed"
                  @model="changeModel" @effort="changeEffort" />
                <button v-if="activeId" class="phone-stop phone-icon" type="button" aria-label="停止当前轮次"
                  title="停止当前轮次" :disabled="!writeAllowed" @click="perform('interrupt', { turnId: activeId })">
                  <Square :size="15" aria-hidden="true" />
                </button>
                <button class="phone-send" type="submit" :aria-label="activeId ? '追加给当前轮次' : '发送消息'"
                  :title="activeId ? '追加给当前轮次' : '发送消息'"
                  :disabled="!writeAllowed || !hasContent || attachments.state.preparing || !!liveRequests.length">
                  <LoaderCircle v-if="action === 'send' || action === 'steer' || pending?.accepted" :size="19" class="phone-spin" aria-hidden="true" />
                  <ArrowUp v-else :size="20" aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>
        </div>
      </template>
    </main>
    <ConfirmReply v-if="answerConfirmation?.approval" approval :message="answerConfirmation.message"
      @cancel="answerConfirmation = undefined" @send="confirmAnswer" />
  </div>
</template>
