<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Pencil } from 'lucide-vue-next'

const props = defineProps<{ text: string; disabled: boolean }>()
const emit = defineEmits<{ resend: [text: string] }>()
const editing = ref(false)
const draft = ref('')
const body = ref<HTMLTextAreaElement>()
const canResend = computed(() => !props.disabled && !!draft.value.trim() && draft.value.trim() !== props.text.trim())

watch(() => props.text, () => { editing.value = false })

async function open() {
  draft.value = props.text
  editing.value = true
  await nextTick()
  body.value?.focus()
}

function resend() {
  if (!canResend.value) return
  if (!window.confirm('重新发送会移除本轮原消息和答复。文件改动不会回滚。即使发送失败，原消息和答复也可能已被移除。确定重新发送吗？')) return
  emit('resend', draft.value)
  editing.value = false
}
</script>

<template>
  <button v-if="!editing" type="button" class="edit" aria-label="编辑消息" title="编辑消息" :disabled="disabled" @click="open">
    <Pencil :size="16" aria-hidden="true" />
  </button>
  <div v-else class="editor">
    <textarea ref="body" v-model="draft" rows="4" aria-label="编辑消息正文" :disabled="disabled" />
    <div class="actions">
      <button type="button" @click="editing = false">取消</button>
      <button type="button" class="send" :disabled="!canResend" @click="resend">重新发送</button>
    </div>
  </div>
</template>

<style scoped>
.editor { width: min(32rem, 100%); }
textarea {
  display: block;
  width: 100%;
  padding: 12px;
  resize: vertical;
  font-size: 16px;
  line-height: 1.5;
  color: inherit;
  background: var(--base);
  border: 1px solid var(--muted);
  border-radius: 12px;
}
.actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
button {
  min-height: 44px;
  padding: 0 14px;
  border: 0;
  border-radius: 10px;
  background: var(--control);
  font-size: 14px;
}
.edit { display: grid; place-items: center; width: 30px; min-height: 30px; padding: 0; color: inherit; background: transparent; }
.edit:enabled:is(:hover, :focus-visible) { color: var(--ink); }
@media (pointer: coarse) { .edit { width: 44px; min-height: 44px; } }
button:enabled:hover { background: var(--control-hover); }
.send, .send:enabled:hover { background: var(--green); color: var(--base); }
.send:enabled:hover { opacity: .9; }
button:disabled { opacity: .5; }
</style>
