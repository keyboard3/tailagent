<script setup lang="ts">
import { ArrowUp } from 'lucide-vue-next'
import type { Suggestion } from './suggestion'

defineProps<{ actions: Suggestion[] }>()
const emit = defineEmits<{ agree: [text: string] }>()
</script>

<template>
  <div class="suggestion-actions" role="group" aria-label="建议的下一步">
    <button v-for="action in actions" :key="action.id" type="button" class="quick-agree"
      :class="{ 'choice-card': action.id }" title="发送选择并保留草稿" @click.stop="emit('agree', action.text)">
      <template v-if="action.id"><strong>{{ action.id }}</strong><span>{{ action.label }}</span></template>
      <template v-else>{{ action.label }}</template>
      <ArrowUp :size="15" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.suggestion-actions { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; gap: 6px; margin-top: 12px; }
.quick-agree { display: inline-flex; align-items: center; gap: 8px; min-height: 42px; padding: 0 16px;
  border: 1px solid color-mix(in srgb, var(--green) 25%, transparent);
  border-radius: 22px; color: var(--green); background: var(--control-active); font-size: 14px;
  font-weight: 600; cursor: pointer; touch-action: manipulation; }
.choice-card { width: 100%; min-width: 0; box-sizing: border-box; padding: 9px 12px;
  border-radius: 12px; background: var(--surface); font-size: 13px; line-height: 1.5; text-align: left; }
.choice-card span { flex: 1; min-width: 0; overflow-wrap: anywhere; color: var(--ink); font-weight: 500; }
.choice-card svg { flex: none; }
.quick-agree:hover { background: var(--control-active); }
.quick-agree:active { transform: scale(.99); }
.quick-agree:focus-visible { outline: 2px solid var(--green); outline-offset: 3px; }
</style>
