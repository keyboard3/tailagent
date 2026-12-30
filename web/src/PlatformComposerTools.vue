<script setup lang="ts">
import { ArrowUp, Box, LoaderCircle, Square } from 'lucide-vue-next'
import ContextUsage from './ContextUsage.vue'

defineProps<{
  info?: { contextUsed?: number; contextSize?: number }
  model: string; running: boolean; canStop: boolean; stopping: boolean
  stopDisabled: boolean; pendingStop: boolean; sending: boolean; sendDisabled: boolean
}>()
defineEmits<{ stop: [] }>()
</script>

<template>
  <div class="platform-tools">
    <slot />
    <span class="model-summary"><Box :size="15" aria-hidden="true" /><span :title="model">{{ model }}</span></span>
    <ContextUsage :used="info?.contextUsed" :size="info?.contextSize" />
    <button v-if="running && canStop" class="phone-stop phone-icon" type="button" :disabled="stopDisabled"
      :aria-label="pendingStop ? '正在停止' : '停止当前轮次'" @click="$emit('stop')">
      <LoaderCircle v-if="pendingStop" class="spinning" :size="16" /><Square v-else :size="15" />
    </button>
    <span v-else-if="running" class="watching">{{ stopping ? '正在停止' : '仅跟踪' }}</span>
    <button v-else class="phone-send" type="submit" :disabled="sendDisabled" aria-label="发送">
      <LoaderCircle v-if="sending" class="spinning" :size="17" /><ArrowUp v-else :size="17" />
    </button>
  </div>
</template>

<style scoped>
.platform-tools { display: flex; align-items: center; gap: 4px; min-width: 0; }
.model-summary { display: flex; align-items: center; gap: 4px; min-width: 0; flex: 1; min-height: 32px; padding-inline: 6px; }
.model-summary span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.watching { white-space: nowrap; color: var(--muted); font-size: 12px; padding: 10px 8px; }
.phone-send:disabled { background: var(--control); color: var(--muted); opacity: 1; }
@media (width > 700px) {
  .model-summary { max-width: min(14vw, 170px); }
}
</style>
