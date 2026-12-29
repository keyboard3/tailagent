import { onBeforeUnmount, ref } from 'vue'

// The workspace scope already includes the remote device prefix.
const prefix = 'tailagent:external-pin:'
const revision = ref(0)

function key(scope: string, platform: string, id: string) {
  return prefix + JSON.stringify([scope, platform, id])
}

export function usePlatformPins() {
  const pinError = ref('')
  const cache = new Map<string, boolean | undefined>()
  let cachedRevision = revision.value
  function refresh(event: StorageEvent) {
    if (event.key === null || event.key.startsWith(prefix)) revision.value++
  }
  window.addEventListener('storage', refresh)
  onBeforeUnmount(() => window.removeEventListener('storage', refresh))

  function withPin<T extends { id: string; pinned?: boolean }>(scope: string, platform: string, row: T) {
    if (cachedRevision !== revision.value) {
      cache.clear()
      cachedRevision = revision.value
    }
    const name = key(scope, platform, row.id)
    if (!cache.has(name)) {
      try {
        const value = localStorage.getItem(name)
        cache.set(name, value === '1' ? true : value === '0' ? false : undefined)
      } catch {
        return { ...row, pinned: !!row.pinned }
      }
    }
    return { ...row, pinned: cache.get(name) ?? !!row.pinned }
  }

  function setPin(scope: string, platform: string, id: string, pinned: boolean) {
    try {
      localStorage.setItem(key(scope, platform, id), pinned ? '1' : '0')
      pinError.value = ''
      revision.value++
    } catch {
      pinError.value = '浏览器无法保存置顶设置。'
    }
  }
  return { withPin, setPin, pinError }
}
