import type { Thread } from './thread'

export type UnreadPage = { threads: Thread[]; unreadTicket?: string; unreadPending?: string[] }

// Carry over only confirmed badges for candidates still unread in the native list.
// The ticket is bound to this exact page. A late response cannot edit a replacement.
export function resolveUnread(page: UnreadPage, previous: Thread[], get: (path: string) => Promise<any>,
  current: () => boolean, publish: () => void, filter: (row: Thread) => void) {
  if (!page.unreadTicket || !page.unreadPending?.length) return
  const ids = new Set(page.unreadPending)
  const old = new Map(previous.map(row => [row.id, row.unreadReply]))
  for (const row of page.threads) {
    if (ids.has(row.id) && old.get(row.id)) row.unreadReply = old.get(row.id)
    filter(row)
  }
  return get('/unread?ticket=' + encodeURIComponent(page.unreadTicket)).then(result => {
    if (!current() || !Array.isArray(result?.threads)) return
    const updates = new Map<string, Thread>(result.threads.map((row: Thread) => [row.id, row]))
    for (const row of page.threads) {
      if (!ids.has(row.id) || !updates.has(row.id)) continue
      row.unreadReply = updates.get(row.id)?.unreadReply
      filter(row)
    }
    publish()
  }, () => { /* Keep the list usable when badge lookup fails. */ })
}

// Only in-flight GETs. Each reader keeps its own deadline, HTTP error handling
// and JSON objects (the workspace edits unread markers in place).
type Pending = { controller: AbortController; response: Promise<() => Response>; readers: number }
const pending = new Map<string, Pending>()

export function invalidateSharedList(root: string, scope: string, generation: string) {
  for (const path of ['/threads', '/threads?fast=1']) pending.delete(JSON.stringify([root, scope, generation, path]))
}

export function fetchSharedList(root: string, scope: string, generation: string, path: string,
  signal: AbortSignal): Promise<Response> {
  const key = JSON.stringify([root, scope, generation, path])
  if (signal.aborted) return Promise.reject(signal.reason)
  let entry = pending.get(key)
  if (!entry) {
    const controller = new AbortController()
    const url = root + path + (path === '/threads' ? '?deferUnread=1' :
      path.startsWith('/threads?cursor=') ? '&deferUnread=1' : '')
    const response = fetch(url, {
      cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
      headers: { 'X-Mobile-Request': '1', 'X-Owner-Generation': generation },
    }).then(async res => {
      const bytes = await res.arrayBuffer()
      return () => new Response(bytes.byteLength ? bytes : null, { status: res.status, headers: res.headers })
    }).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key)
    })
    entry = { controller, response, readers: 0 }
    pending.set(key, entry)
  }
  const current = entry
  current.readers++
  return new Promise<Response>((resolve, reject) => {
    function cancel() {
      if (--current.readers === 0) {
        if (pending.get(key) === current) pending.delete(key)
        current.controller.abort()
      }
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    current.response.then(create => create()).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', cancel))
  })
}
