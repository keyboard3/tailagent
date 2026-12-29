<script setup lang="ts">
import ZoomSurface from './ZoomSurface.vue'
import { inject, computed, ref, watch } from 'vue'
import { X, ZoomIn, ZoomOut } from 'lucide-vue-next'

type Picture = { url: string; alt: string }
const workspaceBase=inject('sharedWorkspaceBase','/api/shared/workspace')
const props = defineProps<{ threadId: string; sharedGeneration?:string; scope?: string; images?: Picture[] }>()
const sources = computed(() => (props.images ?? []).filter(image => {
  const prefix = (props.sharedGeneration ? '/api/shared/workspace' : '/api') + '/threads/' + props.threadId + '/images/'
  const suffix = props.sharedGeneration ? '?generation=' + encodeURIComponent(props.sharedGeneration) : props.scope ? '?scope=' + encodeURIComponent(props.scope) : ''
  if (!image.url.startsWith(prefix) || !image.url.endsWith(suffix)) return false
  return /^[a-zA-Z0-9_-]{32}$/.test(image.url.slice(prefix.length, image.url.length - suffix.length))
 }).map(image=>props.sharedGeneration ? {...image,url:workspaceBase+image.url.slice('/api/shared/workspace'.length)} : image))
const dialog = ref<HTMLDialogElement>()
const current = ref<Picture>()
const zoom = ref(false)
const failed = ref(new Set<string>())
function preview(picture: Picture) {
  current.value = picture
  zoom.value = false
  dialog.value?.showModal()
}
watch(sources, list => {
  if (current.value && !list.some(i => i.url === current.value?.url)) dialog.value?.close()
})
</script>
<template>
  <div v-if="sources.length" class="chat-pictures">
    <template v-for="image in sources" :key="image.url">
      <p v-if="failed.has(image.url)" class="image-error">{{ image.alt || '图片' }}暂时无法加载</p>
      <button v-else type="button" class="chat-thumbnail" :aria-label="'查看大图 · ' + (image.alt || '图片')" @click="preview(image)">
        <img :src="image.url" :alt="image.alt || '会话图片'" loading="lazy" decoding="async" @error="failed.add(image.url)" />
      </button>
    </template>
    <dialog ref="dialog" class="picture-preview" aria-label="图片预览" @close="current = undefined" @click.self="dialog?.close()">
      <div v-if="current" class="picture-controls">
        <span>{{ current.alt }}</span>
        <button type="button" :aria-label="zoom ? '适合屏幕' : '查看原尺寸'" @click="zoom = !zoom">
          <ZoomOut v-if="zoom" /><ZoomIn v-else />
        </button>
        <button type="button" aria-label="关闭图片" @click="dialog?.close()"><X /></button>
      </div>
      <ZoomSurface v-model:zoom="zoom" v-if="current" class="picture-scroll" :class="{ original: zoom }" @dismiss="dialog?.close()">
        <img :src="current.url" :alt="current.alt" @error="dialog?.close(); failed.add(current.url)" />
      </ZoomSurface>
    </dialog>
  </div>
</template>
<style scoped>
.chat-pictures { display: grid; grid-template-columns: minmax(0,1fr); gap: 8px; margin-top: 8px; max-width: 100%; }
.chat-thumbnail { display: block; width: fit-content; max-width: 100%; border: 1px solid var(--line); padding: 0; border-radius: 12px; overflow: hidden; background: #f5f6f2; cursor: zoom-in; }
.chat-thumbnail img { display: block; max-width: 100%; height: auto; }
:is(.phone-message--user, .user-message) .chat-pictures {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
}
:is(.phone-message--user, .user-message) .chat-thumbnail {
  width: 72px;
  height: 72px;
}
:is(.phone-message--user, .user-message) .chat-thumbnail img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.image-error { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.picture-preview { width: 100%; height: 100dvh; max-width: none; max-height: none; margin: 0; border: 0; padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom); color: white; background: #111715; }
.picture-preview[open] { display: flex; flex-direction: column; }
.picture-controls { display: flex; align-items: center; padding: 6px 12px; gap: 4px; }
.picture-controls span { flex: 1; min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.picture-controls button { color: white; border: 0; background: transparent; width: 44px; height: 44px; }
.picture-scroll { display: flex; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.picture-scroll img { margin: auto; flex: none; max-width: 100%; max-height: 100%; object-fit: contain; }
.original img { max-width: none; max-height: none; }
</style>
