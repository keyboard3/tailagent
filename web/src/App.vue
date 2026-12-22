<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  ArrowDown, ArrowUp, Bell, ChevronDown, ChevronRight, ChevronUp, CircleHelp, FileText, Folder, FolderOpen, List,
  LoaderCircle, LockKeyhole, Menu, Pin, PanelLeftClose, PanelLeftOpen, RefreshCw, Search, Settings,
  Trash2, WifiOff, X,
} from 'lucide-vue-next'
import AttachmentPicker from './AttachmentPicker.vue'
import AttachmentImage from './AttachmentImage.vue'
import { attachmentLimit, attachmentsMaxBytes, isClipboardImage, prepareAttachment } from './attachments'
import MessageBody from './MessageBody.vue'
import ChatImages from './ChatImages.vue'
import { useImmersiveConversation } from './immersive'
import PinButton from './PinButton.vue'
import QuestionCard, { type Question } from './QuestionCard.vue'
import ThreadRow from './ThreadRow.vue'
import { titleOf, type Thread } from './thread'
import { pushThreadId, usePush } from './usePush'
import { useReplies, type Reply } from './useReplies'

type Item = {
  id: string
  kind: 'user' | 'progress' | 'answer'
  text: string
  automation?: boolean
  clientId?: string
  questions?: Question[]
  images?: { url: string; alt: string }[]
  files?: string[]
  replies?: { key?: string; question: string; answer: string }[]
}
type Turn = { id: string; status: string; items: Item[] }
type ThreadSettings = { model: string | null; reasoningEffort: string | null }
type HistoryPage = {
  turns: Turn[]
  nextCursor: string | null
  writable: boolean
  reason: string
  settings?: ThreadSettings
}
type ListPage = { sharedRoot?: boolean; pinNotice?: string; threads: Thread[]; nextCursor: string | null }
type Project = { key: string; name: string }
type ProjectPage = ListPage & { loading: boolean; error: string; paged: boolean }
type SendResult = { state: 'accepted' | 'unknown'; message?: string }
type Delivery = { clientId: string; state: 'sending' | SendResult['state']; message?: string; progress?: number | null }
type DraftAttachment = { id: number; file: File; image: boolean; renamed: boolean }
type SubmittedDraft = { text: string; textVersion: number | undefined; attachmentIds: Set<number> }

class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly rejected = false) { super(message) }
}

async function json<T>(url: string, options: RequestInit = {}): Promise<T> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const reading = (options.method ?? 'GET') === 'GET'
  const timer = reading ? setTimeout(cancel, 15_000) : undefined
  if (options.signal?.aborted) cancel()
  options.signal?.addEventListener('abort', cancel, { once: true })
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new RequestError(body.message || '请求失败，请稍后检查连接。', response.status, body.state === 'rejected')
    }
    return await response.json()
  } catch (error) {
    if (reading && !(error instanceof RequestError) && !options.signal?.aborted) {
      throw new RequestError('暂时无法连接 Mac，请检查 Tailscale 后刷新。', 503)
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
const listBusy = ref(false)
const listError = ref('')
const pinNotice = ref('')
const pinBusy = ref(false)
const pinFeedback = ref('')
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
const pinActionId = ref('')
const threadList = ref<HTMLElement>()
const selected = ref<Thread>()
const mobileView = ref(false)
const sidebarOpen = ref(true)
const settingsOpen = ref(false)
const query = ref('')
const openProjects = ref(new Set<string>())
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
const olderLoading = ref(false)
const historyError = ref('')
const olderError = ref('')
const writeAccess = ref(false)
const reason = ref('')
const threadSettings = ref<ThreadSettings>()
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
let nextAttachmentId = 0
let attachmentDraftGeneration = 0
const attachments = computed(() => (selected.value && attachmentDrafts.get(selected.value.id)) ?? [])
const attachmentError = computed(() => selected.value && attachmentErrors.get(selected.value.id))
const preparing = computed(() => !!selected.value && preparingAttachments.has(selected.value.id))
const pending = computed(() => selected.value && delivery.value[selected.value.id])
const sendError = computed(() => selected.value ? sendErrors.value[selected.value.id] : '')
const searchText = computed(() => query.value.trim().toLocaleLowerCase())
function matchesSearch(...values: (string | undefined)[]) {
  return !searchText.value || values.some(value => value?.toLocaleLowerCase().includes(searchText.value))
}
function projectThreads(group: Project) {
  const loaded = projectPages.value[group.key]?.threads ?? []
  return matchesSearch(group.name, group.key) ? loaded : loaded.filter(thread => matchesSearch(thread.title))
}
const visibleThreads = computed(() => threads.value.filter(thread => matchesSearch(thread.title, thread.project, thread.projectKey)))
const visibleProjects = computed(() => {
  if (searchText.value) {
    return projects.value.filter(group => matchesSearch(group.name, group.key) || projectThreads(group).length)
  }
  return showAllProjects.value ? projects.value : projects.value.slice(0, projectPreviewCount)
})
const pinnedThreads = computed(() => visibleThreads.value.filter(thread => thread.pinned))
const recentThreads = computed(() => visibleThreads.value.filter(thread => !thread.pinned))
const projectNameCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const { name } of projects.value) counts.set(name, (counts.get(name) ?? 0) + 1)
  return counts
})
const visibleTurns = computed(() => turns.value.map(turn => ({
  ...turn,
  items: turn.items.filter(item => item.kind === 'user' || item.kind === 'progress' || item.kind === 'answer'),
})).filter(turn => turn.items.length))
const repliesByQuestionKey = computed(() => {
  const replies = new Map<string, Map<string, string>>()
  for (const turn of turns.value) {
    for (const item of turn.items) {
      if (item.kind !== 'user') continue
      for (const reply of item.replies ?? []) {
        if (!reply.key) continue
        const titles = replies.get(reply.key) ?? new Map<string, string>()
        titles.set(reply.question, reply.answer)
        replies.set(reply.key, titles)
      }
    }
  }
  return replies
})
const latest = computed(() => turns.value.at(-1))
const activeStatus = computed(() => {
  switch (latest.value?.status.toLowerCase()) {
    case 'inprogress': case 'in_progress': case 'running': return '进行中'
    case 'interrupted': return '状态待确认'
    case 'failed': return '执行失败'
    case 'completed': return '已完成'
    default: return ''
  }
})
const statusLabel = computed(() => ({
  connecting: '连接中', live: '实时同步', reconnecting: '正在恢复连接', offline: '网络已断开',
})[connection.value])
const canSend = computed(() => !!(draft.value.trim() || attachments.value.length) &&
  writeAccess.value && connection.value === 'live' && !pending.value && !preparing.value)

