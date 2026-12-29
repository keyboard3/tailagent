<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { CircleMinus } from 'lucide-vue-next'

const props = defineProps<{ enabled: boolean; title: string }>()
const emit = defineEmits<{ dismiss: [] }>()
const offset = ref(0)
const leaving = ref(false)
let start: { id: number; x: number; y: number } | undefined
let moved = false
let timer = 0

function down(event: PointerEvent) {
  if (event.button !== 0 || start || leaving.value) return
  moved = false
  start = { id: event.pointerId, x: event.clientX, y: event.clientY }
  // Keep the click target on the original button for an ordinary tap.
  if (event.isTrusted) (event.target as Element).setPointerCapture(event.pointerId)
}
function move(event: PointerEvent) {
  if (!start || start.id !== event.pointerId) return
  const dx = start.x - event.clientX
  const dy = Math.abs(event.clientY - start.y)
  if (!moved) {
    if (Math.max(Math.abs(dx), dy) < 8) return
    moved = true
    if (dx <= dy * 1.25) { start = undefined; return }
  }
  if (props.enabled) offset.value = Math.max(0, dx)
}
function up(event: PointerEvent) {
  if (!start || start.id !== event.pointerId) return
  move(event)
  start = undefined
  if (offset.value >= 72) dismiss()
  else offset.value = 0
}
function cancel() {
  start = undefined
  offset.value = 0
}
function click(event: MouseEvent) {
  if (!leaving.value && (!moved || !event.detail)) return
  event.preventDefault()
  event.stopPropagation()
}
function dismiss() {
  if (!props.enabled || leaving.value) return
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return emit('dismiss')
  leaving.value = true
  timer = window.setTimeout(() => {
    leaving.value = false
    cancel()
    emit('dismiss')
  }, 180)
}
watch(() => props.enabled, () => {
  clearTimeout(timer)
  leaving.value = moved = false
  cancel()
})
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="quick-swipe" :class="{ leaving, dragging: offset && !leaving }"
    @keydown.delete.prevent="dismiss">
    <div class="quick-track">
      <span v-if="enabled" class="quick-hint" aria-hidden="true">移出</span>
      <div class="quick-slide" :style="{ '--offset': -offset + 'px' }" @pointerdown="down"
        @pointermove="move" @pointerup="up" @pointercancel="cancel" @lostpointercapture="cancel"
        @click.capture="click">
        <slot />
      </div>
      <button v-if="enabled" type="button" class="quick-dismiss" :aria-label="'从常用移出 ' + (title || '未命名会话')"
        title="从常用移出" @click="dismiss"><CircleMinus :size="16" aria-hidden="true" /></button>
    </div>
  </div>
</template>

<style scoped>
.quick-swipe { display: grid; grid-template-rows: 1fr; transition: grid-template-rows 180ms; }
.quick-track { position: relative; overflow: hidden; min-height: 0; border-radius: 12px; }
.quick-hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: end; padding: 0 16px;
  color: var(--muted); background: var(--control); font-size: 12px; }
.quick-slide { background: var(--raised); transform: translateX(var(--offset)); transition: transform 160ms;
  touch-action: pan-y pinch-zoom; user-select: none; -webkit-user-select: none; }
.dragging .quick-slide { transition: none; }
.leaving { grid-template-rows: 0fr; }
.leaving .quick-slide { transform: translateX(-100%); }
.quick-dismiss { position: absolute; top: 0; right: 0; bottom: 0; width: 36px; padding: 0; border: 0;
  display: grid; place-items: center; color: var(--muted); background: var(--raised); opacity: 0; pointer-events: none; }
.quick-dismiss:focus-visible { opacity: 1; pointer-events: auto; outline: 2px solid var(--green); outline-offset: -2px; }
@media (hover: hover) {
  .quick-swipe:not(.dragging, .leaving):hover .quick-dismiss { opacity: 1; pointer-events: auto; }
}
@media (prefers-reduced-motion: reduce) {
  .quick-swipe, .quick-slide { transition: none; }
}
</style>
