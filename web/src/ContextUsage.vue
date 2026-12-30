<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{ used?: number; size?: number }>()
const open = ref(false)
const usage = computed(() => {
  const { used, size } = props
  if (used == null || size == null || !Number.isSafeInteger(used) || !Number.isSafeInteger(size)
    || used < 0 || size <= 0 || used > size) return
  const percent = Math.round(100 * used / size)
  return { fraction: used / size, label: '上下文已用 ' + percent + '%',
    counts: used.toLocaleString('zh-CN') + ' / ' + size.toLocaleString('zh-CN') + ' tokens' }
})
watch(() => !!usage.value, () => { open.value = false })
</script>

<template>
  <span v-if="usage" class="context-usage" @keydown.esc.stop="open = false">
    <button type="button" :aria-label="usage.label + '，' + usage.counts" :aria-expanded="open"
      @click="open = !open" @blur="open = false">
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle class="track" cx="10" cy="10" r="7.5" />
        <circle cx="10" cy="10" r="7.5" pathLength="1" :stroke-dasharray="usage.fraction + ' 1'" transform="rotate(-90 10 10)" />
      </svg>
    </button>
    <span class="usage-detail" :class="{ open }" aria-hidden="true">{{ usage.label }}<small>{{ usage.counts }}</small></span>
  </span>
</template>

<style scoped>
.context-usage { position: relative; display: inline-flex; flex: none; align-self: center; }
button { display: grid; place-items: center; width: 32px; min-height: 36px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
circle { stroke: currentColor; stroke-width: 2.4; }
.track { opacity: .24; }
.usage-detail { display: none; position: absolute; z-index: 5; bottom: 100%; right: 0; width: max-content; padding: 8px 10px;
  border: 1px solid var(--line); border-radius: 9px; background: var(--base); color: var(--ink); font-size: 13px; line-height: 1.5; white-space: nowrap; }
small { display: block; color: var(--muted); font-size: 12px; }
.usage-detail.open, button:focus-visible + .usage-detail { display: block; }
@media (hover: hover) { .context-usage:hover .usage-detail { display: block; } }
</style>
