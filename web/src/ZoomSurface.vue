<script setup lang="ts">
import { ref, watch } from 'vue'

// Resize the actual SVG/image viewport so the browser paints at the new
// resolution. A transformed thumbnail can stay rasterized on mobile.
const zoom = defineModel<boolean>('zoom', {required:true})
const emit = defineEmits<{dismiss:[]}>()
const surface = ref<HTMLElement>()
type Point = {x:number; y:number}
const pointers = new Map<number, Point>()
const point = (e:PointerEvent) => ({x:e.clientX, y:e.clientY})
const distance = (a:Point, b:Point) => Math.hypot(a.x-b.x, a.y-b.y)
const middle = (a:Point, b:Point) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2})
let start:Point | undefined
let lastTap:Point | undefined
let lastTime = 0
let moved = false
let background = false
function reset() {
  const el = surface.value
  const picture = el?.firstElementChild as HTMLElement | undefined
  if (picture) {
    picture.style.removeProperty('width')
    delete picture.dataset.scaled
  }
  el?.scrollTo(0,0)
}
watch(zoom, value => { if (!value) reset() })
function down(e:PointerEvent) {
  if (e.button !== 0 || pointers.size >= 2) return
  surface.value?.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId,point(e))
  start = point(e)
  moved = pointers.size > 1
  background = e.target === surface.value
}
function resize(ratio:number, from:Point, to:Point) {
  const el = surface.value!
  const picture = el.firstElementChild as HTMLElement
  const rect = picture.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const fit = Math.min(el.clientWidth, el.clientHeight * rect.width / rect.height)
  const natural = picture instanceof HTMLImageElement ? picture.naturalWidth : Number(picture.dataset.width)
  const min = Math.min(fit, natural || fit)
  const width = Math.min(Math.max(natural || 0, fit*8), Math.max(min, rect.width*ratio))
  if (width <= min + 0.5) {
    zoom.value = false
    reset()
    return
  }
  zoom.value = true
  picture.dataset.scaled = ''
  picture.style.width = width + 'px'
  const next = picture.getBoundingClientRect()
  el.scrollLeft += next.left + (from.x-rect.left)*next.width/rect.width - to.x
  el.scrollTop += next.top + (from.y-rect.top)*next.height/rect.height - to.y
}
function move(e:PointerEvent) {
  const before = pointers.get(e.pointerId)
  if (!before || !start) return
  const after = point(e)
  if (!moved && distance(start,after)<4) return
  moved = true
  pointers.set(e.pointerId,after)
  if (pointers.size === 1) {
    surface.value?.scrollBy(before.x-after.x,before.y-after.y)
    return
  }
  const other = [...pointers.values()].find(p => p !== after)!
  resize(distance(after,other)/Math.max(1,distance(before,other)), middle(before,other), middle(after,other))
}
function up(e:PointerEvent) {
  if (!pointers.delete(e.pointerId) || moved || !start) return
  const now = performance.now()
  if (lastTap && now-lastTime < 350 && distance(lastTap,start)<32) {
    zoom.value = false
    reset()
    lastTap = undefined
  } else {
    if (background) return emit('dismiss')
    lastTap = start
    lastTime = now
    zoom.value = !zoom.value
  }
}
function wheel(e:WheelEvent) {
  if (!e.ctrlKey && !e.metaKey) return
  e.preventDefault()
  const p = {x:e.clientX,y:e.clientY}
  resize(Math.exp(-e.deltaY/300),p,p)
}
</script>

<template>
  <div ref="surface" class="zoom-surface" @pointerdown="down" @pointermove="move"
    @pointerup="up" @lostpointercapture="pointers.delete($event.pointerId)"
    @pointercancel="pointers.delete($event.pointerId)" @dragstart.prevent @wheel="wheel">
    <slot />
  </div>
</template>

<style scoped>
.zoom-surface { touch-action: none; user-select: none; -webkit-user-select: none; }
.zoom-surface > :deep([data-scaled]) { max-width: none; max-height: none; height: auto; }
</style>
