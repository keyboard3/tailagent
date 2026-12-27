<script setup lang="ts">
import { ArrowUp } from 'lucide-vue-next'
defineEmits<{ agree: [] }>()
</script>

<template>
  <button type="button" class="quick-agree" title="发送“同意”，保留原草稿" @click.stop="$emit('agree')">
    同意 <ArrowUp :size="15" aria-hidden="true" />
  </button>
</template>

<style scoped>
.quick-agree { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 16px;
  margin-top: 12px; border: 1px solid color-mix(in srgb, var(--green) 25%, transparent);
  border-radius: 22px; color: var(--green); background: var(--control-active); font-size: 14px;
  font-weight: 600; cursor: pointer; touch-action: manipulation; }
.quick-agree:active { transform: scale(.97); }
.quick-agree:focus-visible { outline: 2px solid var(--green); outline-offset: 3px; }
</style>
