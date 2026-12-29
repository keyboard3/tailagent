<script setup lang="ts">
import CopyAnswer from './CopyAnswer.vue'

defineProps<{ text: string }>()
</script>

<template>
  <div class="shared-actions">
    <CopyAnswer :text="text" icon-only />
    <slot />
  </div>
</template>

<style scoped>
.shared-actions {
  display: flex;
  align-items: center;
  width: fit-content;
  margin: 4px 0 0 -7px;
  color: color-mix(in srgb, var(--ink) 48%, var(--base));
}
@media (pointer: coarse) {
  .shared-actions { margin-left: -14px; }
}
</style>
