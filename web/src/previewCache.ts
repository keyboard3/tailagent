import type { ListPage, Thread, Turn } from './thread'
import type { Bookmark } from './updates'

type Project = { key: string; name: string }
type Directory = { threads: Thread[]; projects: Project[] }
type Entry<T> = { at: number; data: T }
type Snapshot = {
  scope: string
  last?: Entry<{thread: Thread; bookmark?: Bookmark}>
  directory?: Entry<Directory>
  details: { id: string; entry: Entry<Turn[]> }[]
}
const key = 'tailagent:preview:v1'
const expires = 30 * 60_000
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const fresh = (at: number) => Number.isSafeInteger(at) && at <= Date.now() && Date.now() - at < expires
const limit = 100_000
function summary(row: Thread): Thread {
  return {id: row.id, title: row.title, project: row.project, updatedAt: row.updatedAt, pinned: !!row.pinned}
}
function usable(row: Thread) {
  return row && !row.sharedPin && typeof row.id === 'string' && idPattern.test(row.id) &&
    typeof row.title === 'string' && typeof row.project === 'string' && Number.isFinite(row.updatedAt)
}
// Read-only text only. Never keep attachment URLs, controls, client receipts,
// pending sends, permission flags, model selections or pagination tokens.
function textOnly(turns: Turn[]) {
  let remaining = limit
  const saved: Turn[] = []
  for (const turn of turns.slice(-12).reverse()) {
    if (!turn || typeof turn.id !== 'string' || typeof turn.status !== 'string' || !Array.isArray(turn.items)) continue
    const items: Turn['items'] = []
    for (const item of turn.items.slice(-100).reverse()) {
      if (!item || !['user','answer','progress'].includes(item.kind) || typeof item.id !== 'string' ||
          typeof item.text !== 'string' || !item.text || item.questions?.length || item.replies?.length) continue
      if (item.text.length > remaining) { remaining = 0; break }
      items.unshift({id:item.id, kind:item.kind, text:item.text})
      remaining -= item.text.length
    }
    if (items.length) saved.unshift({id:turn.id, status:turn.status, items})
    if (!remaining) break
  }
  return saved
}
export function createPreviewCache(storage?: Storage) {
  let state: Snapshot | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disabled = false
  function save(persist = true) {
    clearTimeout(timer)
    const times = state?.details.map(row => row.entry.at) ?? []
    if (state?.directory) times.push(state.directory.at)
    if (state?.last) times.push(state.last.at)
    if (times.length) {
      timer = setTimeout(prune, Math.max(1, Math.min(...times) + expires - Date.now()))
    }
    if (!persist) return
    try {
      if (state && times.length) storage?.setItem(key, JSON.stringify(state))
      else storage?.removeItem(key)
    } catch {
      // A full or disabled browser store must not break the live page.
      try { storage?.removeItem(key) } catch { /* memory only */ }
    }
  }
  function prune() {
    if (!state) return
    if (state.last && !fresh(state.last.at)) state.last = undefined
    if (state.directory && !fresh(state.directory.at)) state.directory = undefined
    state.details = state.details.filter(row => fresh(row.entry.at))
    save()
  }
  function clear() {
    state = undefined
    save()
  }
  function activate(scope: string, fromOtherTab = false) {
    if (disabled) return
    if (state?.scope === scope && !fromOtherTab) return
    const next: Snapshot = {scope, details:[]}
    try {
      const raw = storage?.getItem(key)
      const data: Snapshot | undefined = raw && raw.length <= 1_500_000 ? JSON.parse(raw) : undefined
      if (data?.scope === scope) {
        const last = data.last
        if (last && fresh(last.at) && usable(last.data?.thread)) {
          const mark = last.data.bookmark
          const bookmark = typeof mark?.anchor === 'string' && mark.anchor.length <= 2048 && Number.isFinite(mark.offset)
            ? {anchor:mark.anchor,offset:mark.offset} : undefined
          next.last = {at:last.at,data:{thread:summary(last.data.thread),bookmark}}
        }
        const head = data.directory
        if (head && fresh(head.at) && Array.isArray(head.data.threads) && Array.isArray(head.data.projects)) {
          const threads = head.data.threads.filter(usable).slice(0, 48).map(summary)
          const projects = head.data.projects.filter(p => p && typeof p.name === 'string' && typeof p.key === 'string' && /^[\w-]{1,128}$/.test(p.key)).slice(0, 80)
          next.directory = {at:head.at, data:{threads,projects:projects.map(({key,name})=>({key,name}))}}
        }
        if (Array.isArray(data.details)) for (const row of data.details.slice(0,5)) {
          if (row && typeof row.id === 'string' && idPattern.test(row.id) && fresh(row.entry?.at) && Array.isArray(row.entry.data)) {
            next.details.push({id:row.id, entry:{at:row.entry.at,data:textOnly(row.entry.data)}})
          }
        }
      }
    } catch { /* Ignore invalid data. */ }
    state = next
    save(!fromOtherTab)
  }
  function forget(scope: string, id: string) {
    if (!state || scope !== state.scope) return
    if (state.last?.data.thread.id === id) state.last = undefined
    state.details = state.details.filter(row => row.id !== id)
    if (state.directory) state.directory.data.threads = state.directory.data.threads.filter(row => row.id !== id)
    save()
  }
  return {
    activate, clear, forget,
    sync(event: StorageEvent) {
      if (!state || (event.key !== key && event.key !== null)) return
      if (event.newValue) {
        try {
          if (JSON.parse(event.newValue).scope === state.scope) { activate(state.scope, true); return }
        } catch { /* Drop a corrupt snapshot. */ }
      }
      state = undefined
      clearTimeout(timer)
    },
    disable() { disabled = true; clear() },
    hasDirectory(scope: string) {
      if (state?.scope === scope && (state.directory || state.last || state.details.length)) return true
      try { return !!storage?.getItem(key) } catch { return false }
    },
    remember(scope: string, thread: Thread, bookmark?: Bookmark) {
      if (state?.scope !== scope || !usable(thread)) return
      state.last = {at:Date.now(),data:{thread:summary(thread),bookmark}}
      save()
    },
    last(scope: string) {
      try {
        if (sessionStorage.getItem('tailagent:pending-ui-update')) return
      } catch { /* No update marker. */ }
      if (state?.scope === scope && state.last && fresh(state.last.at)) return state.last.data
    },
    directory(scope: string) {
      if (state?.scope === scope && state.directory && fresh(state.directory.at)) return state.directory.data
    },
    writeList(scope: string, page: ListPage, projects: Project[]) {
      if (!state || state.scope !== scope || page.sharedRoot || page.pinNotice) return
      const threads = page.threads.filter(usable).slice(0,48).map(summary)
      const groups = projects.slice(0,80).map(({key,name})=>({key,name}))
      state.directory = {at:Date.now(),data:{threads,projects:groups}}
      save()
    },
    detail(scope: string, id: string) {
      if (state?.scope !== scope) return
      const item = state.details.find(row=>row.id===id)
      if (item && fresh(item.entry.at) && item.entry.data.length) return item.entry.data
    },
    writeDetail(scope: string, thread: Thread, turns: Turn[]) {
      if (!state || state.scope !== scope || !usable(thread)) return
      const data = textOnly(turns)
      const previous = state.details.find(row=>row.id===thread.id)
      if (previous && previous === state.details[0] && Date.now()-previous.entry.at < 60_000 && JSON.stringify(previous.entry.data)===JSON.stringify(data)) return
      state.details = state.details.filter(row=>row.id!==thread.id)
      if (data.length) state.details.unshift({id:thread.id,entry:{at:Date.now(),data}})
      state.details.length = Math.min(state.details.length,5)
      save()
    },
  }
}

function browserStore() {
  try { return window.localStorage } catch { return undefined }
}
export const previews = createPreviewCache(browserStore())
if (typeof window !== 'undefined') window.addEventListener('storage', previews.sync)
