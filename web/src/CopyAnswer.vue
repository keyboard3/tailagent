<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Check, Copy } from 'lucide-vue-next'

const props = defineProps<{ text: string; compact?: boolean; iconOnly?: boolean }>()
const copied = ref(false)
const manual = ref(false)
const fallback = ref<HTMLDialogElement>()
const field = ref<HTMLTextAreaElement>()
let timer: number | undefined
let attempt = 0
function reset() {
  ++attempt
  window.clearTimeout(timer)
  copied.value = false
  fallback.value?.close()
  manual.value = false
}
watch(() => props.text, reset)
onBeforeUnmount(reset)

async function copy() {
  const current = ++attempt
  window.clearTimeout(timer)
  try {
    await navigator.clipboard.writeText(props.text)
    if (current !== attempt) return
    copied.value = true
    timer = window.setTimeout(() => { copied.value = false }, 2000)
  } catch {
    if (current !== attempt) return
    copied.value = false
    manual.value = true
    await nextTick()
    if (current !== attempt) return
    fallback.value?.showModal()
    field.value?.focus()
    field.value?.select()
  }
}
</script>
<template>
  <button class="copy-answer" type="button" :class="{ 'icon-only': iconOnly }"
    :aria-label="iconOnly ? '复制回答' : '复制这条回答为 Markdown'" :title="iconOnly ? (copied ? '已复制' : '复制') : undefined" @click.stop="copy">
    <Check v-if="copied" :size="15" aria-hidden="true" /><Copy v-else :size="15" aria-hidden="true" />
    <span role="status" :class="{ 'sr-only': iconOnly }">{{ copied ? '已复制' : compact ? '复制' : '复制 Markdown' }}</span>
  </button>
  <dialog v-if="manual" ref="fallback" aria-label="手动复制回答" @close="manual = false" @keydown.stop @click.stop>
    <p>浏览器未允许自动复制。请用系统复制功能拷贝已选中的 Markdown 原文。</p>
    <textarea ref="field" readonly aria-label="回答原文" :value="text"></textarea>
    <button type="button" @click="fallback?.close()">关闭</button>
  </dialog>
</template>
<style scoped>
.copy-answer {
  display: flex; align-items: center; gap: 6px; min-height: 36px; width: fit-content;
  margin: 5px 0 0 -6px; padding: 0 7px; border: 0; border-radius: 8px;
  background: transparent; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer;
}
.copy-answer:hover, .copy-answer:focus-visible { color: var(--green); background: var(--control-hover); }
@media (pointer: coarse) { .copy-answer { min-height: 44px; } }
.copy-answer.icon-only { margin: 0; padding: 0; width: 30px; min-height: 30px; justify-content: center; color: inherit; }
.icon-only svg { stroke-width: 1.6; }
@media (pointer: coarse) { .copy-answer.icon-only { min-height: 44px; width: 44px; } }
dialog { width: min(490px,90vw); padding: 16px; background: var(--panel,Canvas); color: var(--ink); border: 1px solid var(--line); border-radius: 16px; }
dialog::backdrop { background: #0005; }
dialog textarea { width: 100%; height: 38dvh; font-size: 16px; color: inherit; background: transparent; }
dialog button { display: block; margin: 10px 0 0 auto; padding: 8px 16px; }
</style>
