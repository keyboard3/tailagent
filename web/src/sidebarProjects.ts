import type { ActivityRow, DeviceCatalog } from './activity'
import type { Thread } from './thread'

export type SidebarProject = { key: string; name: string; aliases?: string[] }
type Group<T> = { key: string; name: string; rows: T[] }

export function groupProjects<T extends Thread>(catalog: SidebarProject[], threads: T[], label: (name: string) => string) {
  const registered = new Map<string, Group<T>>()
  const aliases = new Map<string, string>()
  for (const { key, name, aliases: roots } of catalog) {
    registered.set(key, { key, name: label(name), rows: [] })
    for (const root of roots ?? []) aliases.set(root, key)
  }
  const other = new Map<string, Group<T>>()
  const latest = new Map<string, number>()
  for (const row of threads) {
    if (row.sharedPin || !row.projectKey) continue
    const key = aliases.get(row.projectKey) ?? row.projectKey
    const group = registered.get(key)
    if (group) group.rows.push(row)
    else if (row.project && !row.skipFolderFallback) {
      if (!other.has(key)) other.set(key, { key, name: label(row.project), rows: [] })
      other.get(key)!.rows.push(row)
      latest.set(key, Math.max(latest.get(key) ?? 0, row.recencyAt ?? row.updatedAt))
    }
  }
  return [...registered.values(), ...[...other.values()].sort((a,b) => latest.get(b.key)! - latest.get(a.key)!)]
}

export function deviceLabels(rows: {device:string;host:string}[]) {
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
  return labels
}

export function deviceProjects(catalogs: DeviceCatalog[], rows: ActivityRow[], label: (name:string)=>string) {
  return catalogs.flatMap(source => {
    const local = rows.filter(r => r.device === source.device && r.scope === source.scope && r.platform === 'codex')
    return groupProjects(source.projects, local, label).map(group => ({
      ...group, source, identity: JSON.stringify([source.device, source.scope, group.key])
    }))
  })
}
