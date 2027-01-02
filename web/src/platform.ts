import { type InjectionKey, type Ref } from 'vue'

export const names = { codex: 'Codex', hermes: 'Hermes', dshphone: 'DSH Phone', deepseek: 'DeepSeek Harness', antigravity: 'Antigravity CLI', antigravitydesktop: 'Antigravity 桌面' } as const
export type Platform = keyof typeof names
export type AgentFilter = Platform | 'all'
export const agentLabels = { all: '全部智能体', codex: 'Codex', hermes: 'Hermes Agent', dshphone: 'DSH Phone', deepseek: 'DeepSeek', antigravity: 'Antigravity CLI', antigravitydesktop: 'Antigravity 桌面' }
export type External = Exclude<Platform, 'codex'>
export type Hub = {
  current: Ref<Platform>
  installed: Ref<External[]>
  selectable?: Ref<External[]>
  ready: Ref<boolean>
  error: Ref<string>
  choose: (name: Platform, alias?: string) => void
  companion?: () => void
  manage?: () => void
  rescan: () => void
}
export const platformKey: InjectionKey<Hub> = Symbol('platforms')
export function localGet(key: string) {
  try { return localStorage.getItem(key) || '' } catch { return '' }
}
export function localSet(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch { /* Browsing also works with storage disabled. */ }
}
