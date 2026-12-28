<script setup lang="ts">
import { ref } from 'vue'
import { Pencil, LoaderCircle } from 'lucide-vue-next'
import type { Thread } from './thread'

const props = defineProps<{ thread: Thread; local?: boolean; save: (id: string, name: string) => Promise<void> }>()
const dialog = ref<HTMLDialogElement>()
const name = ref('')
const error = ref('')
const saving = ref(false)
function open() {
  name.value = props.thread.title
  error.value = ''
  dialog.value?.showModal()
  dialog.value?.querySelector('input')?.select()
}
async function submit() {
  const next = name.value.trim()
  if (!next || saving.value) return
  saving.value = true
  try {
    await props.save(props.thread.id, next)
    dialog.value?.close()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法确认名称，请刷新会话列表。'
  } finally { saving.value = false }
}
</script>
<template>
  <button type="button" class="rename" title="重命名会话" aria-label="重命名会话" @click="open"><Pencil :size="16"/></button>
  <dialog ref="dialog" aria-label="重命名会话" @cancel="saving && $event.preventDefault()" @keydown.stop>
    <form @submit.prevent="submit">
      <label>重命名会话<input v-model="name" maxlength="240" required autofocus :disabled="saving" /></label>
      <small v-if="local">会话正在执行或由桌面接手，名称仅保存在此浏览器。</small>
      <p v-if="error" role="alert">{{ error }}</p>
      <div><button type="button" :disabled="saving" @click="dialog?.close()">取消</button>
        <button type="submit" :disabled="saving || !name.trim()"><LoaderCircle v-if="saving" class="spinning" :size="14"/> 保存</button></div>
    </form>
  </dialog>
</template>
<style scoped>
.rename { flex:none; width:34px; height:36px; display:grid; place-items:center; background:transparent; border:0; color:var(--muted); }
dialog { width:min(340px,90vw); border:1px solid var(--line); border-radius:16px; padding:20px; color:var(--ink); background:var(--panel,Canvas); }
dialog::backdrop { background:#0005 }
input { display:block; width:100%; margin:14px 0; padding:10px; font-size:16px; border:1px solid var(--muted); border-radius:8px; color:inherit; background:transparent }
form div { display:flex; justify-content:flex-end; gap:10px }
form button { border:0; padding:9px 16px; border-radius:9px; background:transparent; color:inherit }
form button[type=submit] { background:var(--ink); color:var(--panel,Canvas) }
p { white-space:normal; font-size:14px; color:var(--danger,#b43e32) }
</style>