let stream: EventSource | undefined
let reading: AbortController | undefined
let selectionEpoch = 0
let latestRead = 0
let listRefreshTimer: ReturnType<typeof setInterval> | undefined
let listRequest: Promise<boolean> | undefined
let projectsRequest: Promise<void> | undefined
let hasLoadedMore = false
let listScroll = 0
let drawerTrigger: HTMLElement | undefined
const desktop = matchMedia('(min-width: 761px)')
const narrowLayout = ref(!desktop.matches)
const conversationChrome = useImmersiveConversation({
  active: computed(() => narrowLayout.value && mobileView.value && !!selected.value),
  blocked: computed(() => drawerOpen.value || pinBusy.value ||
    attachmentMenuOpen.value || !!attachmentPreview.value || pending.value?.state === 'sending'),
  timeline,
  header: conversationHeader,
  footer: composerRegion,
})
const { immersive } = conversationChrome
let reconnectionTimer: ReturnType<typeof setTimeout> | undefined
const replyToast = ref<Reply>()
let replyToastTimer: ReturnType<typeof setTimeout> | undefined
let replyReadFrame: number | undefined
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
)

function listedThread(id: string) {
  return threads.value.find(thread => thread.id === id) ??
    Object.values(projectPages.value).flatMap(page => page.threads).find(thread => thread.id === id)
}

const unreadThreads = computed(() => unreadReplies.value.map(reply => listedThread(reply.thread.id) ?? reply.thread))
const unreadThreadIds = computed(() => new Set(unreadThreads.value.map(thread => thread.id)))
const unreadProjectKeys = computed(() => new Set(unreadThreads.value.map(thread => thread.projectKey)))
const visibleUnreadThreads = computed(() => unreadThreads.value.filter(thread =>
  matchesSearch(thread.title, thread.project, thread.projectKey)))

async function openReply(id: string) {
  const resolveThread = () => listedThread(id) ?? replies.value.find(reply => reply.thread.id === id)?.thread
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
  await openThread(thread)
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
    if (await openReply(id)) {
      if (notificationReply.value === id) notificationReply.value = undefined
      if (location.hash === '#reply=' + id) history.replaceState(history.state, '', location.pathname + location.search)
    }
  } finally {
    openingNotification = false
    if (notificationReply.value && notificationReply.value !== id) void openNotificationReply()
  }
}

watch([notificationReply, feedRevision], openNotificationReply, { flush: 'post' })
const {
  busy: pushBusy, message: pushMessage, preparation: pushPreparation,
  showEnable: showPushEnable, showDisable: showPushDisable, enable: enablePush, disable: disablePush,
} = usePush({
  settingsOpen, replies, unreadReplies, feedRevision, pollReplies, refreshAfterPush,
  openReply: id => { notificationReply.value = id },
})

