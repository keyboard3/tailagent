<script setup lang="ts">
import { onMounted, ref } from 'vue'

const props = defineProps<{ message: string; approval?: boolean }>()
const emit = defineEmits<{ send: []; cancel: [] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => { if (props.approval) dialog.value?.showModal() })
</script>

<template>
  <component :is="approval ? 'dialog' : 'section'" ref="dialog" class="confirm-reply"
    :role="approval ? undefined : 'group'" aria-label="确认发送选择" @cancel.prevent="emit('cancel')"
    @keydown.esc.prevent="emit('cancel')">
    <h3 v-if="approval">确认发送选择？</h3>
    <p :aria-live="approval ? undefined : 'polite'">{{ message }}</p>
    <div>
      <button type="button" :autofocus="approval" @click="emit('cancel')">取消</button>
      <button type="button" class="send-choice" @click="emit('send')">确认发送</button>
    </div>
  </component>
</template>

<style scoped>
.confirm-reply { width: 100%; min-width: 0; box-sizing: border-box; padding: 10px 12px; color: var(--ink);
  background: var(--base); border: 1px solid var(--line); border-radius: 18px; }
dialog.confirm-reply { width: min(360px, 90vw); padding: 20px; }
section p { margin: 0 0 8px; font-size: 13px; }
.confirm-reply::backdrop { background: rgb(0 0 0 / .38); }
h3 { margin: 0; font-size: 16px; }
p { max-height: 45dvh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.55; }
div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
button { cursor: pointer; min-height: 42px; padding: 0 16px; border: none; border-radius: 24px;
  font-size: 14px; background: var(--control); color: var(--ink); }
section button { min-height: 34px; padding-inline: 12px; font-size: 13px; border-radius: 9px; }
.send-choice { background: var(--accent); color: var(--on-accent); }
</style>
