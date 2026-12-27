<script setup lang="ts">
import { RefreshCw, X } from 'lucide-vue-next'
defineProps<{ warning: string; busy: boolean }>()
defineEmits<{ update: []; dismiss: [] }>()
</script>

<template>
  <div class="update-notice" role="status">
    <button type="button" :disabled="busy" @click="$emit('update')">
      <RefreshCw :size="15" :class="{ spinning: busy }" aria-hidden="true" />
      {{ busy ? '正在检查版本…' : '发现新版本，点击更新' }}
    </button>
    <button type="button" aria-label="稍后更新" :disabled="busy" @click="$emit('dismiss')"><X :size="16" /></button>
    <small v-if="warning">{{ warning }}</small>
  </div>
</template>

<style scoped>
.update-notice {
  display: grid; grid-template-columns: 1fr 44px; align-items: center;
  border-radius: 15px; background: var(--control-active); color: var(--green); margin-bottom: 9px;
}
button {
  display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 570;
  gap: 8px; min-height: 44px; border: none; border-radius: 14px; background: transparent; color: inherit;
}
button:first-child { justify-content: flex-start; padding-left: 14px; }
small { grid-column: 1 / -1; padding: 0 14px 12px; color: var(--ink); font-size: 12px; }
</style>
