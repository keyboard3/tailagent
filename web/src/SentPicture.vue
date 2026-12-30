<script setup lang="ts">
import { usePicture } from './pictureGallery'
import { inject, computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { FileText, RotateCw } from 'lucide-vue-next'

const workspaceBase=inject('sharedWorkspaceBase','/api/shared/workspace')
const props = defineProps<{ shared?:boolean; threadId: string; token: string; generation: string; name: string; source?: string }>()
const item = ref<HTMLLIElement>()
const visible = ref(false)
const opened = ref(false)
const failure = ref<'retry' | 'missing'>()
const url = ref('')
const preview = usePicture(item, ()=>url.value, ()=>props.name, ()=>!!failure.value, active=>opened.value=active)
const active = computed(() => (visible.value || opened.value) && !failure.value)
let observer: IntersectionObserver | undefined

onMounted(() => {
  if (!item.value || !window.IntersectionObserver) { visible.value=true; return }
  observer = new IntersectionObserver(([entry]) => { visible.value = entry.isIntersecting })
  observer.observe(item.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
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

function imageError(event: Event) {
  if ((event.target as HTMLImageElement).src !== url.value) return
  failure.value = 'missing'
}
</script>

<template>
  <li ref="item" :class="failure === 'missing' ? 'sent-file' : 'sent-picture'">
    <template v-if="failure === 'missing'"><FileText :size="15" />{{ name }}</template>
    <button v-else-if="failure === 'retry'" type="button" class="sent-retry" :aria-label="'重试加载 · ' + name"
      :title="name" @click="failure = undefined"><RotateCw :size="18" />重试</button>
    <span v-else-if="!url" class="sent-placeholder" :title="name">{{ name }}</span>
    <template v-else>
      <button type="button" class="sent-thumbnail" :data-source="source" :aria-label="'查看大图 · ' + name" :title="name" @click="preview">
        <img :key="url" :src="url" :alt="name" decoding="async" @error="imageError" />
      </button>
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
</style>
