<script setup lang="ts">
import ZoomSurface from './ZoomSurface.vue'
import { inject, computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { FileText, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-vue-next'

const workspaceBase=inject('sharedWorkspaceBase','/api/shared/workspace')
const props = defineProps<{ shared?:boolean; threadId: string; token: string; generation: string; name: string; source?: string }>()
const item = ref<HTMLLIElement>()
const dialog = ref<HTMLDialogElement>()
const visible = ref(false)
const opened = ref(false)
const zoom = ref(false)
const failure = ref<'retry' | 'missing'>()
const url = ref('')
const aspect = ref<string>()
function rememberSize(event: Event) {
  const image = event.target as HTMLImageElement
  if (props.source && image.naturalWidth && image.naturalHeight)
    aspect.value = image.naturalWidth + ' / ' + image.naturalHeight
}
const active = computed(() => (visible.value || opened.value) && !failure.value)
let observer: IntersectionObserver | undefined

onMounted(() => {
  if (!item.value || !window.IntersectionObserver) return
  observer = new IntersectionObserver(([entry]) => { visible.value = entry.isIntersecting })
  observer.observe(item.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  dialog.value?.close()
})

watchEffect(onCleanup => {
  if (!active.value) return
  const { threadId, token, generation } = props
  if (typeof threadId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(threadId) ||
      typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token)) {
    failure.value = 'missing'
    return
  }
  const controller = new AbortController()
  const { signal } = controller
  onCleanup(() => {
    controller.abort()
    if (url.value) URL.revokeObjectURL(url.value)
    url.value = ''
  })
  const path = (props.shared ? workspaceBase : '/api/owner') + '/threads/' + threadId + '/images/' + token + (props.shared ? '?generation='+encodeURIComponent(generation) : '')
  void fetch(path, {
    headers: { 'X-Mobile-Request': '1', 'X-Owner-Generation': generation },
    credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', signal
  }).then(async response => {
    if (signal.aborted) return
    const limit = 8 * 1024 * 1024
    if (!response.ok || Number(response.headers.get('Content-Length')) > limit) {
      controller.abort()
      failure.value = response.status >= 500 || response.status === 429 || response.status === 408 ? 'retry' : 'missing'
      return
    }
    const image = await response.blob()
    if (signal.aborted) return
    if (!image.size || image.size > limit || !/^image\/(?:png|jpeg|gif|webp)$/.test(image.type)) {
      failure.value = 'missing'
      return
    }
    url.value = URL.createObjectURL(image)
  }).catch(() => {
    if (!signal.aborted) failure.value = 'retry'
  })
}, { flush: 'sync' })

function preview() {
  if (!dialog.value || !url.value) return
  zoom.value = false
  dialog.value.showModal()
  opened.value = true
}
function imageError(event: Event) {
  if ((event.target as HTMLImageElement).src !== url.value) return
  dialog.value?.close()
  failure.value = 'missing'
}
</script>

<template>
  <li ref="item" :class="failure === 'missing' ? 'sent-file' : 'sent-picture'" :style="{aspectRatio:aspect}">
    <template v-if="failure === 'missing'"><FileText :size="15" />{{ name }}</template>
    <button v-else-if="failure === 'retry'" type="button" class="sent-retry" :aria-label="'重试加载 · ' + name"
      :title="name" @click="failure = undefined"><RotateCw :size="18" />重试</button>
    <span v-else-if="!url" class="sent-placeholder" :title="name">{{ name }}</span>
    <template v-else>
      <button type="button" class="sent-thumbnail" :data-source="source" :aria-label="'查看大图 · ' + name" :title="name" @click="preview">
        <img :key="url" :src="url" :alt="name" decoding="async" @load="rememberSize" @error="imageError" />
      </button>
      <dialog ref="dialog" class="picture-preview" aria-label="图片预览" @close="opened = false" @click.self="dialog?.close()">
        <div class="picture-controls">
          <span>{{ name }}</span>
          <button type="button" :aria-label="zoom ? '适合屏幕' : '查看原尺寸'" @click="zoom = !zoom">
            <ZoomOut v-if="zoom" /><ZoomIn v-else />
          </button>
          <button type="button" aria-label="关闭图片" @click="dialog?.close()"><X /></button>
        </div>
        <ZoomSurface v-model:zoom="zoom" v-if="opened" class="picture-scroll" :class="{ original: zoom }" @dismiss="dialog?.close()">
          <img :src="url" :alt="name" @error="imageError" />
        </ZoomSurface>
      </dialog>
    </template>
  </li>
</template>

<style scoped>
:global(.sent-files.sent-files--pictures) { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; max-width: 100%; }
.sent-picture { flex: 0 0 72px; width: 72px; height: 72px; }
.sent-placeholder, .sent-retry { display: grid; place-content: center; width: 100%; height: 100%; padding: 6px; border: 1px solid var(--line); border-radius: 9px; color: var(--muted); background: transparent; font-size: 12px; }
.sent-placeholder { display: block; line-height: 58px; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.sent-retry { gap: 4px; justify-items: center; cursor: pointer; }
.sent-thumbnail { display: block; width: 72px; height: 72px; padding: 0; border: 1px solid var(--line); border-radius: 9px; overflow: hidden; background: transparent; cursor: zoom-in; }
.sent-thumbnail img { display: block; width: 100%; height: 100%; object-fit: contain; }
.picture-preview { width: 100%; height: 100dvh; max-width: none; max-height: none; margin: 0; border: 0; padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom); color: white; background: #111715; }
.picture-preview[open] { display: flex; flex-direction: column; }
.picture-controls { display: flex; align-items: center; padding: 6px 12px; gap: 4px; }
.picture-controls span { flex: 1; min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.picture-controls button { color: white; border: 0; background: transparent; width: 44px; height: 44px; }
.picture-scroll { display: flex; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.picture-scroll img { margin: auto; flex: none; max-width: 100%; max-height: 100%; object-fit: contain; }
.original img { max-width: none; max-height: none; }
</style>
