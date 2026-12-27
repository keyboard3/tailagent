<script setup lang="ts">
import { onMounted, ref } from 'vue'

defineProps<{ message: string }>()
const emit = defineEmits<{ send: []; cancel: [] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => { dialog.value?.showModal() })
</script>

<template>
  <dialog ref="dialog" class="confirm-reply" aria-label="确认发送选择" @cancel.prevent="emit('cancel')">
    <h3>确认发送选择？</h3>
    <p>{{ message }}</p>
    <div>
      <button type="button" autofocus @click="emit('cancel')">取消</button>
      <button type="button" class="send-choice" @click="emit('send')">确认发送</button>
    </div>
  </dialog>
</template>

<style scoped>
.confirm-reply { width: min(360px, 90vw); box-sizing: border-box; padding: 20px; color: var(--ink);
  background: var(--base); border: 1px solid var(--line); border-radius: 18px; }
.confirm-reply::backdrop { background: rgb(0 0 0 / .38); }
h3 { margin: 0; font-size: 16px; }
p { max-height: 45dvh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.55; }
div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
button { cursor: pointer; min-height: 42px; padding: 0 16px; border: none; border-radius: 24px;
  font-size: 14px; background: var(--control); color: var(--ink); }
.send-choice { background: var(--accent); color: var(--on-accent); }
</style>
