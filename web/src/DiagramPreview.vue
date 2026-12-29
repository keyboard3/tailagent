<script setup lang="ts">
import { nextTick, ref } from 'vue'
import ZoomSurface from './ZoomSurface.vue'
import { X, ZoomIn, ZoomOut } from 'lucide-vue-next'

const dialog = ref<HTMLDialogElement>()
const canvas = ref<HTMLDivElement>()
const zoom = ref(false)

async function open(source: SVGSVGElement, event: MouseEvent) {
  const host = canvas.value
  if (!host || !dialog.value) return
  // Isolate marker IDs from the original diagram, without parsing the message again.
  const root = host.shadowRoot ?? host.attachShadow({mode:'open'})
  const svg = source.cloneNode(true) as SVGSVGElement
  svg.style.cssText = 'display:block;width:100%;height:auto'
  const style = getComputedStyle(source)
  host.style.fontSize = style.fontSize
  host.style.fontFamily = style.fontFamily
  const bounds = source.getBoundingClientRect()
  const x = event.detail ? (event.clientX - bounds.left) / bounds.width : 0.5
  const y = event.detail ? (event.clientY - bounds.top) / bounds.height : 0.5
  const width = Number(source.getAttribute('width')) || source.viewBox.baseVal.width
  host.dataset.width = String(width)
  host.style.setProperty('--natural', width + 'px')
  host.style.setProperty('--ratio', String(source.viewBox.baseVal.width / source.viewBox.baseVal.height))
  root.replaceChildren(svg)
  zoom.value = true
  dialog.value.showModal()
  await nextTick()
  const viewport = host.parentElement
  if (viewport) viewport.scrollTo(x*host.clientWidth - viewport.clientWidth/2, y*host.clientHeight - viewport.clientHeight/2)
}
defineExpose({open})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" aria-label="图表预览" class="diagram-viewer" @close="zoom = false; canvas?.shadowRoot?.replaceChildren()">
      <header>
        <span>Mermaid</span>
        <button type="button" :aria-label="zoom ? '适合屏幕' : '放大图表'" @click="zoom = !zoom">
          <ZoomOut v-if="zoom" /><ZoomIn v-else />
        </button>
        <button type="button" aria-label="关闭图表" @click="dialog?.close()"><X /></button>
      </header>
      <ZoomSurface v-model:zoom="zoom" class="diagram-scroll" @dismiss="dialog?.close()">
        <div ref="canvas" class="diagram-canvas" :class="{zoom}"></div>
      </ZoomSurface>
    </dialog>
  </Teleport>
</template>

<style scoped>
.diagram-viewer {
  box-sizing: border-box; width: 100%; height: 100dvh; max-width: none; max-height: none;
  margin: 0; border: 0; padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
  background: #111715; color: white;
}
.diagram-viewer[open] { display: flex; flex-direction: column; }
header { display: flex; align-items: center; padding: 6px 12px; }
span { flex: 1; }
button { display: grid; place-items: center; width: 44px; height: 44px; border: 0; color: inherit; background: transparent; }
.diagram-scroll { display: flex; flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; container-type: size; }
.diagram-canvas { margin: auto; flex: none; width: min(100%, var(--natural), calc(100cqh * var(--ratio))); background: white; color: #111; cursor: zoom-in; }
.diagram-canvas.zoom { width: max(min(180%, calc(var(--natural) * 2)), var(--natural)); cursor: zoom-out; }
</style>
