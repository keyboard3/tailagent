import type { ActivityRow } from './activity'
import type { Device } from './devices'
import { recentThread } from './recent'

// Only the selected destination is read. Never replay writes or reuse data from
// another device, account or server generation.
export async function prepareShared(peer: Device | undefined, row: ActivityRow | undefined,
  alias: string, signal: AbortSignal, knownGeneration?: string) {
  const root = peer ? '/api/owner/via/' + peer.id + '/shared' : '/api/shared'
  async function get(path: string, generation?: string) {
    const headers: Record<string,string> = { 'X-Mobile-Request': '1' }
    if (generation) headers['X-Owner-Generation'] = generation
    const response = await fetch(path, { headers, signal, cache: 'no-store', redirect: 'error' })
    if (generation && response.status===409) return undefined
    if (!response.ok) throw Error('无法打开目标会话，请检查设备连接和访问权限。')
    return response.json()
  }
  const threadPath = (id:string) => '/threads/' + encodeURIComponent(id)
  // A thread GET checks the generation on the server before and after reading.
  // Overlap it with the live status check; discard the result on a scope change.
  const [owner, workspace, prefetched] = await Promise.all([
    peer ? undefined : get('/api/owner/status'),
    get(root + '/workspace/status'),
    row && knownGeneration && row.device===(peer?.id??'')
      ? get(root + '/workspace' + threadPath(row.id), knownGeneration) : undefined
  ])
  if ((!peer && !owner?.sharedWorkspace) || !workspace.available ||
      !workspace.scope || !workspace.generation) throw Error('目标设备的共享服务暂不可用。')
  const scope = peer ? peer.id + ':' + workspace.scope : workspace.scope
  if (row && (row.device !== (peer?.id ?? '') || row.scope !== scope))
    throw Error('目标账号已变化，请刷新会话列表。')
  const id = row?.id || (alias && recentThread('codex', scope, alias))
  if (alias && !id) throw Error('最近访问记录已失效，请从全部设备重新选择。')
  const path = id ? threadPath(id) : ''
  const detail = path && knownGeneration !== workspace.generation
    ? await get(root + '/workspace' + path, workspace.generation) : prefetched
  if (path && !Array.isArray(detail?.turns)) throw Error('暂时无法读取目标会话。')
  return { owner, workspace: { ...workspace, scope }, path, detail }
}
export type SharedArrival = Awaited<ReturnType<typeof prepareShared>> & {project?:string}
