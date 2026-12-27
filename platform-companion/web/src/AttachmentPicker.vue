<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Camera, FileText, Images, Plus } from 'lucide-vue-next'
import { filePickerAccept } from './attachments'

const props = defineProps<{ threadId: string; disabled: boolean }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ files: [threadId: string, files: File[], imagesOnly: boolean] }>()
const picker = ref<HTMLElement>()
const toggle = ref<HTMLButtonElement>()
const camera = ref<HTMLInputElement>()
const album = ref<HTMLInputElement>()
const documents = ref<HTMLInputElement>()

function closeOnOutsideClick(event: PointerEvent) {
  if (event.target instanceof Node && !picker.value?.contains(event.target)) open.value = false
}

function closeOnOutsideFocus(event: FocusEvent) {
  if (event.target instanceof Node && !picker.value?.contains(event.target)) open.value = false
}

watch(open, (visible, _previous, cleanup) => {
  if (!visible) return
  document.addEventListener('pointerdown', closeOnOutsideClick)
  document.addEventListener('focusin', closeOnOutsideFocus)
  cleanup(() => {
    document.removeEventListener('pointerdown', closeOnOutsideClick)
    document.removeEventListener('focusin', closeOnOutsideFocus)
  })
})

watch(() => props.disabled, disabled => { if (disabled) open.value = false })
onBeforeUnmount(() => { open.value = false })

function escape(event: KeyboardEvent) {
  if (!open.value) return
  event.preventDefault()
  event.stopPropagation()
  open.value = false
  toggle.value?.focus()
}

function choose(input?: HTMLInputElement) {
  if (!input) return
  open.value = false
  input.dataset.picking='true'
  input.oncancel=()=>{delete input.dataset.picking}
  input.click()
  void nextTick(() => toggle.value?.focus({ preventScroll: true }))
}

function receive(event: Event, imagesOnly: boolean) {
  const input = event.target as HTMLInputElement
  delete input.dataset.picking
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length) emit('files', props.threadId, files, imagesOnly)
}
</script>

<template>
  <div ref="picker" class="attachment-picker" @keydown.esc="escape">
    <button ref="toggle" class="icon-button attachment-toggle" type="button" aria-label="添加附件"
      :aria-expanded="open" aria-controls="attachment-sources" :disabled="disabled" @click="open = !open">
      <Plus :size="18" aria-hidden="true" />
    </button>
    <div v-show="open" id="attachment-sources" class="attachment-menu" role="group" aria-label="添加附件">
      <button type="button" @click="choose(camera)"><Camera :size="19" aria-hidden="true" />拍照</button>
      <button type="button" @click="choose(album)"><Images :size="19" aria-hidden="true" />从相册选择</button>
      <button type="button" @click="choose(documents)"><FileText :size="19" aria-hidden="true" />选择文件</button>
    </div>
    <input ref="camera" type="file" aria-label="拍照图片" accept="image/*" capture="environment" hidden @change="receive($event, true)" />
    <input ref="album" type="file" aria-label="相册图片" accept="image/*" multiple hidden @change="receive($event, true)" />
    <input ref="documents" type="file" aria-label="附件文件" :accept="filePickerAccept" multiple hidden @change="receive($event, false)" />
  </div>
</template>
