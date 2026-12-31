import type { Question } from './QuestionCard.vue'

export type UnreadReply = { turnId: string; itemId: string }

export type Thread = {
  id: string
  title: string
  project: string
  updatedAt: number
  createdAt?: number
  recencyAt?: number
  running?: boolean
  unreadReply?: UnreadReply
  reviewPending?: boolean
  pinned?: boolean
  sharedPin?: boolean
  sharedPinWritable?: boolean
  sharedPinSession?: boolean
  canPin?: boolean
  skipFolderFallback?: boolean
  projectKey?: string
}

export function titleOf(thread: Thread) { return thread.title || '未命名会话' }

export function showPinAction(thread: Thread) {
  // Read-only devices omit canPin. A false snapshot can be rechecked on click.
  return (!thread.sharedPin || (thread.sharedPinWritable && thread.pinned)) && typeof thread.canPin === 'boolean' && typeof thread.pinned === 'boolean'
}

export function projectLabel(value: string) {
  return value.split(/[\\/]/).filter(Boolean).at(-1) || value || '未分配项目'
}

export type Item = {
  missingImages?: number
  id: string
  kind: 'user' | 'progress' | 'answer'
  text: string
  automation?: boolean
  clientId?: string
  questions?: Question[]
  images?: { url: string; alt: string }[]
  files?: string[]
  uploadPreviews?: Record<number, string>
  diffPreviews?: Record<number, string>
  assistantPreviews?: { token: string; name: string; source: string }[]
  replies?: { key?: string; question: string; answer: string }[]
}
export type Activity = {
  total: number; running: number; failed: number; thinking: boolean; waiting: boolean
  groups: { kind: string; total: number; running: number; failed: number }[]
}
export type Edits = { limited:boolean; files:{ afterItemId?:string|null; path:string; to?:string; kind:'add'|'delete'|'update'; text:string; truncated:boolean }[] }
export function editsAt(turn:Turn, after:string|null):Edits|undefined{
  if(!turn.edits)return
  // Older peers didn't send anchors. Keep those previews with the original request.
  const legacy=turn.items.find(i=>i.kind==='user')?.id??null
  const files=turn.edits.files.filter(f=>{
    const anchor=f.afterItemId
    if(anchor===undefined)return after===legacy
    if(after===legacy&&anchor!==null&&!turn.items.some(i=>i.id===anchor))return true
    return after===anchor
  })
  if(files.length)return {files,limited:turn.edits.limited&&files.includes(turn.edits.files.at(-1)!)}
}
export type SharedStep = {
  after: string | null
  kind: 'read' | 'search' | 'list' | 'edit' | 'command' | 'web' | 'agent' | 'tool' | 'compact'
  agent?: string
  file?: string
  title?: string
  icon?: 'computer' | 'browser' | 'calculator'
  state: 'started' | 'running' | 'done' | 'failed' | 'unknown'
  count: number
}
export type Turn = { editItemId?: string; finalId?: string; steps?: SharedStep[]; id: string; status: string; items: Item[]; activity?: Activity; edits?: Edits }
export type ThreadSettings = { model: string | null; reasoningEffort: string | null }
export type SettingsChange = {
  key: string; model: string; effort: string; deadline: number
  state: 'waiting' | 'applying' | 'confirmed' | 'expired' | 'stopped' | 'unknown'
}
export type HistoryPage = {
  contextUsage?: { used: number; size: number }
  turns: Turn[]
  nextCursor: string | null
  shared?: { active: boolean; turnId: string; access?:string; queueNotice?: string }
  waitingStatus?: 'waitingApproval' | 'waitingAnswer' | 'waitingBoth'
  approvals?: { turnId:string; keys:string[] }
  writable: boolean
  reason: string
  settings?: ThreadSettings
  settingsChange?: SettingsChange | null
}
export type ListPage = { sharedRoot?: boolean; pinNotice?: string; threads: Thread[]; nextCursor: string | null }

export function threadUrl(id: string) { return '/api/threads/' + encodeURIComponent(id) }
export function cursorQuery(cursor: string | null) { return cursor ? '?cursor=' + encodeURIComponent(cursor) : '' }

export function newOlderTurns(current: Turn[], older: Turn[]) {
  const known = new Set(current.map(turn => turn.id))
  return older.filter(turn => !known.has(turn.id))
}

export function questionReplies(turns: Turn[]) {
  const replies = new Map<string, Map<string, string>>()
  for (const turn of turns) {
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
}

export type QuestionChoice = { index: number; answer: string }

export function questionReply(item: Item, choices: QuestionChoice[], replies: ReturnType<typeof questionReplies>) {
  if (!item.questions || !choices.length) return
  const rows = []
  for (const { index, answer } of choices) {
    const q = item.questions[index]
    if (!q || !answer.trim() || replies.get(q.key)?.has(q.title)) return
    rows.push({ questionItemId: JSON.stringify(['request_user_input_async', item.id, index]), question: q.title, answer })
  }
  const text = '<send_user_message_question_reply>\n' + JSON.stringify(rows) + '\n</send_user_message_question_reply>'
  const draft = rows.map(r => r.question + '\n' + r.answer).join('\n\n')
  return { text, draft }
}
