<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url'

GlobalWorkerOptions.workerSrc = worker
const props = defineProps<{ bytes: Uint8Array }>()
const canvas = ref<HTMLCanvasElement>()
const page = ref(1), total = ref(0), busy = ref(true), failed = ref(false)
let document: PDFDocumentProxy | undefined
const task = getDocument({data:props.bytes.slice(), isEvalSupported:false, useWasm:false, maxImageSize:24_000_000})
onBeforeUnmount(() => { void task.destroy() })

async function draw(n: number) {
  busy.value = true
  try {
    document ??= await task.promise
    total.value = document.numPages
    const sheet = await document.getPage(n)
    const target = canvas.value
    if (!target) return
    const {width,height} = sheet.getViewport({scale:1})
    const scale = Math.min(2.5, 4096/Math.max(width,height))
    const viewport = sheet.getViewport({scale})
    target.width = viewport.width
    target.height = viewport.height
    await sheet.render({canvas:target, viewport}).promise
    sheet.cleanup()
    page.value = n
  } catch { failed.value = true }
  finally { busy.value = false }
}
onMounted(() => draw(1))
</script>
<template>
  <p v-if="failed" role="alert">无法显示此 PDF，请检查文件是否加密或损坏。</p>
  <template v-else>
    <nav aria-label="PDF 翻页">
      <button :disabled="busy || page === 1" @click="draw(page-1)">上一页</button>
      <span aria-live="polite">{{ busy ? '正在绘制…' : page+' / '+total }}</span>
      <button :disabled="busy || page >= total" @click="draw(page+1)">下一页</button>
    </nav>
    <div><canvas ref="canvas" /></div>
  </template>
</template>
<style scoped>
nav {display:flex;justify-content:center;align-items:center;gap:16px;padding:6px}
button {background:none;border:0;color:inherit;padding:10px;cursor:pointer}
button:disabled {opacity:.4}
div {overflow:auto;flex:1;padding:12px;background:var(--control,#eee)}
canvas {display:block;margin:auto;max-width:100%;height:auto}
</style>
