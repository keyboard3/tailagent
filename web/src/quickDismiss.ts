import { shallowReactive, watch, type Ref } from 'vue'

export type QuickState = {
  visitedAt?: number
  updatedAt?: number
  running?: boolean
  unreadReply?: string | { turnId: string; itemId: string }
  ended?: number
  phase?: string
  tools?: number
  attention?: unknown
  reviewPending?: boolean
}

const storage = 'tailagent:quick-dismissed'
function load(): Map<string, QuickState> {
  try {
    return new Map(JSON.parse(sessionStorage.getItem(storage) || '[]').slice(-128))
  } catch { return new Map() }
}
const hidden = shallowReactive(load())
function save() {
  while (hidden.size > 128) hidden.delete(hidden.keys().next().value!)
  try { sessionStorage.setItem(storage, JSON.stringify([...hidden])) } catch { /* Keep in memory. */ }
}

export const protectedRow = (row: QuickState) => !!row.attention || row.reviewPending === true

function changed(row: QuickState, old: QuickState) {
  if (protectedRow(row) || (row.visitedAt ?? 0) > (old.visitedAt ?? 0)) return true
  if (row.updatedAt && old.updatedAt && row.updatedAt > old.updatedAt) return true
  if (row.ended && row.ended !== old.ended) return true
  if (row.unreadReply && JSON.stringify(row.unreadReply) !== JSON.stringify(old.unreadReply)) return true
  if (row.running && !old.running || row.running === false && old.running) return true
  return !!row.running && (row.phase !== undefined && row.phase !== old.phase ||
    row.tools !== undefined && row.tools !== old.tools)
}

export function useQuickDismissals<T extends QuickState>(rows: Ref<T[]>, key: (row: T) => string) {
  watch(rows, list => {
    if (!hidden.size) return
    let dirty = false
    for (const row of list) {
      const id = key(row)
      const old = hidden.get(id)
      if (old && changed(row, old)) {
        hidden.delete(id)
        dirty = true
      }
    }
    if (dirty) save()
  }, { immediate: true })
  function dismiss(row: T) {
    if (protectedRow(row)) return
    const { visitedAt, updatedAt, running, unreadReply, ended, phase, tools } = row
    hidden.set(key(row), { visitedAt, updatedAt, running, unreadReply, ended, phase, tools })
    save()
  }
  return { dismiss, visible: (row: T) => protectedRow(row) || !hidden.has(key(row)) }
}
