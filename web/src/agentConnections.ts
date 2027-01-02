import { reactive } from 'vue'
import type { External } from './platform'

type Result = 'connected' | 'failed' | 'blocked'
type Api = (path: string, body?: Record<string, unknown>) => Promise<any>

// Tab-local evidence only. Discovery says nothing about an existing connection or grant.
export function agentConnections<T extends External>(supported: T[], request: Api) {
  const states = reactive(new Map<External, Result>())
  const latest = new Map<T, symbol>()
  let first: { name: T; result: unknown } | undefined

  function reset() {
    first = undefined
    latest.clear()
    states.clear()
  }
  function observe(path: string, body?: Record<string, unknown>) {
    const activity = !body && path.endsWith('/activity')
    if (!activity && !['connect', 'ensure', 'disconnect'].includes(String(body?.action))) return
    const name = supported.find(item => path === '/platforms/' + item + (activity ? '/activity' : ''))
    if (!name) return
    const id = Symbol()
    latest.set(name, id)
    if (!activity && states.get(name) === 'connected') states.delete(name)
    return (status: number, data?: { epoch?: string; paused?: boolean }) => {
      if (latest.get(name) !== id) return
      if (status === 403) states.set(name, 'blocked')
      else if (!activity && status === 503 && body?.action !== 'disconnect') states.set(name, 'failed')
      else if (status === 200 && data?.epoch && body?.action !== 'disconnect' && !data.paused) states.set(name, 'connected')
      else states.delete(name)
    }
  }
  function forgetMissing(detected: T[]) {
    for (const name of supported) if (!detected.includes(name)) {
      states.delete(name)
      latest.delete(name)
    }
  }
  // The explicit open already obtained the first page. Consume it once, only on that workspace's mount.
  function handoff(name: T, result: unknown) { first = { name, result } }
  const workspaceApi: Api = async (path, body) => {
    if (first && path === '/platforms/' + first.name && body?.action === 'connect' && body.reuse === true) {
      const { result } = first
      first = undefined
      return result
    }
    return request(path, body)
  }
  return { reset, observe, forgetMissing, handoff, workspaceApi,
    matching: (status: Result) => supported.filter(name => states.get(name) === status) }
}
