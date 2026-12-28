<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import type { QuestionChoice } from './thread'
import type { Question } from './QuestionCard.vue'

const props = defineProps<{
  questions: Question[]
  replies: ReadonlyMap<string, ReadonlyMap<string, string>>
  hideAnswered?: boolean
  current: boolean
  disabled: boolean
}>()
const emit = defineEmits<{ submit: [choices: QuestionChoice[]] }>()
const picks = ref<Record<string, string>>({})
const custom = ref<Record<string, boolean>>({})
const rows = computed(() => props.questions.map((q, index) => ({
  ...q, index, answered: props.replies.get(q.key)?.get(q.title),
})))
const open = computed(() => rows.value.filter(row => row.answered == null))
const ready = computed(() => open.value.length && open.value.every(row => picks.value[row.key]?.trim()))
const manual = computed(() => open.value.some(row => !row.options.length || custom.value[row.key]))
function choose(key: string, option: string) {
  if (props.disabled || !props.current) return
  custom.value[key] = false
  picks.value[key] = option
  if (!manual.value) submit()
}
function submit() {
  if (!props.current || props.disabled || !ready.value) return
  emit('submit', open.value.map(row => ({ index: row.index, answer: picks.value[row.key].trim() })))
}
</script>

<template>
  <form v-if="!hideAnswered || open.length" class="phone-questions" :data-incomplete="current && open.some(row=>picks[row.key]) ? '' : undefined" @submit.prevent="submit">
    <fieldset v-for="q in (hideAnswered ? open : rows)" :key="q.key" :disabled="disabled">
      <legend>{{ q.title }}</legend>
      <p v-if="q.answered != null">已回答 · {{ q.answered }}</p>
      <template v-else-if="current">
        <button v-for="(option, i) in q.options" :key="i" type="button" class="phone-choice"
          :aria-pressed="!custom[q.key] && picks[q.key] === option" @click="choose(q.key, option)">
          <span>{{ option }}</span><Check v-if="!custom[q.key] && picks[q.key] === option" :size="16" aria-hidden="true" />
        </button>
        <textarea rows="1" :aria-label="'其他回答，' + q.title" :placeholder="q.options.length ? '或填写其他回答' : '填写你的回答'"
          :value="custom[q.key] ? picks[q.key] : ''"
          @input="custom[q.key] = true; picks[q.key] = ($event.target as HTMLTextAreaElement).value"></textarea>
      </template>
      <ul v-else><li v-for="(option, i) in q.options" :key="i">{{ option }}</li></ul>
    </fieldset>
    <button v-if="current && open.length && manual" type="submit" :disabled="disabled || !ready" class="submit-choice">提交回答</button>
  </form>
</template>

<style scoped>
.phone-questions { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 14px; border: 1px solid var(--line); border-radius: 18px; background: var(--surface); overflow-wrap: anywhere; }
fieldset { min-width: 0; border: 0; padding: 0; margin: 0; }
legend { font-size: 14px; font-weight: 650; padding: 0; line-height: 1.6; }
p, ul { margin: 6px 0 0; font-size: 13px; color: var(--muted); }
.phone-choice, textarea { width: 100%; min-height: 42px; box-sizing: border-box; padding: 10px 12px; font: inherit; font-size: 14px; text-align: left; color: var(--ink); border-radius: 12px; background: var(--base); border: 1px solid var(--line); margin-top: 8px; }
.phone-choice { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.phone-choice[aria-pressed=true] { color: var(--green); background: var(--control-active); border-color: currentColor; }
.phone-choice svg { flex: none; }
textarea { resize: vertical; display: block; }
.submit-choice { justify-self: end; min-height: 40px; background: var(--green); color: var(--base); border: 0; border-radius: 24px; padding: 0 18px; font-weight: 600; }
.submit-choice:disabled { opacity: .45; }
</style>
