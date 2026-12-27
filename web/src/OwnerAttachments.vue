<script setup lang="ts">
import { ref } from 'vue'
import { FileText, X } from 'lucide-vue-next'
import AttachmentPicker from './AttachmentPicker.vue'
import AttachmentImage from './AttachmentImage.vue'
import { attachmentLimit } from './attachments'
import type { OwnerAttachmentDraft } from './useOwnerAttachments'

const props = defineProps<{ direct: boolean; draft: OwnerAttachmentDraft; threadId: string; disabled: boolean }>()
const open = ref(false)
const preview = ref<File>()
const dialog = ref<HTMLDialogElement>()

function receive(id: string, files: File[], imagesOnly: boolean) {
  if (id === props.threadId && !props.disabled) void props.draft.add(files, imagesOnly)
}

function paste(event: ClipboardEvent) {
  const clipboard = event.clipboardData
  if (!clipboard || props.disabled) return
  const files = Array.from(clipboard.files)
  if (!files.length) {
    for (const item of clipboard.items) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (!files.length) return
  if (!clipboard.getData('text/plain')) event.preventDefault()
  if (!props.direct) {
    props.draft.state.error = '请在目标设备的直接入口上传附件。'
    return
  }
  receive(props.threadId, files, false)
}

function show(file: File) {
  preview.value = file
  dialog.value?.showModal()
}
</script>

<template>
  <div class="owner-attachments" @paste="paste">
    <p v-if="draft.state.error" role="alert">{{ draft.state.error }}</p>
    <p v-if="draft.state.preparing" role="status">正在准备附件…</p>
    <p v-else-if="draft.state.items.some(item => item.renamed)" role="status">部分文件名已调整为列表中的名称。</p>
    <ul v-if="draft.state.items.length" class="composer-attachments" aria-label="待发送附件">
      <li v-for="item in draft.state.items" :key="item.id" class="composer-attachment" :class="{ 'is-image': item.image }">
        <button v-if="item.image" type="button" class="attachment-thumbnail" :aria-label="'预览 ' + item.file.name"
          :title="item.file.name" @click="show(item.file)">
          <AttachmentImage :file="item.file" :max-side="144" />
        </button>
        <template v-else>
          <FileText :size="16" aria-hidden="true" />
          <span class="attachment-filename" :title="item.file.name">{{ item.file.name }}</span>
        </template>
        <button type="button" class="attachment-remove" :aria-label="'移除 ' + item.file.name"
          :disabled="disabled" @click="draft.remove(item.id)">
          <X :size="16" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <div class="owner-input">
      <AttachmentPicker v-if="direct" v-model:open="open" :thread-id="threadId"
        :disabled="disabled || draft.state.preparing || draft.state.items.length >= attachmentLimit" @files="receive" />
      <slot />
    </div>
    <dialog ref="dialog" class="attachment-preview" aria-label="附件图片预览" @close="preview = undefined" @click.self="dialog?.close()">
      <div v-if="preview" class="attachment-preview-card">
        <div class="attachment-preview-bar">
          <span>{{ preview.name }}</span>
          <button type="button" class="phone-icon" aria-label="关闭附件图片预览" autofocus @click="dialog?.close()">
            <X :size="22" />
          </button>
        </div>
        <AttachmentImage :file="preview" :max-side="1600" />
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.owner-attachments > p { margin: 4px 6px; overflow-wrap: anywhere; font-size: 12px; color: var(--muted); }
.owner-attachments > p[role=alert] { color: var(--phone-alert); }
.owner-input { display: flex; align-items: flex-start; gap: 4px; }
.owner-input :deep(.attachment-picker) { position: relative; flex: none; }
.owner-input :deep(.attachment-toggle) { background: var(--control); color: var(--green); }
.owner-input :deep(.attachment-menu) { width: min(218px, 75vw); }
.owner-input :slotted(textarea) { flex: 1; min-width: 0; }
.attachment-preview { margin: auto; }
</style>
