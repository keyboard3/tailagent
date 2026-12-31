<script setup lang="ts">
defineProps<{ label: string; remainingPercent: number | null; resetsAt: number | null }>()
const dates = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div class="usage-window">
    <div class="usage-row">
      <strong dir="auto">{{ label }}</strong>
      <span>{{ remainingPercent == null ? '不可用' : '剩余 ' + remainingPercent + '%' }}</span>
    </div>
    <span v-if="remainingPercent != null" class="usage-track" aria-hidden="true">
      <span :style="{ inlineSize: remainingPercent + '%' }"></span>
    </span>
    <small>{{ resetsAt == null ? '重置时间不可用' : dates.format(resetsAt * 1000) + ' 重置' }}</small>
  </div>
</template>

<style scoped>
small { color: var(--muted); }
.usage-window { display: grid; gap: 6px; padding: 9px 2px; font-size: 13px; }
.usage-row { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.usage-row span { font-variant-numeric: tabular-nums; }
.usage-track { display: block; block-size: 6px; border-radius: 6px; background: var(--control-active); overflow: hidden; }
.usage-track span { display: block; block-size: 100%; border-radius: 6px; background: var(--green); }
</style>
