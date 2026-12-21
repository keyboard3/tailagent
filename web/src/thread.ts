export type Thread = {
  id: string
  title: string
  project: string
  updatedAt: number
  pinned?: boolean
  canPin?: boolean
  projectKey?: string
}

export function titleOf(thread: Thread) { return thread.title || '未命名会话' }

export function projectLabel(value: string) {
  return value.split(/[\\/]/).filter(Boolean).at(-1) || value || '未分配项目'
}
