import type { Thread } from './thread'

export type UnreadPage = { threads: Thread[]; unreadTicket?: string; unreadPending?: string[] }

type Paging = UnreadPage & { nextCursor?: string; indexedPaging?: boolean; indexedPage?: boolean }

// Validate the entire displayed prefix. If a thread moved or the index is
// incomplete, rebuild from discovery's own head before publishing anything.
export async function extendSharedPages<T extends Paging>(prior: T[], get: (path: string) => Promise<T>,
  current: () => boolean): Promise<T[] | undefined> {
  if (prior[0]?.indexedPaging && prior.length <= 12) {
    const result = await get('/threads?indexDepth=' + prior.length) as T & { prefix?: string[][] }
    if (!current()) return
    const prefix = result.prefix
    if (result.indexedPage && prefix?.length === prior.length && prior.every((page, n) =>
      page.threads.length === prefix[n]?.length && page.threads.every((row, i) => row.id === prefix[n][i])) &&
      (!result.nextCursor || !prior.some(p => p.nextCursor === result.nextCursor))) {
      delete result.prefix
      return [...prior, result]
    }
  }
  const pages = [await get('/threads')]
  const seen = new Set<string>()
  while (pages.length <= prior.length && current()) {
    const cursor = pages.at(-1)?.nextCursor
    if (!cursor) break
    if (seen.has(cursor)) throw Error('会话分页重复，请刷新。')
    seen.add(cursor)
    const page = await get('/threads?cursor=' + encodeURIComponent(cursor))
    if (page.nextCursor && seen.has(page.nextCursor)) throw Error('会话分页重复，请刷新。')
    pages.push(page)
  }
  return current() ? pages : undefined
}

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
    page.unreadPending = [...ids].filter(id => !updates.has(id))
    for (const row of page.threads) {
      if (!ids.has(row.id) || !updates.has(row.id)) continue
      row.unreadReply = updates.get(row.id)?.unreadReply
      filter(row)
    }
    publish()
  }, () => { /* Keep the list usable when badge lookup fails. */ })
}

// Per-tab head snapshots. Never retain a parsed row shared between consumers:
// the workspace edits unread markers in place. Age includes time spent in RPC.
type Snapshot = { started: number; until: number; create: () => Response }
const snapshots = new Map<string, Snapshot>()
const headLifetime = 6000
type Pending = { controller: AbortController; response: Promise<() => Response>; readers: number; head: boolean; invalid?: boolean }
const pending = new Map<string, Pending>()

function recent(key: string) {
  const value = snapshots.get(key)
  if (value && performance.now() < value.until) return value
  snapshots.delete(key)
}

export function recentSharedHead(root: string, scope: string, generation: string, since: number) {
  const head = recent(JSON.stringify([root, scope, generation, '/threads']))
  return !!head && head.started >= since && performance.now() - since < 4000
}

export function resetSharedHeads() {
  snapshots.clear()
  for (const [key, entry] of pending) {
    if (!entry.head) continue
    entry.invalid = true
    pending.delete(key)
  }
}

export function invalidateSharedList(root: string, scope: string, generation: string) {
  for (const path of ['/threads', '/threads?fast=1']) {
    const key = JSON.stringify([root, scope, generation, path])
    snapshots.delete(key)
    const entry = pending.get(key)
    if (entry) entry.invalid = true
    pending.delete(key)
  }
}

export function fetchSharedList(root: string, scope: string, generation: string, path: string,
  signal: AbortSignal, background = false): Promise<Response> {
  const key = JSON.stringify([root, scope, generation, path])
  if (signal.aborted) return Promise.reject(signal.reason)
  let entry = pending.get(key)
  if (!entry) {
    const cached = background && recent(key)
    if (cached) return Promise.resolve(cached.create())
    snapshots.delete(key)
    const started = performance.now()
    const preview = path === '/threads?fast=1'
    const head = preview || path === '/threads'
    const controller = new AbortController()
    const url = root + path + (path === '/threads' ? '?deferUnread=1' :
      path.startsWith('/threads?cursor=') ? '&deferUnread=1' : '')
    const response = fetch(url, {
      cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
      headers: { 'X-Mobile-Request': '1', 'X-Owner-Generation': generation },
    }).then(async res => {
      const bytes = await res.arrayBuffer()
      const create = () => new Response(bytes.byteLength ? bytes : null, { status: res.status, headers: res.headers })
      const until = started + (preview ? 1500 : headLifetime)
      if (head && res.status === 200 && bytes.byteLength <= 512_000 &&
          pending.get(key)?.controller === controller && performance.now() < until) {
        try {
          const page = JSON.parse(new TextDecoder().decode(bytes))
          if (Array.isArray(page?.threads) && (preview || page.indexedPaging === true)) {
            if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value!)
            snapshots.set(key, { started, until, create })
            setTimeout(() => {
              if (snapshots.get(key)?.started === started) snapshots.delete(key)
            }, Math.ceil(until - performance.now()))
          }
        } catch { /* Each caller handles malformed responses normally. */ }
      }
      return create
    }).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key)
    })
    entry = { controller, response, readers: 0, head }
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
    current.response.then(create => {
      if (background && current.invalid) throw new DOMException('Superseded', 'AbortError')
      return create()
    }).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', cancel))
  })
}
