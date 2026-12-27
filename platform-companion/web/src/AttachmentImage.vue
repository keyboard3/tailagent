<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import { ImageOff } from 'lucide-vue-next'

const props = defineProps<{ file: File; maxSide: number }>()
const canvas = ref<HTMLCanvasElement>()
const failed = ref(false)

watchEffect(onCleanup => {
  const target = canvas.value
  if (!target) return
  const { file, maxSide } = props
  let cancelled = false
  onCleanup(() => { cancelled = true })
  failed.value = false
  void createImageBitmap(file).then(image => {
    try {
      if (cancelled) return
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height))
      target.width = Math.max(1, Math.round(image.width * scale))
      target.height = Math.max(1, Math.round(image.height * scale))
      const context = target.getContext('2d')
      if (!context) throw new Error()
      context.drawImage(image, 0, 0, target.width, target.height)
    } finally {
      image.close()
    }
  }).catch(() => { if (!cancelled) failed.value = true })
}, { flush: 'post' })
</script>

<template>
  <canvas v-show="!failed" ref="canvas" role="img" :aria-label="file.name"></canvas>
  <ImageOff v-if="failed && maxSide <= 200" :size="20" aria-label="无法预览" />
  <p v-else-if="failed" role="status">此浏览器无法预览这张图片。</p>
</template>
