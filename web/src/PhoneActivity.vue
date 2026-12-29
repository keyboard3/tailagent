<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ToolActivity from './ToolActivity.vue'
import type { Activity } from './thread'
import { CircleHelp, Radio, WifiOff } from 'lucide-vue-next'

const props = defineProps<{
  activity?: Activity
  connected: boolean
  polling?: boolean
  inlineRunning?: boolean
  inlineSummary?: boolean
  waiting: boolean
  stopping: boolean
  effort?: string | null
  latest?: { turn: string; kind: string; text: string }
  started: number
  updates: number
}>()
const strengths: Record<string, string> = {
  minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '超高',
}
const now = ref(Date.now())
const lastUpdate = ref(0)
watch(() => props.latest, value => {
  if (value) lastUpdate.value = Date.now()
}, { immediate: true })
const tick = window.setInterval(() => { now.value = Date.now() }, 1000)
onBeforeUnmount(() => window.clearInterval(tick))
const elapsed = computed(() => {
  const seconds = Math.max(0, Math.floor((now.value - props.started) / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
})
const label = computed(() => {
  if (props.stopping) return '正在停止'
  if (props.waiting) return '等待你处理'
  if (!props.connected) return props.polling ? '正在恢复同步' : '正在恢复实时连接'
  if (props.polling && props.inlineRunning) return ''
  if (props.latest && now.value - lastUpdate.value < 3000)
    return props.latest.kind === 'progress' ? '正在更新进度' : '正在回答'
  if (props.activity?.running && !props.polling) return ''
  if (props.activity?.thinking) return '正在思考'
  if (props.activity?.waiting) return '等待中'
  return props.inlineSummary ? '' : '正在处理'
})
</script>

<template>
  <ToolActivity v-if="!polling && activity?.total" :activity="activity">
    <time v-if="!label" title="从本机首次看到本轮运行开始计时">{{ elapsed }}</time>
  </ToolActivity>
  <div v-if="label" class="phone-activity" :class="{ shared: polling, paused: waiting || !connected }">
    <span class="activity-label" role="status">
      <CircleHelp v-if="waiting" :size="15" /><WifiOff v-else-if="!connected" :size="15" />
      <Radio v-else :size="15" />{{ label }}
    </span>
    <span v-if="!polling && effort && strengths[effort]">{{ strengths[effort] }}思考</span>
    <span v-if="updates">{{ updates }} 条进展</span>
    <time v-if="!polling" title="从本机首次看到本轮运行开始计时">{{ elapsed }}</time>
  </div>
</template>

<style scoped>
.phone-activity { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; margin: 5px 0 16px; color: var(--phone-muted); font-size: 12px; line-height: 20px; }
.activity-label { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--green); }
.paused .activity-label { color: var(--phone-alert); }
time { font-variant-numeric: tabular-nums; margin-inline-start: auto; }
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