function scheduleReplyRead() {
  if (replyReadFrame !== undefined || !conversationVisible.value) return
  replyReadFrame = requestAnimationFrame(() => {
    replyReadFrame = undefined
    const el = timeline.value
    const id = selected.value?.id
    if (!el || !id || !conversationVisible.value || document.visibilityState !== 'visible' ||
        attachmentPreview.value || slideToBottom.value || olderLoading.value || !el.clientHeight ||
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

function threadUrl(id: string) { return '/api/threads/' + encodeURIComponent(id) }
function cursorQuery(cursor: string | null) { return cursor ? '?cursor=' + encodeURIComponent(cursor) : '' }

function loadThreads(more = false, quiet = false) {
  if (listRequest) return listRequest
  listBusy.value = true

  if (!quiet) {
    listLoading.value = true
    listError.value = ''
  }
  listRequest = (async () => {
    try {
      const page = await json<ListPage>('/api/threads' + cursorQuery(more ? threadCursor.value : null))
      const scroll = threadList.value?.clientHeight ? threadList.value.scrollTop : listScroll
      const previous = threads.value
      const merged = new Map(page.threads.map(thread => [thread.id, thread]))
      const order = new Set((more ? previous : page.threads).map(thread => thread.id))
      for (const thread of previous) {
        order.add(thread.id)
        if (!merged.has(thread.id)) {
          merged.set(thread.id, more || page.pinNotice ? thread : { ...thread, pinned: false })
        }
      }
      for (const thread of page.threads) order.add(thread.id)
      const pinned = [...order].map(id => merged.get(id)!).filter(thread => thread.pinned)
      threads.value = [...pinned, ...[...merged.values()].filter(thread => !thread.pinned).sort((a, b) => b.updatedAt - a.updatedAt)]
      if (!more) {
        pinNotice.value = page.pinNotice || ''
        const head = new Map(page.threads.map(thread => [thread.id, thread]))
        for (const projectPage of Object.values(projectPages.value)) {
          projectPage.threads = projectPage.threads.map(thread =>
            head.has(thread.id) ? { ...head.get(thread.id)!, projectKey: thread.projectKey, project: thread.project } : (page.pinNotice || !thread.pinned ? thread : { ...thread, pinned: false }),
          )
        }
      }
      listError.value = ''
      if (more || !hasLoadedMore) threadCursor.value = page.nextCursor
      if (more) hasLoadedMore = true
      const currentId = selected.value?.id
      if (currentId) {
        const current = merged.get(currentId) ?? Object.values(projectPages.value)
          .flatMap(projectPage => projectPage.threads).find(thread => thread.id === currentId)
        if (current) selected.value = current
      }
      if (!selected.value && desktop.matches && threads.value.length) {
        void openThread(threads.value[0], false)
      }
      if (!more) {
        await nextTick()
        if (threadList.value && threadList.value.clientHeight) threadList.value.scrollTop = scroll
      }
      return !page.pinNotice
    } catch (error) {
      if (!quiet || !threads.value.length) {
        listError.value = error instanceof Error ? error.message : '无法加载会话列表。'
      }
      return false
    } finally {
      listLoading.value = false
      listBusy.value = false
      listRequest = undefined
    }
  })()
  return listRequest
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
  if (previous?.loading || (more && !previous?.nextCursor)) return
  projectPages.value[key] = { sharedRoot: previous?.sharedRoot, threads: previous?.threads ?? [], nextCursor: previous?.nextCursor ?? null, paged: previous?.paged ?? false, loading: true, error: '' }
  try {
    const path = '/api/projects/' + encodeURIComponent(key) + '/threads'
    const page = await json<ListPage>(path + cursorQuery(more ? previous.nextCursor : null))
    const merged = new Map(page.threads.map(thread => [thread.id, thread]))
    for (const thread of projectPages.value[key].threads) {
      if (!merged.has(thread.id)) merged.set(thread.id, thread)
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
    if (selected.value?.projectKey === key) selected.value = merged.get(selected.value.id) ?? selected.value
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
    if (threadList.value) threadList.value.scrollTop = visibleUnreadThreads.value.length ? 0 : listScroll
    drawerClose.value?.focus()
  })
  void loadThreads(false, true)
  void loadProjects()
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
  const controls = Array.from(sidebar.value?.querySelectorAll<HTMLElement>('button:not([disabled]), input') ?? [])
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

async function togglePin(thread: Thread) {
  if (!thread.canPin || pinBusy.value) return
  pinBusy.value = true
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
    feedbackTimer = setTimeout(() => { pinFeedback.value = '' }, 6500)
  }
}

function onLayoutChange() {
  narrowLayout.value = !desktop.matches
  if (desktop.matches && drawerOpen.value) closeDrawer(false)
  updateComposerViewport()
}

const draftPrefix = 'codex-mobile:draft:'
const deliveryKey = 'codex-mobile:delivery'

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

function isNearBottom() {
  const el = timeline.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 75
}

watch(attachmentMenuOpen, open => {
  if (!open) return
  conversationChrome.reveal()
})

async function scrollToBottom() {
  await nextTick()
  if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight
  slideToBottom.value = false
  scheduleReplyRead()
}

function onTimelineScroll() {
  slideToBottom.value = !isNearBottom()
  if (!slideToBottom.value) scheduleReplyRead()
}

function mergeLatest(id: string, page: HistoryPage, initial = false) {
  const follow = !slideToBottom.value
  const known = new Set(page.turns.map(turn => turn.id))
  const seed = initial || turns.value.length === 0
  if (seed) {
    turns.value = page.turns
    historyCursor.value = page.nextCursor
  } else if (page.turns.length) {
    turns.value = [...turns.value.filter(turn => !known.has(turn.id)), ...page.turns]
  }
  writeAccess.value = page.writable
  reason.value = page.reason
  if (page.settings) threadSettings.value = page.settings
  reconcile(id, page.turns)
  if (seed || follow) void scrollToBottom()
  if (seed && !visibleTurns.value.length && page.nextCursor) void loadOlder()
}

async function refreshHistory(initial = false) {
  const id = selected.value?.id
  if (!id) return
  const epoch = selectionEpoch
  const version = latestRead
  reading?.abort()
  const controller = new AbortController()
  reading = controller
  if (initial) historyLoading.value = true
  try {
    const page = await json<HistoryPage>(threadUrl(id), { signal: controller.signal })
    if (epoch !== selectionEpoch || controller.signal.aborted || latestRead !== version) return
    mergeLatest(id, page, initial)
    historyError.value = ''
  } catch (error) {
    if (epoch !== selectionEpoch || controller.signal.aborted || latestRead !== version) return
    historyError.value = error instanceof Error ? error.message : '无法加载会话。'
  } finally {
    if (epoch === selectionEpoch && reading === controller) historyLoading.value = false
  }
}

function stopStream() {
  stream?.close()
  stream = undefined
  clearTimeout(reconnectionTimer)
}

function connect(id: string) {
  stopStream()
  if (!navigator.onLine) {
    connection.value = 'offline'
    return
  }
  const events = new EventSource(threadUrl(id) + '/events')
  stream = events
  events.onopen = () => { if (events === stream) connection.value = 'connecting' }
  events.onmessage = event => {
    if (events !== stream) return
    try {
      const page = JSON.parse(event.data) as HistoryPage
      if (!Array.isArray(page.turns)) return
      latestRead++
      mergeLatest(id, page)
      historyError.value = ''
      historyLoading.value = false
      connection.value = 'live'
    } catch { /* Wait for a valid history snapshot. */ }
  }
  events.onerror = () => {
    if (events !== stream) return
    connection.value = navigator.onLine ? 'reconnecting' : 'offline'
    if (events.readyState === EventSource.CLOSED && navigator.onLine) {
      reconnectionTimer = setTimeout(() => recover(), 2500)
    }
  }
}

async function openThread(thread: Thread, reveal = true) {
  if (reveal) {
    if (replyToast.value?.thread.id === thread.id) replyToast.value = undefined
    if (threadList.value?.clientHeight) listScroll = threadList.value.scrollTop
    if (drawerOpen.value) closeDrawer(false)
    mobileView.value = true
    sidebarOpen.value = true
    conversationChrome.reset()
  }
  if (thread.id === selected.value?.id) {
    if (reveal) await nextTick().then(() => timeline.value?.focus())
    return
  }
  selectionEpoch++
  reading?.abort()
  stopStream()
  attachmentMenuOpen.value = false
  closeAttachmentPreview()
  selected.value = thread
  turns.value = []
  historyCursor.value = null
  olderLoading.value = false
  historyError.value = ''
  olderError.value = ''
  writeAccess.value = false
  reason.value = ''
  threadSettings.value = undefined
  slideToBottom.value = false
  draft.value = memoryDrafts.get(thread.id) ?? getDraft(thread.id)
  connection.value = navigator.onLine ? 'connecting' : 'offline'
  void refreshHistory(true)
  connect(thread.id)
  if (reveal) await nextTick().then(() => timeline.value?.focus())
}

function recover() {
  const id = selected.value?.id
  if (!id) return
  connection.value = navigator.onLine ? 'reconnecting' : 'offline'
  void refreshHistory()
  connect(id)
}

function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) onVisibilityChange()
}

function onVisibilityChange() {
  if (document.visibilityState !== 'visible') return
  void openNotificationReply()
  scheduleReplyRead()
  if (selected.value) recover()
  void loadThreads(false, true)
  void loadProjects()
}

function onOffline() {
  stopStream()
  connection.value = 'offline'
}

async function loadOlder() {
  const id = selected.value?.id
  if (!id || !historyCursor.value || olderLoading.value) return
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
      const known = new Set(turns.value.map(turn => turn.id))
      const added = page.turns.filter(turn => !known.has(turn.id))
      const empty = !visibleTurns.value.length
      turns.value = [...added, ...turns.value]
      historyCursor.value = page.nextCursor && visited.has(page.nextCursor) ? null : page.nextCursor
      reconcile(id, page.turns)
      if (!added.some(turn => turn.items.length)) continue
      await nextTick()
      if (el && epoch === selectionEpoch) el.scrollTop = empty ? el.scrollHeight : offset + el.scrollHeight - height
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
    if (!slideToBottom.value) el.scrollTop = el.scrollHeight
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
    request.responseType = 'json'
    request.timeout = 300_000
    request.onerror = request.ontimeout = request.onabort = () => reject(new Error())
    request.onload = () => {
      const result = request.response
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

async function send() {
  const id = selected.value?.id
  if (!id || !canSend.value) return
  const text = draft.value
  const files = attachments.value
  const clientId = crypto.randomUUID()
  const url = threadUrl(id) + '/messages'
  sendErrors.value[id] = ''
  submitted.set(clientId, { text, textVersion: textDraftVersions.get(id), attachmentIds: new Set(files.map(file => file.id)) })
  setDelivery(id, { clientId, state: 'sending', progress: files.length ? null : undefined })
  try {
    const result = files.length
      ? await uploadAttachments(url, text, clientId, files, progress => {
        const record = delivery.value[id]
        if (record?.clientId === clientId && record.state === 'sending') record.progress = progress
      })
      : await json<SendResult>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mobile-Request': '1' },
        body: JSON.stringify({ text, clientId }),
      })
    if (delivery.value[id]?.clientId !== clientId) return
    setDelivery(id, { clientId, state: result.state === 'accepted' ? 'accepted' : 'unknown', message: result.message })
    if (result.state === 'accepted') clearSubmittedDraft(id, clientId)
    if (selected.value?.id === id) void refreshHistory()
  } catch (error) {
    if (delivery.value[id]?.clientId !== clientId) return
    if (error instanceof RequestError && (error.rejected || (error.status >= 400 && error.status < 500 && error.status !== 408))) {
      submitted.delete(clientId)
      setDelivery(id)
      sendErrors.value[id] = error.message
    } else {
      setDelivery(id, { clientId, state: 'unknown' })
    }
    if (selected.value?.id === id) void refreshHistory()
  }
}

function onComposerKey(event: KeyboardEvent) {
  if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey) || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void send()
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

onMounted(() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(deliveryKey) || '{}') as Record<string, Delivery>
    for (const [id, record] of Object.entries(saved)) {
      if (record.clientId) delivery.value[id] = { ...record, state: record.state === 'accepted' ? 'accepted' : 'unknown' }
    }
  } catch { /* A new session begins with an empty receipt list. */ }
  window.addEventListener('online', onVisibilityChange)
  window.addEventListener('pageshow', onPageShow)
  window.addEventListener('hashchange', onReplyHash)
  window.addEventListener('offline', onOffline)
  document.addEventListener('visibilitychange', onVisibilityChange)
  desktop.addEventListener('change', onLayoutChange)
  window.visualViewport?.addEventListener('resize', updateComposerViewport)
  updateComposerViewport()
  document.addEventListener('keydown', onDrawerKey)
  listRefreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine && !pinBusy.value &&
      (drawerOpen.value || !mobileView.value || (desktop.matches && sidebarOpen.value))) void loadThreads(false, true)
  }, 30_000)
  void loadThreads()
  void loadProjects()
  onReplyHash()
})

