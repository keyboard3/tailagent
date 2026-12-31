<script setup lang="ts">
import { CircleHelp, Radio, WifiOff } from 'lucide-vue-next'

defineProps<{ label: string; connected: boolean; waiting?: boolean; polling?: boolean }>()
</script>

<template>
  <div class="phone-activity" :class="{ shared: polling, paused: waiting || !connected }">
    <span class="activity-label" role="status">
      <CircleHelp v-if="waiting" :size="15" /><WifiOff v-else-if="!connected" :size="15" />
      <Radio v-else :size="15" />{{ label }}
    </span>
    <slot />
  </div>
</template>

<style scoped>
.phone-activity { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; margin: 5px 0 16px; color: var(--phone-muted); font-size: 12px; line-height: 20px; }
.activity-label { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--green); }
.paused .activity-label { color: var(--phone-alert); }
@media (width > 700px) {
  .phone-activity { font-size: 14px; line-height: 23px; }
  .activity-label { font-size: 15px; }
  .activity-label svg { width: 17px; height: 17px; }
}
@media (prefers-reduced-motion: no-preference) {
  .phone-activity:not(.paused) svg { animation: breathe 1.6s ease-in-out infinite; }
}
@keyframes breathe { 50% { opacity: .38; } }
.phone-activity.shared:not(.paused) .activity-label { font-weight: 400; color: var(--phone-muted); gap: 9px; }
</style>
