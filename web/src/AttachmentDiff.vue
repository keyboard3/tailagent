<script setup lang="ts">
import { ref, watch } from 'vue'
import DiffView from './DiffView.vue'

const props = defineProps<{ file: File }>()
const text = ref('')
const error = ref('')

watch(() => props.file, async (file, _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  text.value = ''
  error.value = ''
  try {
    if (file.size > 1024 * 1024) {
      error.value = '超过 1 MiB 的差异文件暂不支持预览，仍可发送。'
      return
    }
    const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (!active) return
    if (source.includes('\0')) throw Error()
    if (!source) error.value = '附件没有可预览的内容。'
    else text.value = source
  } catch {
    if (active) error.value = '无法读取附件，请重新选择文件。'
  }
}, { immediate: true })
</script>

<template>
  <p v-if="error" role="alert">{{ error }}</p>
  <DiffView v-else-if="text" :source="text" />
  <p v-else role="status">正在读取附件…</p>
</template>
