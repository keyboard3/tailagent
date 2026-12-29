<script setup lang="ts">
import { inject, onBeforeUnmount, ref } from 'vue'
import { FileText, X } from 'lucide-vue-next'
import DiffView from './DiffView.vue'

const props = defineProps<{ threadId: string; generation: string; token: string; shared?: boolean; name: string }>()
const workspace = inject('sharedWorkspaceBase', '/api/shared/workspace')
const dialog = ref<HTMLDialogElement>()
const source = ref('')
const failed = ref(false)
let request: AbortController | undefined
function close() {
  request?.abort()
  source.value = ''
}
onBeforeUnmount(close)
async function preview() {
  const { threadId, generation, token, shared } = props
  failed.value = false
  dialog.value?.showModal()
  const controller = request = new AbortController()
  try {
    if (!/^[0-9a-f-]{36}$/.test(threadId) || !/^[A-Za-z0-9_-]{32}$/.test(token)) throw Error()
    const base = shared ? workspace : '/api/owner'
    const path = base + '/threads/' + threadId + '/images/' + token + (shared ? '?generation=' + encodeURIComponent(generation) : '')
    const response = await fetch(path, {
      headers: { 'X-Mobile-Request': '1', 'X-Owner-Generation': generation },
      mode: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal
    })
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'text/plain') throw Error()
    const body = await response.text()
    if (!body) throw Error()
    if (!controller.signal.aborted) source.value = body
  } catch {
    if (!controller.signal.aborted) failed.value = true
  }
}
</script>

<template>
  <li class="sent-file">
    <button type="button" :aria-label="'预览 ' + name" @click="preview"><FileText :size="15" />{{ name }}</button>
    <dialog ref="dialog" class="attachment-preview" aria-label="附件差异预览" @click.self="dialog?.close()" @close="close">
      <div class="attachment-preview-card">
        <div class="attachment-preview-bar">{{ name }}
          <button type="button" aria-label="关闭附件差异预览" @click="dialog?.close()"><X :size="20" /></button>
        </div>
        <DiffView v-if="source" :source="source" />
        <p v-else role="status">{{ failed ? '无法预览此附件。' : '正在读取附件…' }}</p>
      </div>
    </dialog>
  </li>
</template>

<style scoped>
button { display: flex; align-items: center; gap: 5px; padding: 0; border: none; background: transparent; color: inherit }
.sent-file > button { text-decoration: underline; text-underline-offset: 3px }
dialog { margin: auto; white-space: normal; color: var(--ink); background: var(--raised) }
</style>
