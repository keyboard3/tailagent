<script setup lang="ts">
import { FileText } from 'lucide-vue-next'

defineProps<{ file: File; size: number }>()
defineEmits<{ preview: [] }>()
</script>

<template>
  <button v-if="/\.(diff|patch)$/i.test(file.name)" type="button" class="attachment-diff-button"
    :aria-label="'预览 ' + file.name" :title="file.name" @click="$emit('preview')">
    <FileText :size="size" aria-hidden="true" />
    <span class="attachment-filename">{{ file.name }}</span>
  </button>
  <template v-else>
    <FileText :size="size" aria-hidden="true" />
    <span class="attachment-filename" :title="file.name">{{ file.name }}</span>
  </template>
</template>

<style scoped>
.attachment-diff-button {
  display: flex; align-items: center; gap: 5px; min-width: 0; height: 100%;
  border: 0; padding: 0; background: transparent; color: inherit; cursor: pointer;
}
.attachment-diff-button svg { flex: none; }
.attachment-diff-button span { text-decoration: underline; text-underline-offset: 3px; }
</style>
