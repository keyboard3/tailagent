<script setup lang="ts">
import { ChevronRight, Wrench } from 'lucide-vue-next'
import type { Activity } from './thread'
defineProps<{ activity: Activity }>()
const labels: Record<string, string> = {
  command: '运行命令', edit: '修改文件', search: '搜索网页', view: '查看图片',
  image: '生成图片', external: '外部工具', agent: '协作任务', tool: '其他工具',
}
</script>
<template>
  <details class="tool-activity">
    <summary><Wrench :size="14" />调用工具 {{ activity.total }} 次
      <span v-if="activity.running" class="running">{{ activity.running }} 个执行中</span>
      <span v-if="activity.failed" class="failed">{{ activity.failed }} 个未成功</span>
      <ChevronRight class="chevron" :size="14" />
    </summary>
    <div v-for="group in activity.groups" :key="group.kind">
      <span>{{ labels[group.kind] || '工具' }} × {{ group.total }}</span>
      <span v-if="group.running" class="running">{{ group.running }} 个执行中</span>
      <span v-if="group.failed" class="failed">{{ group.failed }} 个未成功</span>
      <span v-if="!group.running && !group.failed">已结束</span>
    </div>
  </details>
</template>
<style scoped>
.tool-activity { color: var(--phone-muted); font-size: 12px; margin-block: 6px 12px; }
summary, .tool-activity div { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
summary { cursor: pointer; min-height: 38px; list-style: none; }
summary::-webkit-details-marker { display: none; }
.chevron { margin-left: 2px; }
[open] .chevron { transform: rotate(90deg); }
.tool-activity div { border-left: 1px solid var(--line); margin-left: 7px; padding: 5px 0 5px 14px; }
.tool-activity div span:first-child { margin-right: auto; color: var(--ink); }
.running { color: var(--green); }
.failed { color: var(--phone-alert); }
</style>