onBeforeUnmount(() => {
  stopStream()
  reading?.abort()
  clearAttachmentDrafts()
  window.removeEventListener('online', onVisibilityChange)
  window.removeEventListener('pageshow', onPageShow)
  window.removeEventListener('hashchange', onReplyHash)
  window.removeEventListener('offline', onOffline)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('keydown', onDrawerKey)
  desktop.removeEventListener('change', onLayoutChange)
  window.visualViewport?.removeEventListener('resize', updateComposerViewport)
  clearTimeout(feedbackTimer)
  clearTimeout(replyToastTimer)
  if (replyReadFrame !== undefined) cancelAnimationFrame(replyReadFrame)
  clearInterval(listRefreshTimer)
})
</script>

<template>
  <div class="workspace" :class="{ 'show-conversation': mobileView, 'sidebar-hidden': !sidebarOpen, 'drawer-open': drawerOpen }"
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
      <header class="sidebar-header">
        <button v-show="!drawerOpen" ref="mobileMenu" class="icon-button mobile-menu" :class="{ 'has-unread': unreadThreads.length }"
          type="button" :aria-label="unreadThreads.length ? '打开会话侧栏，有未读回复' : '打开会话侧栏'"
          aria-controls="thread-navigation" :aria-expanded="drawerOpen" @click="openDrawer">
          <Menu :size="21" /><span v-if="unreadThreads.length" class="unread-dot" aria-hidden="true"></span>
        </button>
        <div class="brand">
          <img src="/mark.svg" width="36" height="36" alt="" />
          <div><strong>MobiDesk Relay</strong><span>个人自托管</span></div>
        </div>
        <button v-if="drawerOpen" ref="drawerClose" class="icon-button drawer-close" type="button" aria-label="关闭侧栏" @click="closeDrawer()">
          <X :size="21" />
        </button>
        <button class="icon-button desktop-control" type="button" aria-label="收起侧栏" @click="sidebarOpen = false">
          <PanelLeftClose :size="19" />
        </button>
      </header>

      <div class="sidebar-main">
        <label class="search">
          <Search :size="17" />
          <input v-model="query" placeholder="搜索标题或项目" aria-label="搜索标题或项目" />
          <button v-if="query" class="icon-button" type="button" aria-label="清除搜索" @click="query = ''"><X :size="15" /></button>
        </label>
        <button class="icon-button refresh-list" type="button" aria-label="刷新会话" :disabled="listBusy" @click="loadThreads(); loadProjects()">
          <RefreshCw :size="17" :class="{ spinning: listLoading }" />
        </button>
      </div>

      <p v-if="pinFeedback" class="inline-feedback pin-feedback" role="status">{{ pinFeedback }}</p>
      <nav ref="threadList" class="thread-list" aria-label="会话列表">
        <p v-if="listError" class="inline-feedback" role="status">{{ listError }}</p>
        <p v-if="pinNotice" class="inline-feedback" role="status">{{ pinNotice }}</p>
        <section v-if="visibleUnreadThreads.length" class="navigation-section" aria-label="未读回复">
          <h2 class="navigation-heading">未读回复</h2>
          <ThreadRow v-for="thread in visibleUnreadThreads" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
            unread :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id" @open="openReply(thread.id)" @pin="togglePin" />
        </section>
        <section v-if="pinnedThreads.length" class="navigation-section" aria-label="已置顶">
          <h2 class="navigation-heading"><Pin :size="13" /> 已置顶</h2>
          <ThreadRow v-for="thread in pinnedThreads" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
            :unread="unreadThreadIds.has(thread.id)" :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id"
            @open="openThread" @pin="togglePin" />
        </section>

        <section v-if="visibleProjects.length || (!searchText && projectsError)" class="navigation-section" aria-label="项目">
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
              <ThreadRow v-for="thread in projectThreads(group)" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
                :unread="unreadThreadIds.has(thread.id)" :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id"
                @open="openThread" @pin="togglePin" />
              <p v-if="projectPages[group.key]?.error" class="inline-feedback" role="status">{{ projectPages[group.key].error }}
                <button class="text-button" type="button" @click="loadProject(group.key)">重新读取</button>
              </p>
              <p v-else-if="projectPages[group.key]?.loading" class="inline-feedback" role="status">正在加载项目会话…</p>
              <p v-else-if="!projectPages[group.key]?.threads.length" class="inline-feedback">还没有可打开的会话。</p>
              <button v-if="projectPages[group.key]?.nextCursor" class="text-button" type="button"
                :disabled="projectPages[group.key].loading" @click="loadProject(group.key, true)">加载更多项目会话 <ChevronDown :size="14" /></button>
            </div>
          </div>
          <button v-if="!searchText && projects.length > projectPreviewCount" class="text-button project-more" type="button"
            :aria-expanded="showAllProjects" @click="showAllProjects = !showAllProjects">
            <ChevronUp v-if="showAllProjects" :size="15" /><ChevronDown v-else :size="15" />
            {{ showAllProjects ? '收起项目' : '显示全部项目（' + projects.length + '）' }}
          </button>
        </section>

        <section v-if="recentThreads.length || !pinnedThreads.length" class="navigation-section" aria-label="最近会话">
          <h2 class="navigation-heading">{{ query.trim() ? '匹配会话' : '最近会话' }}</h2>
          <p v-if="!recentThreads.length && !listError" class="inline-feedback">
            {{ listLoading ? '正在加载会话…' : query.trim() ? '最近会话中没有匹配项。' : '还没有可打开的会话。' }}
          </p>
          <ThreadRow v-for="thread in recentThreads" :key="thread.id" :thread="thread" :active="selected?.id === thread.id"
            :unread="unreadThreadIds.has(thread.id)" :busy="pinBusy" :waiting="pinBusy && pinActionId === thread.id"
            @open="openThread" @pin="togglePin" />
        </section>
        <button v-if="threadCursor" class="text-button list-more" :disabled="listBusy" type="button" @click="loadThreads(true)">
          {{ listLoading ? '加载中…' : '加载更多会话' }}
          <ChevronDown :size="15" />
        </button>
      </nav>

      <footer class="sidebar-footer">
        <div v-if="settingsOpen" class="sidebar-options">
          <div class="push-settings">
            <p id="push-status" role="status">{{ pushMessage }}</p>
            <div class="push-actions">
              <button v-if="showPushEnable" class="text-button push-enable" type="button" aria-describedby="push-status"
                :disabled="pushBusy || pushPreparation === 'loading'" @click="enablePush">
                {{ pushPreparation === 'failed' ? '重试准备通知' : '开启系统通知' }}
              </button>
              <button v-if="showPushDisable" class="text-button push-disable" type="button" aria-describedby="push-status"
                :disabled="pushBusy" @click="disablePush">关闭系统通知</button>
            </div>
          </div>
          <button class="text-button" type="button" @click="clearDrafts"><Trash2 :size="16" /> 清除此设备的全部草稿</button>
        </div>
        <button class="text-button sidebar-menu" type="button" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen">
          <Settings :size="17" /> 本地设置 <ChevronUp v-if="settingsOpen" :size="15" /><ChevronDown v-else :size="15" />
        </button>
      </footer>
    </aside>

    <main class="conversation" :class="{ 'is-immersive': immersive }" aria-label="会话" :inert="drawerOpen"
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
          <div class="conversation-heading">
            <div class="breadcrumb" :title="selected.project"><Folder :size="14" /> <span>{{ selected.project || '未分配项目' }}</span></div>
            <h2 :title="titleOf(selected)">{{ titleOf(selected) }}</h2>
          </div>
          <PinButton :thread="selected" :busy="pinBusy" :waiting="pinBusy && pinActionId === selected.id" @toggle="togglePin" />
          <button class="status-button" type="button" :aria-label="statusLabel + '，重新检查连接'" @click="recover">
            <span class="status-dot" :class="connection"></span><span>{{ statusLabel }}</span>
          </button>
        </header>
        <div ref="timeline" class="timeline" tabindex="-1" @scroll="onTimelineScroll"
          @touchstart.passive="conversationChrome.onTouchStart" @touchmove.passive="conversationChrome.onTouchMove"
          @touchend.passive="conversationChrome.onTouchEnd" @touchcancel.passive="conversationChrome.onTouchCancel"
          @wheel.passive="conversationChrome.onWheel" @click="conversationChrome.onTimelineClick">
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
            <div v-if="visibleTurns.length && selected.updatedAt > 0" class="transcript-date">
              <span>更新于 {{ fullDate.format(new Date(selected.updatedAt * 1000)) }}</span>
            </div>
            <section v-for="turn in visibleTurns" :key="turn.id" class="turn" :data-turn-id="turn.id"
              :data-completed-turn="turn.status.toLowerCase() === 'completed' ? '' : undefined">
              <template v-for="item in turn.items" :key="item.id">
                <article v-if="item.kind === 'user'" class="user-message">
                  <p class="message-byline">你</p>
                  <dl v-if="item.replies?.length" class="user-bubble question-replies">
                    <template v-for="(reply, index) in item.replies" :key="index">
                      <dt>{{ reply.question }}</dt>
                      <dd>{{ reply.answer }}</dd>
                    </template>
                  </dl>
                  <MessageBody v-else-if="item.text" class="user-bubble" :text="item.text" compact />
                  <ChatImages v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                  <ul v-if="item.files?.length" class="sent-files" aria-label="已发文件">
                    <li v-for="(name, index) in item.files" :key="index" class="sent-file"><FileText :size="15" aria-hidden="true" />{{ name }}</li>
                  </ul>
                </article>
                <article v-else-if="item.kind === 'answer' && item.automation === true" class="automation-message" :data-answer-id="item.id">
                  <p class="message-byline"><Bell :size="15" aria-hidden="true" /> 自动化提醒</p>
                  <MessageBody v-if="item.text" :text="item.text" />
                  <ChatImages v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                </article>
                <article v-else-if="item.questions?.length" class="answer-message" :data-answer-id="item.kind === 'answer' ? item.id : undefined">
                  <div class="answer-mark"><img src="/mark.svg" width="30" height="30" alt="" /></div>
                  <div class="answer-body">
                    <p class="message-byline">Codex</p>
                    <p v-if="item.text.trim()" class="question-preface">{{ item.text }}</p>
                    <QuestionCard :questions="item.questions" :replies="repliesByQuestionKey" />
                  </div>
                </article>
                <article v-else-if="item.kind === 'answer'" class="answer-message" :data-answer-id="item.id">
                  <div class="answer-mark"><img src="/mark.svg" width="30" height="30" alt="" /></div>
                  <div class="answer-body">
                    <p class="message-byline">Codex <span>最终回复</span></p>
                    <MessageBody v-if="item.text" :text="item.text" />
                  <ChatImages v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                  </div>
                </article>
                <article v-else-if="item.kind === 'progress'" class="progress-message">
                  <p class="message-byline"><span class="progress-dot"></span> 进度</p>
                  <MessageBody v-if="item.text" :text="item.text" />
                  <ChatImages v-if="item.images?.length" :thread-id="selected.id" :images="item.images" />
                </article>
              </template>
            </section>
            <p v-if="activeStatus && (activeStatus !== '已完成' || visibleTurns.at(-1)?.id === latest?.id)"
              class="turn-status" :class="{ running: activeStatus === '进行中' }" role="status">
              <LoaderCircle v-if="activeStatus === '进行中'" class="spinning" aria-hidden="true" :size="14" />
              <CircleHelp v-else-if="activeStatus === '状态待确认'" aria-hidden="true" :size="14" />
              {{ activeStatus === '进行中' ? '正在处理…' : activeStatus }}
            </p>
          </div>
        </div>

        <footer ref="composerRegion" class="composer-region">
          <button v-if="slideToBottom" class="jump-button text-button" type="button" @click="scrollToBottom"><ArrowDown :size="15" /> 查看最新</button>
          <div class="composer-wrap">
            <p v-if="pinFeedback && pinActionId === selected.id" class="composer-notice pin-feedback" role="status">{{ pinFeedback }}</p>
            <p v-if="!writeAccess && reason" class="composer-notice" role="status"><LockKeyhole :size="15" /> <span>只读 · {{ reason }}</span></p>
            <p v-else-if="connection === 'offline' || connection === 'reconnecting'" class="composer-notice" role="status"><WifiOff :size="16" /> <span>{{ statusLabel }} · 草稿已保留</span></p>
            <div v-if="pending" class="delivery-notice" :class="{ uncertain: pending.state === 'unknown' }" role="status">
              <LoaderCircle v-if="pending.state === 'sending'" class="spinning" :size="16" /><CircleHelp v-else :size="16" />
              <span v-if="pending.state === 'sending' && pending.progress !== undefined" class="upload-progress">
                <span>{{ pending.progress === 100 ? '附件已上传，正在提交…' : '正在上传附件…' }}</span>
                <progress max="100" :value.attr="pending.progress ?? undefined" aria-label="附件上传进度"></progress>
              </span>
              <span v-else>{{ pending.state === 'sending' ? '正在提交…' : pending.state === 'accepted' ? '已受理，等待 Desktop 同步到会话。' : '发送结果待确认，正在核对会话。' }} {{ pending.message }}</span>
              <button v-if="pending.state !== 'sending'" class="text-button" type="button" @click="recover">重新核对</button>
              <button v-if="pending.state === 'unknown' && writeAccess && connection === 'live'" class="text-button" type="button" @click="dismissUnknown">停止等待</button>
            </div>
            <div v-if="sendError" class="composer-notice send-error">
              <span role="alert">{{ sendError }}</span>
              <button class="text-button" type="button" :disabled="!canSend" @click="send">重试发送</button>
            </div>
            <p v-if="attachmentError" class="composer-notice send-error" role="alert">{{ attachmentError }}</p>
            <p v-if="preparing" class="composer-notice" role="status">正在准备附件…</p>
            <p v-else-if="attachments.some(attachment => attachment.renamed)" class="composer-notice" role="status">部分文件名已调整为列表中的名称。</p>
            <form class="composer" @submit.prevent="send">
              <ul v-if="attachments.length" class="composer-attachments" aria-label="待发送附件">
                <li v-for="attachment in attachments" :key="attachment.id" class="composer-attachment" :class="{ 'is-image': attachment.image }">
                  <button v-if="attachment.image" class="attachment-thumbnail" type="button" :title="attachment.file.name"
                    :aria-label="'预览 ' + attachment.file.name" @click="showAttachment(attachment)">
                    <AttachmentImage :file="attachment.file" :max-side="144" />
                  </button>
                  <template v-else>
                    <FileText :size="18" aria-hidden="true" />
                    <span class="attachment-filename" :title="attachment.file.name">{{ attachment.file.name }}</span>
                  </template>
                  <button type="button" class="attachment-remove" :aria-label="'移除 ' + attachment.file.name"
                    @click="removeAttachment(attachment.id)"><X :size="15" aria-hidden="true" /></button>
                </li>
              </ul>
              <div class="composer-row">
                <AttachmentPicker :key="selected.id" v-model:open="attachmentMenuOpen" :thread-id="selected.id"
                  :disabled="preparing || attachments.length >= attachmentLimit" @files="addAttachments" />
                <textarea ref="textarea" rows="1" :value="draft" aria-label="消息草稿"
                  :placeholder="writeAccess ? '给 Codex 追加消息…' : '在此保留草稿…'"
                  @input="editDraft(($event.target as HTMLTextAreaElement).value)" @keydown="onComposerKey" @paste="onComposerPaste"></textarea>
                <button class="send-button" type="submit" :disabled="!canSend" aria-label="发送消息"><ArrowUp :size="21" /></button>
              </div>
            </form>
            <dialog ref="attachmentDialog" class="attachment-preview" aria-label="附件图片预览" @close="attachmentPreview = undefined"
              @click.self="closeAttachmentPreview">
              <div v-if="attachmentPreview" class="attachment-preview-card">
                <div class="attachment-preview-bar">
                  <span>{{ attachmentPreview.file.name }}</span>
                  <button class="icon-button" type="button" aria-label="关闭附件图片预览" autofocus @click="closeAttachmentPreview"><X :size="22" /></button>
                </div>
                <AttachmentImage :file="attachmentPreview.file" :max-side="1600" />
              </div>
            </dialog>
            <div class="composer-caption">
              <span class="model-summary">
                <span v-if="historyLoading && !threadSettings">正在读取模型…</span>
                <span v-else>{{ threadSettings?.model || '模型未记录' }} · {{ threadSettings?.reasoningEffort ? effortName(threadSettings.reasoningEffort) + '思考' : '思考强度未记录' }}</span>
              </span>
              <span class="composer-state">{{ draft || attachments.length ? '本地草稿 · ' : '' }}{{ writeAccess ? '通过桌面端处理' : '当前仅可阅读' }}</span>
            </div>
          </div>
        </footer>
      </template>
      <div v-else class="empty-conversation">
        <button v-if="!sidebarOpen" class="icon-button desktop-control empty-toggle" type="button" aria-label="展开侧栏" @click="sidebarOpen = true"><PanelLeftOpen :size="20" /></button>
        <img src="/mark.svg" width="56" height="56" alt="" />
        <h2>打开一段会话</h2>
        <p>在最近会话里选择一项，继续桌面端的工作。</p>
      </div>
    </main>
  </div>
</template>
