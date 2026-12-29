<script setup lang="ts">
import { ref } from 'vue'
import { FileText, X } from 'lucide-vue-next'
import AttachmentDiff from './AttachmentDiff.vue'

defineProps<{ file: File }>()
const dialog = ref<HTMLDialogElement>()
const open = ref(false)
</script>

<template>
  <button type="button" class="sent-diff" :aria-label="'预览 ' + file.name" @click="open = true; dialog?.showModal()">
    <FileText :size="16" aria-hidden="true" />{{ file.name }}
  </button>
  <dialog ref="dialog" class="attachment-preview" aria-label="附件差异预览" @close="open = false" @click.self="dialog?.close()">
    <div class="attachment-preview-bar">
      <span>{{ file.name }}</span>
      <button type="button" class="phone-icon" aria-label="关闭附件差异预览" autofocus @click="dialog?.close()"><X :size="22" /></button>
    </div>
    <AttachmentDiff v-if="open" :file="file" />
  </dialog>
</template>

<style scoped>
.sent-diff {
  display: flex; align-items: center; gap: 5px; max-width: 100%; min-height: 36px;
  background: transparent; border: 0; color: inherit; cursor: pointer; overflow-wrap: anywhere; text-decoration: underline;
}
.sent-diff svg { flex: none; }
.attachment-preview { margin: auto; text-align: start; }
</style>
