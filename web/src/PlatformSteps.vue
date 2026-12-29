<script setup lang="ts">
import { computed } from 'vue'
import { LoaderCircle, Wrench } from 'lucide-vue-next'
import StepDisclosure from './StepDisclosure.vue'

type Run = { phase: string; tools: number; activity?: { name: string; state: string }[] }
const props = defineProps<{ history?: string[]; run?: Run }>()
const historyRows = computed(() => props.history?.map(label => ({ icon: Wrench, label })) ?? [])
const activity = computed(() => (props.run?.activity ?? []).map(tool => {
  const state = ['running', 'failed', 'done'].includes(tool.state) ? tool.state : 'unknown'
  const status = state === 'running' ? '运行中' : state === 'failed' ? '未成功' : state === 'done' ? '已完成' : '状态未知'
  return { icon: Wrench, label: tool.name, state, status }
}))
const latest = computed(() => activity.value.at(-1))
</script>
<template>
  <div v-if="run" class="progress">
    <div class="phase" role="status">
      <LoaderCircle class="spinning" :size="15" aria-hidden="true" />
      {{ run.phase || '执行中' }}
      <span v-if="run.tools">工具调用 {{ run.tools }} 次</span>
    </div>
    <StepDisclosure v-if="latest" :steps="activity" :summary="latest" active />
  </div>
  <StepDisclosure v-else class="ext-tools" :steps="historyRows" :active="false"
    :summary="{ icon: Wrench, label: historyRows.length + ' 项工具操作' }" />
</template>
<style scoped>
.progress, .ext-tools { --phone-muted: var(--muted); --phone-alert: #85540f; }
:root[data-theme="dark"] .progress { --phone-alert: #e9c486; }
.phase { display: flex; gap: 8px; align-items: center; line-height: 1.9; color: var(--green); font-size: 15px; font-weight: 600; }
.phase span { margin-inline-start: auto; }
@media (width <= 700px) {
  .phase { font-size: 13px; }
}
</style>
