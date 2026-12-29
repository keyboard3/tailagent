<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import ZoomSurface from './ZoomSurface.vue'

const props = defineProps<{file: File}>()
const src = ref('')
const zoom = ref(false)
const failed = ref(false)
watchEffect(cleanup => {
  const url = URL.createObjectURL(props.file)
  src.value = url
  failed.value = zoom.value = false
  cleanup(() => URL.revokeObjectURL(url))
})
</script>

<template>
  <p v-if="failed" role="status">此浏览器无法预览这张图片。</p>
  <ZoomSurface v-else :key="src" v-model:zoom="zoom" class="attachment-surface">
    <img :src="src" :alt="file.name" :class="{zoom}" @error="failed = true">
  </ZoomSurface>
</template>

<style scoped>
.attachment-surface { display: flex; overflow: auto; max-height: 75dvh; overscroll-behavior: contain; }
img { flex: none; margin: auto; max-width: 100%; max-height: 75dvh; cursor: zoom-in; }
img.zoom { max-width: none; max-height: none; cursor: zoom-out; }
</style>
