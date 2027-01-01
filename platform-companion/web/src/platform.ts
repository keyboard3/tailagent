import { type InjectionKey, type Ref } from 'vue'

export const names = { codex: 'Codex', hermes: 'Hermes', deepseek: 'DeepSeek Harness', antigravity: 'Antigravity' } as const
export type Platform = keyof typeof names
export type External = Exclude<Platform, 'codex'>
export const supported: External[] = ['hermes', 'deepseek', 'antigravity']
export function isExternal(name: string): name is External {
  return supported.some(platform => platform === name)
}
export type Hub = {
  current: Ref<Platform>
  installed: Ref<External[]>
  ready: Ref<boolean>
  error: Ref<string>
  choose: (name: Platform, alias?: string) => void
  companion?: () => void
  manage: () => void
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
