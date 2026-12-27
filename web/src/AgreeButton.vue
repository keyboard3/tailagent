<script setup lang="ts">
import { ref, watch } from 'vue'
import { ArrowUp } from 'lucide-vue-next'
import type { Suggestion } from './suggestion'
import ConfirmReply from './ConfirmReply.vue'

const props = defineProps<{ actions: Suggestion[]; draft?: string }>()
const emit = defineEmits<{ agree: [text: string] }>()
const pending = ref<Suggestion>()
watch(() => [props.draft, JSON.stringify(props.actions)], () => { pending.value = undefined }, { flush: 'sync' })
function choose(choice: Suggestion) {
  pending.value = choice.confirm ? choice : undefined
  if (!choice.confirm) emit('agree', choice.text)
}
function confirm() {
  const choice = pending.value
  pending.value = undefined
  if (choice && props.actions.some(a => a.confirm && a.text === choice.text && a.label === choice.label)) emit('agree', choice.text)
}
</script>

<template>
  <div class="suggestion-actions" role="group" aria-label="建议的下一步">
    <template v-for="action in actions" :key="action.id">
      <button type="button" class="quick-agree"
        :class="{ 'choice-card': action.id }" :aria-expanded="action.confirm ? pending?.id === action.id : undefined"
        :title="action.confirm ? '确认后发送选择' : '发送选择并保留草稿'" @click.stop="choose(action)">
        <template v-if="action.id"><strong>{{ action.id }}</strong><span>{{ action.label }}</span></template>
        <template v-else>同意</template>
        <ArrowUp :size="15" aria-hidden="true" />
      </button>
      <ConfirmReply v-if="pending && pending.id === action.id" :key="pending.text"
        :message="pending.id ? pending.text : pending.label + '\n\n将发送「同意」'"
        @cancel="pending = undefined" @send="confirm" />
    </template>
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
