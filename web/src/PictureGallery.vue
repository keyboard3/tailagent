<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-vue-next'
import ZoomSurface from './ZoomSurface.vue'
import { galleryKey, type Picture } from './pictureGallery'

const parent = inject(galleryKey, null)
const registered = new Set<Picture>()
const slides = shallowRef<Picture[]>([])
const index = ref(0)
const current = computed(()=>slides.value[index.value])
const dialog = ref<HTMLDialogElement>()
const zoom = ref(false)
const track = ref<HTMLElement>()
let offset = 0
let animation: Animation | undefined
// Keep offscreen, lazy-loaded pictures available during a swipe.
watch(() => slides.value.slice(Math.max(0,index.value-1),index.value+2), (near, old) => {
  for (const picture of old) if (!near.includes(picture)) picture.select(false)
  for (const picture of near) if (!old.includes(picture)) picture.select(true)
}, {flush:'post'})

function drag(dx:number) {
  const el = track.value
  if (!el) return
  animation?.cancel()
  const limit = el.clientWidth
  offset = slides.value[index.value-Math.sign(dx)]
    ? Math.max(-limit, Math.min(limit, dx)) : 48*Math.tanh(dx/180)
  el.style.transform = offset ? `translateX(${offset}px)` : ''
}

function close() {
  dialog.value?.close()
  drag(0)
  slides.value = []
}
function move(step:number) {
  const el = track.value
  if (!el) return
  if (!slides.value[index.value+step]) step = 0
  // Recenter on the destination without changing the visible drag position.
  const from = offset + step*el.clientWidth
  drag(0)
  if (step) {
    zoom.value = false
    index.value += step
  }
  if (from && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    animation = el.animate([{transform:`translateX(${from}px)`},{transform:'translateX(0)'}],
      {duration:step ? 240 : 180, easing:'cubic-bezier(.22,.7,.25,1)'})
}
if (!parent) provide(galleryKey, {
  register: picture=>registered.add(picture),
  remove(picture) {
    registered.delete(picture)
    if (slides.value.includes(picture)) close()
  },
  async open(picture) {
    const ordered = [...registered].filter(p=>p.element() && !p.failed())
      .sort((a,b)=>a.element()!.compareDocumentPosition(b.element()!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    if (!ordered.includes(picture)) return
    slides.value = ordered
    index.value = ordered.indexOf(picture)
    zoom.value = false
    await nextTick()
    dialog.value?.showModal()
  }
})
watch(()=>current.value?.src(), ()=>{ zoom.value = false })
</script>

<template>
  <slot/>
  <Teleport v-if="!parent && current" to="body">
    <dialog ref="dialog" class="picture-preview" aria-label="图片预览" @close="close" @click.self="close"
      @keydown.left.prevent="move(-1)" @keydown.right.prevent="move(1)">
      <div class="picture-controls">
        <span>{{ current.name() }}</span>
        <output v-if="slides.length > 1">{{ index + 1 }} / {{ slides.length }}</output>
        <button type="button" :aria-label="zoom ? '适合屏幕' : '查看原尺寸'" @click="zoom = !zoom">
          <ZoomOut v-if="zoom"/><ZoomIn v-else/>
        </button>
        <button type="button" aria-label="关闭图片" autofocus @click="close"><X/></button>
      </div>
      <div ref="track" class="track">
        <ZoomSurface v-if="current.src()" :key="index" gallery v-model:zoom="zoom" class="picture-scroll"
          :class="{original:zoom}" @dismiss="close" @drag="drag" @navigate="move">
          <img :src="current.src()" :alt="current.name()" @error="close"/>
        </ZoomSurface>
        <p v-else role="status">{{ current.failed() ? '图片暂时无法加载' : '正在加载图片…' }}</p>
        <template v-for="step in [-1,1]" :key="step">
          <div v-if="slides[index+step]" class="neighbor" aria-hidden="true" :style="{left:step*100+'%'}">
            <img v-if="slides[index+step].src()" :src="slides[index+step].src()" alt=""/>
            <p v-else>{{ slides[index+step].failed() ? '图片暂时无法加载' : '正在加载图片…' }}</p>
          </div>
        </template>
      </div>
      <template v-if="slides.length > 1">
        <button class="previous" type="button" aria-label="上一张" :disabled="!index" @click="move(-1)"><ChevronLeft/></button>
        <button class="next" type="button" aria-label="下一张" :disabled="index === slides.length-1" @click="move(1)"><ChevronRight/></button>
      </template>
    </dialog>
  </Teleport>
</template>

<style scoped>
.picture-preview { box-sizing:border-box; position:fixed; inset:0; width:100%; height:100dvh; max-width:none; max-height:none; margin:0; border:0; padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom); color:white; background:#101010; overflow:hidden; overscroll-behavior:contain }
.picture-preview[open], .picture-controls { display:flex; align-items:center }
.picture-preview[open] { flex-direction:column; align-items:stretch }
.picture-controls { gap:4px; padding:6px 12px; font-size:14px }
.picture-controls span { flex:1; min-width:0; white-space:nowrap; text-overflow:ellipsis; overflow:hidden }
output { font-variant-numeric:tabular-nums; margin-inline:6px }
button { display:grid; place-items:center; color:white; border:0; background:transparent; width:44px; height:44px; border-radius:50%; cursor:pointer }
.previous,.next { position:absolute; top:50%; background:#1119 }
.previous { left:max(8px,env(safe-area-inset-left)) }
.next { right:max(8px,env(safe-area-inset-right)) }
button:disabled { visibility:hidden }
.track { position:relative; flex:1; min-height:0; display:flex; overflow:visible }
.neighbor { position:absolute; top:0; width:100%; height:100%; display:flex; pointer-events:none }
.picture-scroll { display:flex; flex:1; min-width:0; min-height:0; overflow:auto; overscroll-behavior:contain }
img { margin:auto; flex:none; max-width:100%; max-height:100%; object-fit:contain }
.original img { max-width:none; max-height:none }
p { margin:auto }
@media (pointer:coarse) { .previous,.next { top:auto; bottom:max(12px,env(safe-area-inset-bottom)) } }
</style>
