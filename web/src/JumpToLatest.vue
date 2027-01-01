<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown } from 'lucide-vue-next'

const props = defineProps<{ message?: string | number; composerVisible: boolean }>()
const emit = defineEmits<{ follow: [] }>()
const anchor = ref<HTMLElement>()
const visible = ref(false)
const bright = ref(false)
const pending = ref(false)
let timeline: HTMLElement
let observer: ResizeObserver
let previous = 0
let idle: ReturnType<typeof setTimeout>
let frame = 0

function measure() {
  const height = timeline.clientHeight
  const distance = timeline.scrollHeight - timeline.scrollTop - height
  if (!height || distance < height * .5) {
    visible.value = bright.value = false
  } else if (distance > height * 1.5) {
    visible.value = true
  }
  if (distance <= 4) pending.value = false
}

watch(() => props.message, (next, last) => {
  if (visible.value && next != null && last != null) pending.value = true
})

function scroll() {
  measure()
  const top = timeline.scrollTop
  if (top === previous) return
  bright.value = visible.value && top > previous
  previous = top
  clearTimeout(idle)
  if (bright.value) idle = setTimeout(() => { bright.value = false }, 2000)
}

function cancel() {
  cancelAnimationFrame(frame)
  frame = 0
}

function jump() {
  if (frame) return
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return emit('follow')
  const start = performance.now()
  const from = timeline.scrollTop
  function step(now: number) {
    const progress = Math.max(0, (now - start) / 280)
    if (progress >= 1) {
      frame = 0
      emit('follow')
      return
    }
    const end = timeline.scrollHeight - timeline.clientHeight
    timeline.scrollTop = end - (end - from) * (1 - progress) ** 3
    frame = requestAnimationFrame(step)
  }
  frame = requestAnimationFrame(step)
}

const interrupts = ['pointerdown', 'touchstart', 'wheel', 'keydown']
onMounted(() => {
  timeline = anchor.value!.parentElement!
  previous = timeline.scrollTop
  timeline.addEventListener('scroll', scroll, { passive: true })
  for (const event of interrupts) timeline.addEventListener(event, cancel, { passive: true })
  observer = new ResizeObserver(measure)
  observer.observe(timeline)
  observer.observe(anchor.value!.previousElementSibling!)
})
onBeforeUnmount(() => {
  cancel()
  clearTimeout(idle)
  observer.disconnect()
  timeline.removeEventListener('scroll', scroll)
  for (const event of interrupts) timeline.removeEventListener(event, cancel)
})
</script>

<template>
  <div ref="anchor" class="latest-anchor" :class="{ covered: composerVisible }">
    <button v-if="visible" type="button" class="jump-button" :class="{ bright, pending }"
      :aria-label="pending ? '回到底部，有新消息' : '回到底部'" title="回到底部" @click.stop="jump">
      <ArrowDown :size="20" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.latest-anchor { position: sticky; bottom: 0; height: 0; z-index: 3; overflow-anchor: none; }
.latest-anchor.covered { visibility: hidden; }
/* Wait for the composer to slide away, but hide immediately when it returns. */
@media (prefers-reduced-motion: no-preference) {
  .latest-anchor:not(.covered) { transition: visibility 0s 180ms; }
}
.latest-anchor .jump-button {
  position: absolute; right: max(16px, env(safe-area-inset-right)); bottom: max(12px, env(safe-area-inset-bottom));
  display: grid; place-items: center; width: 40px; height: 40px; padding: 0;
  border-radius: 50%; border: 1px solid var(--line); color: var(--ink);
  background: color-mix(in srgb, var(--surface) 85%, transparent);
  backdrop-filter: blur(12px); box-shadow: 0 2px 10px #0002; cursor: pointer;
  opacity: .4; transition: opacity .18s ease;
}
.latest-anchor .bright { opacity: .85; }
.latest-anchor button:focus-visible, .latest-anchor button:active { opacity: 1; }
.pending::after {
  content: ''; position: absolute; right: 1px; top: 1px; width: 8px; height: 8px;
  border-radius: 50%; background: #3285ff; border: 1px solid var(--surface);
}
@media (prefers-reduced-motion: reduce) { .latest-anchor .jump-button { transition: none; } }
</style>
