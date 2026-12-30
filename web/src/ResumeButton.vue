<script setup lang="ts">
import { LoaderCircle, Play } from 'lucide-vue-next'

defineProps<{ busy: boolean }>()
</script>

<template>
  <button type="button" class="resume-button" aria-label="恢复执行" title="恢复执行" :aria-busy="busy">
    <LoaderCircle v-if="busy" class="spinning" :size="17" aria-hidden="true" />
    <Play v-else fill="currentColor" :size="17" aria-hidden="true" />
  </button>
</template>

<style scoped>
.resume-button:not(:disabled) { background: #2865cf; color: white; }
.resume-button svg { transform: translateX(1px); }
</style>
