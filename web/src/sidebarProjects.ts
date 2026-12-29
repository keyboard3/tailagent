import type { ActivityRow } from './activity'
import type { Thread } from './thread'

export type SidebarProject = { key: string; name: string; aliases?: string[] }
type Group = { key: string; name: string; rows: Thread[] }

export function groupProjects(catalog: SidebarProject[], threads: Thread[], label: (name: string) => string) {
  const registered = new Map<string, Group>()
  const aliases = new Map<string, string>()
  for (const { key, name, aliases: roots } of catalog) {
    registered.set(key, { key, name: label(name), rows: [] })
    for (const root of roots ?? []) aliases.set(root, key)
  }
  const other = new Map<string, Group>()
  const latest = new Map<string, number>()
  for (const row of threads) {
    if (!row.projectKey) continue
    const key = aliases.get(row.projectKey) ?? row.projectKey
    const group = registered.get(key)
    if (group) group.rows.push(row)
    else if (row.project) {
      if (!other.has(key)) other.set(key, { key, name: label(row.project), rows: [] })
      other.get(key)!.rows.push(row)
      latest.set(key, Math.max(latest.get(key) ?? 0, row.recencyAt ?? row.updatedAt))
    }
  }
  return [...registered.values(), ...[...other.values()].sort((a,b) => latest.get(b.key)! - latest.get(a.key)!)]
}

export function groupDeviceThreads(feed: ActivityRow[]) {
  const recent = (row: ActivityRow) => row.recencyAt ?? row.updatedAt
  const rows = feed.filter(row => row.platform === 'codex').sort((a,b) => recent(b) - recent(a))
  const hosts = new Map<string, Set<string>>()
  for (const { host, device } of rows) {
    if (!hosts.has(host)) hosts.set(host, new Set())
    hosts.get(host)!.add(device)
  }
  const labels = new Map<string, string>()
  for (const [host, ids] of hosts) {
    const remote = [...ids].filter(Boolean).sort()
    for (const id of ids) {
      const suffix = !id ? '本机' : remote.length === 1 ? '远端' : '远端 ' + (remote.indexOf(id) + 1)
      labels.set(id, ids.size === 1 ? host : host + '（' + suffix + '）')
    }
  }
  const groups = new Map<string, { key: string; label: string; priority: number; rows: ActivityRow[] }>()
  for (const row of rows) {
    // Status sections intentionally span devices. Project sections use stable identities.
    const status = row.running ? '处理中' : row.unreadReply ? '未读回复' : row.pinned ? '已置顶' : ''
    const key = status || JSON.stringify([row.device, row.projectKey ?? null, row.projectKey ? null : row.project])
    if (!groups.has(key)) {
      const label = status || labels.get(row.device) + ' · ' + (row.project || '其他会话')
      const priority = ['处理中','未读回复','已置顶'].indexOf(status) + 1 || 4
      groups.set(key, { key, label, priority, rows: [] })
    }
    groups.get(key)!.rows.push(row)
  }
  return { labels, groups: [...groups.values()].sort((a,b) => a.priority - b.priority) }
}
