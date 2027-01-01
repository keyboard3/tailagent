import { computed, shallowRef } from 'vue'
import type FilePreview from './FilePreview.vue'

type Payload = { path: string; threadId: string; platform?: string; confirmed?: boolean }

export function useFilePreview(session: () => {
  threadId?: string
  platform?: string
  generation?: string
  epoch?: string
  base: string
} | undefined) {
  const filePreview = shallowRef<InstanceType<typeof FilePreview>>()
  const target = computed(session)
  const previewKey = computed(() => target.value?.threadId ? JSON.stringify(target.value) : '')
  const openFile = computed(() => {
    const { threadId, platform } = target.value ?? {}
    if (!threadId) return
    return (path: string) => filePreview.value?.open(path, threadId, platform)
  })
  function requestPreview(payload: Payload) {
    const current = target.value
    if (!current?.threadId || payload.threadId !== current.threadId || payload.platform !== current.platform) {
      throw new Error('会话已切换，请重新打开文件。')
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Mobile-Request': '1'
    }
    if (current.generation) headers['X-Owner-Generation'] = current.generation
    return fetch(current.base + '/file-preview', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      credentials: current.generation ? 'same-origin' : 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(30000)
    })
  }
  return { filePreview, previewKey, openFile, requestPreview }
}
