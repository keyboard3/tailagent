import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { Thread } from './thread'

export type Reply = {
  thread: Thread
  turnId: string
  itemId: string
  at: number
}
type ReplyPage = { now: number; replies: Reply[] }
type Baseline = { at: number; sameSecond: string[] }
type StoredState = { baseline: Baseline | null; read: Record<string, Record<string, number>> }

const replyLifetime = 86_400_000

function loadState(storageKey: string): StoredState {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as StoredState | null
    if (saved?.baseline && Number.isFinite(saved.baseline.at) && Array.isArray(saved.baseline.sameSecond) && saved.read) return saved
  } catch { /* Reply state remains available in memory if storage fails. */ }
  return { baseline: null, read: {} }
}

function messageKey(reply: Reply) { return JSON.stringify([reply.turnId, reply.itemId]) }
function replyKey(reply: Reply) { return JSON.stringify([reply.thread.id, reply.turnId, reply.itemId]) }
function secondStart(at: number) { return Math.floor(at / 1000) * 1000 }
function mergeReplies(current: Reply[], page: ReplyPage) {
  const recent = new Map(current.filter(reply => reply.at >= page.now - replyLifetime)
    .map(reply => [reply.thread.id, reply]))
  for (const reply of page.replies) {
    const previous = recent.get(reply.thread.id)
    if (!previous || reply.at >= previous.at) recent.set(reply.thread.id, reply)
  }
  return [...recent.values()].sort((a, b) => b.at - a.at)
}

export function useReplies(
  load: (signal: AbortSignal) => Promise<ReplyPage>,
  announce: (arrivals: Reply[]) => void,
  cacheSuffix = '',
) {
  const storageKey = 'codex-mobile:replies:v1' + cacheSuffix
  const pollInterval = cacheSuffix ? 60_000 : 8_000
  const state = shallowRef(loadState(storageKey))
  const replies = shallowRef<Reply[]>([])
  const feedRevision = ref(0)
  const announced = new Map<string, number>()
  const rendered = new Map<string, Map<string, number>>()
  let serverNow: number | undefined
  let controller: AbortController | undefined
  let pending: Promise<boolean> | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  const unreadReplies = computed(() => {
    const { baseline, read } = state.value
    if (!baseline) return []
    const initialKeys = new Set(baseline.sameSecond)
    return replies.value.filter(reply => reply.at >= secondStart(baseline.at) &&
      !initialKeys.has(replyKey(reply)) &&
      read[reply.thread.id]?.[messageKey(reply)] === undefined)
  })

  function updateState(updated: StoredState) {
    state.value = updated
    try { localStorage.setItem(storageKey, JSON.stringify(updated)) }
    catch { /* Keep using the in-memory state. */ }
  }

  function markRead(matches: Reply[]) {
    if (!matches.length) return
    const saved = loadState(storageKey)
    const read = { ...saved.read, ...state.value.read }
    for (const reply of matches) {
      const id = reply.thread.id
      read[id] = { ...saved.read[id], ...read[id], [messageKey(reply)]: reply.at }
    }
    updateState({ baseline: saved.baseline ?? state.value.baseline, read })
  }

  function markRendered() {
    markRead(unreadReplies.value.filter(reply => rendered.get(reply.thread.id)?.has(messageKey(reply))))
  }

  function recordRendered(threadId: string, answers: { turnId: string; itemId: string }[]) {
    if (!answers.length) return
    const messages = rendered.get(threadId) ?? new Map<string, number>()
    const seenAt = Date.now()
    for (const { turnId, itemId } of answers) messages.set(JSON.stringify([turnId, itemId]), seenAt)
    rendered.set(threadId, messages)
    markRendered()
  }

  function pruneRead(before: number) {
    const source = loadState(storageKey)
    const read = { ...source.read, ...state.value.read }
    let changed = false
    for (const [id, messages] of Object.entries(read)) {
      const entries = Object.entries(messages)
      const recent = entries.filter(([, at]) => at >= before)
      if (recent.length === entries.length) continue
      changed = true
      if (recent.length) read[id] = Object.fromEntries(recent)
      else delete read[id]
    }
    if (changed) updateState({ ...state.value, read })
    for (const [id, at] of announced) if (at < before) announced.delete(id)
    const earliestSeen = Date.now() - replyLifetime
    for (const [id, messages] of rendered) {
      for (const [key, at] of messages) if (at < earliestSeen) messages.delete(key)
      if (!messages.size) rendered.delete(id)
    }
  }

  function pollReplies() {
    if (document.visibilityState !== 'visible' || !navigator.onLine) return
    if (pending) return pending
    const current = new AbortController()
    controller = current
    pending = (async () => {
      try {
        const page = await load(current.signal)
        if (current.signal.aborted || document.visibilityState !== 'visible') return false
        if (!state.value.baseline) {
          const saved = loadState(storageKey)
          const baseline = saved.baseline ?? {
            at: page.now,
            // A later completion can use the same second as this first response.
            sameSecond: page.replies.filter(reply => reply.at >= secondStart(page.now)).map(replyKey),
          }
          updateState({ baseline, read: saved.read })
        }
        replies.value = mergeReplies(replies.value, page)
        if (serverNow === undefined || page.now - serverNow >= 60 * 60 * 1_000) {
          serverNow = page.now
          pruneRead(secondStart(page.now - replyLifetime))
        }
        markRendered()
        const arrivals = unreadReplies.value.filter(reply => !announced.has(replyKey(reply)))
        for (const reply of arrivals) announced.set(replyKey(reply), reply.at)
        if (arrivals.length) announce(arrivals)
        feedRevision.value++
        return true
      } catch { return false }
      finally {
        if (controller === current) {
          controller = undefined
          pending = undefined
        }
      }
    })()
    return pending
  }

  async function refreshAfterPush() {
    // A response already in flight may have been generated before the push.
    await pending
    return pollReplies()
  }

  function onVisibility() {
    if (document.visibilityState === 'visible') {
      void pollReplies()
    } else {
      controller?.abort()
      controller = undefined
      pending = undefined
    }
  }

  function onStorage(event: StorageEvent) {
    if (event.key === storageKey) state.value = loadState(storageKey)
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onVisibility)
    window.addEventListener('pageshow', onVisibility)
    window.addEventListener('storage', onStorage)
    timer = setInterval(pollReplies, pollInterval)
    // On Windows the parent starts the first poll once navigation is ready.
    if (!cacheSuffix) void pollReplies()
  })
  onBeforeUnmount(() => {
    clearInterval(timer)
    controller?.abort()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', onVisibility)
    window.removeEventListener('pageshow', onVisibility)
    window.removeEventListener('storage', onStorage)
  })

  return { replies, unreadReplies, feedRevision, recordRendered, pollReplies, refreshAfterPush }
}
