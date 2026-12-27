import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { Activity, Item, Turn } from './thread'

type PartialMessage = Item & { turn: string }
export function mergeLive(turns: Turn[], message?: PartialMessage): Turn[] {
  if (!message) return turns
  return turns.map(turn => {
    if (turn.id !== message.turn || /^(completed|failed|interrupted|cancelled|canceled|stopped)$/i.test(turn.status)) return turn
    const existing = turn.items.find(item => item.id === message.id)
    if (!existing) return { ...turn, items: [...turn.items, message] }
    if (existing.kind === 'user' || !message.text.startsWith(existing.text) || existing.text.length >= message.text.length) return turn
    return { ...turn, items: turn.items.map(item => item === existing ? message : item) }
  })
}

export function usePhoneLive(id: Ref<string>, generation: string, sync: (initial: boolean) => Promise<void>, base='/api/owner') {
  const connected = ref(false)
  const activity = ref<Activity & { turn: string }>()
  const message = ref<PartialMessage>()
  let controller: AbortController | undefined
  let retry = 1000
  let reconnect = 0, flush = 0, check = 0, deadline = 0
  let buffer: PartialMessage | undefined
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let shown = 0
  function paint() {
    flush = 0
    if (!buffer) return
    const length = buffer.text.length
    const remaining = length - shown
    // Bound catch-up for bursts. Replay and long documents paint in one pass.
    let end = reduced.matches || remaining > 140 || length > 12000 ? length
      : Math.min(length, shown + Math.max(3, Math.ceil(remaining / 3)))
    if (end < length && /[\uD800-\uDBFF]/.test(buffer.text[end - 1])) ++end
    shown = end
    message.value = { ...buffer, text: buffer.text.slice(0, end) }
    if (shown < length) flush = window.setTimeout(paint, 20)
  }
  function stop() {
    controller?.abort()
    controller = undefined
    connected.value = false
    activity.value = undefined
    for (const timer of [reconnect, flush, check, deadline]) window.clearTimeout(timer)
    reconnect = flush = check = deadline = 0
  }
  function refresh() {
    if (!check) check = window.setTimeout(() => { check = 0; void sync(false) }, 75)
  }
  function receive(frame: any) {
    if (frame.type === 'ready') {
      connected.value = true
      retry = 1000
      void sync(true)
    } else if (frame.type === 'activity') {
      activity.value = frame
    } else if (frame.type === 'sync') {
      if (frame.remove && buffer?.id === frame.remove) {
        window.clearTimeout(flush)
        flush = shown = 0
        message.value = buffer = undefined
      }
      refresh()
    }
    else if (frame.type === 'delta') {
      if (frame.offset === 0) {
        const replay = message.value?.id === frame.item && message.value?.turn === frame.turn
        shown = replay ? frame.text.length : 0
        buffer = { turn: frame.turn, id: frame.item, kind: frame.kind, text: '' }
      }
      if (!buffer || frame.turn !== buffer.turn || frame.item !== buffer.id || frame.offset !== buffer.text.length) {
        throw Error('stream gap')
      }
      buffer.text += frame.text
      if (!flush) flush = window.setTimeout(paint, shown === 0 ? 0 : buffer.text.length > 12000 ? 65 : 20)
    }
  }
  async function start() {
    stop()
    if (!id.value || document.hidden || !navigator.onLine) return
    const current = controller = new AbortController()
    const arm = () => {
      window.clearTimeout(deadline)
      deadline = window.setTimeout(() => current.abort(), 32000)
    }
    try {
      arm()
      const res = await fetch(base+'/threads/' + encodeURIComponent(id.value) + '/live', {
        headers: { 'X-Mobile-Request': '1', 'X-Owner-Generation': generation },
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: current.signal,
      })
      if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('ndjson')) return
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let data = ''
      while (controller === current) {
        const { done, value } = await reader.read()
        if (done || controller !== current) break
        arm()
        data += decoder.decode(value, { stream: true })
        const lines = data.split('\n')
        data = lines.pop()!
        for (const line of lines) if (line) receive(JSON.parse(line))
      }
    } catch { /* Periodic snapshots cover disconnects. Never resubmit a message. */ }
    finally {
      if (controller === current) {
        stop()
        reconnect = window.setTimeout(start, retry)
        retry = Math.min(retry * 2, 12000)
      }
    }
  }
  watch(id, () => {
    message.value = buffer = undefined
    retry = 1000
    void start()
  }, { flush: 'sync' })
  onMounted(() => {
    document.addEventListener('visibilitychange', start)
    window.addEventListener('online', start)
    window.addEventListener('offline', stop)
    void start()
  })
  onBeforeUnmount(() => {
    stop()
    document.removeEventListener('visibilitychange', start)
    window.removeEventListener('online', start)
    window.removeEventListener('offline', stop)
  })
  return { connected, message, activity }
}
