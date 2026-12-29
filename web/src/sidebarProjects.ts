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
