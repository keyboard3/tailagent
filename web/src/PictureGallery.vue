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

function close() {
  dialog.value?.close()
  current.value?.select(false)
  slides.value = []
}
function move(step:number) {
  const next = index.value + step
  if (!slides.value[next]) return
  current.value?.select(false)
  zoom.value = false
  index.value = next
  current.value.select(true)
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
    picture.select(true)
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
      <ZoomSurface v-if="current.src()" :key="index" gallery v-model:zoom="zoom" class="picture-scroll"
        :class="{original:zoom}" @dismiss="close" @navigate="move">
        <img :src="current.src()" :alt="current.name()" @error="close"/>
      </ZoomSurface>
      <p v-else role="status">{{ current.failed() ? '图片暂时无法加载' : '正在加载图片…' }}</p>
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
.picture-scroll { display:flex; flex:1; min-height:0; overflow:auto; overscroll-behavior:contain }
img { margin:auto; flex:none; max-width:100%; max-height:100%; object-fit:contain }
.original img { max-width:none; max-height:none }
p { margin:auto }
@media (pointer:coarse) { .previous,.next { top:auto; bottom:max(12px,env(safe-area-inset-bottom)) } }
</style>
