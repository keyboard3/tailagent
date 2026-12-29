<script setup lang="ts">
import PlatformMenu from './PlatformMenu.vue'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { ListPage } from './thread'
import App from './App.vue'
import OwnerSwitch from './OwnerSwitch.vue'
import ConnectionStatus from './ConnectionStatus.vue'
import ThreadLoading from './ThreadLoading.vue'
import { previews } from './previewCache'

const props = defineProps<{ handoff?: { threadId?: string; scope?: string } }>()
const emit = defineEmits<{ handoffComplete: [message?: string] }>()
const scope = ref('')
const error = ref('')
const diagnostics = ref(false)
const handoffStage = ref<'account' | 'list'>('account')
const handoffTarget = ref<string>()
let handoffUntil = props.handoff ? Date.now() + 30_000 : 0
let request: AbortController | undefined
let timer: ReturnType<typeof setInterval>
let handoffTimer: ReturnType<typeof setInterval>
let lastChange = 0
const hintKey = 'tailagent:windows:scope-hint'
let lastScope = ''
try { lastScope = sessionStorage.getItem(hintKey) || '' } catch { /* Memory only. */ }
const returning = ref(previews.hasDirectory(lastScope))
const firstPage = shallowRef<(ListPage & { scope: string; projects?: { key: string; name: string }[] | null })>()

function clear() {
  returning.value = previews.hasDirectory(lastScope)
  request?.abort()
  request = undefined
  firstPage.value = undefined
  handoffTarget.value = undefined
  scope.value = ''
  error.value = ''
  diagnostics.value = false
}

async function check() {
  if (request || document.hidden) return
  const handoff = scope.value ? undefined : props.handoff
  const current = new AbortController()
  request = current
  const timeout = setTimeout(() => current.abort(), handoff ? 12_000 : 60_000)
  try {
    // A hint can optimize the request, never authorize a preview. On a warm
    // return only check the active account before opening the read-only cache.
    if (!handoff && !scope.value && /^[\w-]{43}$/.test(lastScope) && !returning.value) {
      const response = await fetch('/api/threads?projects=1', {
        signal: current.signal, cache: 'no-store', headers: { 'x-mobile-scope': lastScope },
      })
      if (request !== current) return
      if (response.ok) {
        const page = await response.json()
        if (request !== current) return
        if (page.scope === lastScope && Array.isArray(page.threads)) {
          previews.activate(lastScope)
          firstPage.value = page
          scope.value = lastScope
          return
        }
      }
    }
    handoffStage.value = 'account'
    const response = await fetch('/api/scope', { signal: current.signal, cache: 'no-store' })
    const data = await response.json()
    if (request !== current) return
    if (!response.ok || typeof data.scope !== 'string' || !/^[\w-]{43}$/.test(data.scope)) {
      if ([401,403].includes(response.status)) previews.clear()
      throw new Error(data.message || '暂时无法确认当前账号，请重新加载。')
    }
    if (data.scope !== lastScope) { lastChange = 0; firstPage.value = undefined }
    if (handoff) {
      handoffStage.value = 'list'
      const list = await fetch('/api/threads?projects=1', {
        signal: current.signal, cache: 'no-store', headers: { 'x-mobile-scope': data.scope },
      })
      const page = await list.json()
      if (request !== current) return
      if (!list.ok || page.scope !== data.scope || !Array.isArray(page.threads)) {
        throw new Error('暂未取得电脑上当前账号的会话列表。')
      }
      firstPage.value = page
      handoffTarget.value = data.scope === handoff.scope ? handoff.threadId : undefined
    }
    previews.activate(data.scope)
    lastScope = data.scope
    try { sessionStorage.setItem(hintKey, lastScope) } catch { /* Memory only. */ }
    scope.value = data.scope
  } catch (failure) {
    if (request !== current) return
    clear()
    if (handoff && Date.now() < handoffUntil) return
    error.value = failure instanceof Error && !current.signal.aborted
      ? failure.message : '暂时无法确认当前账号，请重新加载。'
  } finally {
    clearTimeout(timeout)
    if (request === current) request = undefined
  }
}

function invalidate(message?: string) {
  if (!scope.value) return
  previews.clear()
  clear()
  const now = Date.now()
  if (message || now - lastChange < 30_000) {
    error.value = message || '访问范围反复变更，请检查 Desktop 后重试。'
    return
  }
  lastChange = now
  void check()
}

function retry() {
  clear()
  lastChange = 0
  if (props.handoff) handoffUntil = Date.now() + 30_000
  void check()
}

function visibility() {
  if (document.hidden) clear()
  else void check()
}

function resume(event: PageTransitionEvent) {
  if (event.persisted) visibility()
}

onMounted(() => {
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('pagehide', clear)
  window.addEventListener('pageshow', resume)
  timer = setInterval(() => { if (scope.value) void check() }, 60_000)
  handoffTimer = setInterval(() => {
    if (props.handoff && !scope.value && !error.value) void check()
  }, 2000)
  void check()
})

onBeforeUnmount(() => {
  clearInterval(timer)
  clearInterval(handoffTimer)
  document.removeEventListener('visibilitychange', visibility)
  window.removeEventListener('pagehide', clear)
  window.removeEventListener('pageshow', resume)
  clear()
})
</script>

<template>
  <App v-if="scope" :key="scope" :scope="scope" :first-page="firstPage"
    :handoff-returning="!!handoff" :handoff-thread-id="handoffTarget"
    @invalidate="invalidate" @handoff-complete="message => emit('handoffComplete', message)" />
  <main v-else-if="error" class="session" role="status">
      <PlatformMenu />
      <OwnerSwitch />
      <p>{{ error }}</p>
      <button class="text-button" @click="retry">重试</button>
      <button class="text-button" :aria-expanded="diagnostics" @click="diagnostics = !diagnostics">
        {{ diagnostics ? '收起诊断' : '连接诊断' }}
      </button>
      <ConnectionStatus v-if="diagnostics" embedded />
  </main>
  <main v-else-if="handoff || returning" class="returning" role="status">
    <img class="launch-mark" src="/mark.svg?v=2" width="72" height="72" alt="" />
    <strong class="launch-title">TailAgent</strong>
    {{ handoff ? (handoffStage === 'account' ? '正在核对电脑和当前账号…' : '正在同步电脑会话列表…') : '正在核对账号…' }}
  </main>
  <ThreadLoading v-else shell />
</template>

<style scoped>
.returning { display: grid; place-items: center; align-content: center; gap: 12px; min-height: 100dvh; font-size: 13px; color: var(--muted); }
@media (prefers-reduced-motion: no-preference) {
  .returning { animation: show-check .14s .18s backwards; }
  @keyframes show-check { from { opacity: 0; } to { opacity: 1; } }
}
.session { max-width: 480px; margin: auto; padding: 12vh 24px 32px; overflow-wrap: anywhere; }
.session .text-button { display: inline-flex; min-height: 44px; margin-right: 16px; }
</style>
