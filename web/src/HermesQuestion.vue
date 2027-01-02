<script lang="ts">
export type Question = { id: string; text: string; choices: string[] }
const results = new Map<string, string>()
</script>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import { localGet, localSet } from './platform'

const props = defineProps<{
  question: Question
  prefix: string
  session: string
  base: string
  epoch: string
  disabled: boolean
  api: (path: string, body: Record<string, unknown>) => Promise<unknown>
  onSettled: (message: string, session: string, questionId: string, epoch: string) => void
}>()
const key = props.prefix + 'question:' + JSON.stringify([props.session, props.question.id])
const resultKey = key + ':result'
const messages = {
  resolved: '回答已提交。',
  already_resolved: '这道问题已处理。',
  stale: '问题已变更，当前回答未提交。',
  unknown: '提交结果待核对，请刷新会话确认。',
}
const status = ref(results.get(resultKey) || localGet(resultKey))
const submitting = ref(false)
const retry = ref('')
const locked = computed(() => props.disabled || submitting.value || !!status.value)
const selected = ref('')
const custom = ref('')
const answer = computed(() => selected.value || custom.value)
const tooLong = computed(() => answer.value.length > 16384)
const ready = computed(() => !locked.value && !!answer.value.trim() && !tooLong.value)

function choose(choice: string) {
  selected.value = choice
}
function typeAnswer(value: string) {
  selected.value = ''
  custom.value = value
}
function saveResult(message: string) {
  localSet(resultKey, message)
  if (localGet(resultKey) === message) results.delete(resultKey)
  else results.set(resultKey, message)
}
async function submit() {
  if (!ready.value) return
  const saved = results.get(resultKey) || localGet(resultKey)
  if (saved) {
    status.value = saved
    return
  }
  retry.value = ''
  submitting.value = true
  // A reload or lost response must not unlock the same question.
  saveResult(messages.unknown)
  let message = messages.unknown
  try {
    const result = await props.api(props.base + '/' + props.session, {
      action: 'answer', epoch: props.epoch, questionId: props.question.id, answer: answer.value,
    }) as { answerStatus?: string }
    if (result?.answerStatus === 'busy') {
      results.delete(resultKey)
      localSet(resultKey, '')
      submitting.value = false
      retry.value = '回答尚未发送，请核对后重新提交。'
      return
    }
    if (result?.answerStatus === 'resolved' || result?.answerStatus === 'already_resolved') {
      message = messages[result.answerStatus]
    } else if (result?.answerStatus === 'stale') {
      message = messages.stale
    }
  } catch {
    // The gateway may have received the answer before the connection failed.
  }
  saveResult(message)
  status.value = message
  submitting.value = false
  // A background poll can remove the question before the receipt arrives.
  props.onSettled(message, props.session, props.question.id, props.epoch)
}
</script>

<template>
  <form class="hermes-question" @submit.prevent="submit">
    <fieldset :disabled="locked">
      <legend>{{ question.text }}</legend>
      <button v-for="(choice, index) in question.choices" :key="index" type="button"
        :aria-pressed="selected === choice" @click="choose(choice)">
        <span>{{ choice }}</span>
        <Check v-if="selected === choice" :size="16" aria-hidden="true" />
      </button>
      <textarea rows="1" aria-label="自填回答" :placeholder="question.choices.length ? '或填写其他回答' : '填写你的回答'"
        :value="selected ? '' : custom" @input="typeAnswer(($event.target as HTMLTextAreaElement).value)" />
    </fieldset>
    <div class="actions">
      <span role="status">{{ submitting ? '正在提交…' : status || retry || (tooLong ? '回答不能超过 16384 个字符。' : '') }}</span>
      <button type="submit" :disabled="!ready">提交回答</button>
    </div>
  </form>
</template>

<style scoped>
.hermes-question {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  margin-bottom: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  color: var(--ink);
  overflow-wrap: anywhere;
  max-height: 46dvh;
  overflow-y: auto;
}
fieldset { min-width: 0; border: 0; margin: 0; padding: 0; }
legend { padding: 0; line-height: 1.55; font-size: 14px; font-weight: 600; white-space: pre-wrap; }
fieldset button, textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 42px;
  margin-top: 8px;
  padding: 9px 12px;
  font: inherit;
  font-size: 14px;
  text-align: left;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--base);
  color: var(--ink);
}
fieldset button { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
fieldset button span { min-width: 0; white-space: pre-wrap; }
fieldset button svg { flex: none; }
fieldset button[aria-pressed="true"] { border-color: currentColor; background: var(--control); }
textarea { display: block; resize: vertical; }
@media (max-width: 700px) {
  textarea { font-size: 16px; }
}
textarea:focus-visible { outline: 2px solid var(--ink); outline-offset: -2px; }
.actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.actions span { font-size: 13px; color: var(--muted); }
.actions button {
  flex: none;
  min-height: 40px;
  padding: 0 16px;
  border: 0;
  border-radius: 20px;
  background: var(--ink);
  color: var(--base);
  font-weight: 600;
}
</style>
