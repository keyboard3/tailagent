<script setup lang="ts">
import { computed } from 'vue'
import { Check, ChevronRight, CircleAlert, FilePenLine, Globe, Image, LoaderCircle, Terminal, Users, Wrench } from 'lucide-vue-next'
import type { Activity } from './thread'
const props = defineProps<{ activity: Activity }>()
const kinds = {
  command: ['运行命令', Terminal], edit: ['修改文件', FilePenLine], search: ['搜索网页', Globe],
  view: ['查看图片', Image], image: ['生成图片', Image], external: ['调用外部工具', Wrench],
  agent: ['协作任务', Users], tool: ['调用工具', Wrench],
} as const
function describe(kind: string) {
  return kinds[kind as keyof typeof kinds] ?? kinds.tool
}
const summary = computed(() => {
  const { groups, total, running } = props.activity
  if (!running) return groups.length === 1 ? describe(groups[0].kind)[0] + ' · ' + total + ' 次' : '工具调用 · ' + total + ' 次'
  const current = groups.filter(group => group.running)
  if (!current.length) return '正在调用工具'
  const names = current.slice(0, 2).map(group => describe(group.kind)[0]).join('、')
  return '正在' + names + (current.length > 2 ? '等' : '')
})
</script>
<template>
  <details class="tool-activity">
    <summary>
      <LoaderCircle v-if="activity.running" class="working" :size="15" aria-hidden="true" />
      <CircleAlert v-else-if="activity.failed" class="failed" :size="15" aria-hidden="true" />
      <Check v-else :size="15" aria-hidden="true" />
      <span class="tool-label" role="status">{{ summary }}</span>
      <span v-if="activity.running">{{ activity.running }} 项进行中</span>
      <span v-if="activity.failed" class="failed">{{ activity.failed }} 项未成功</span>
      <ChevronRight class="chevron" :size="14" aria-hidden="true" />
      <slot />
    </summary>
    <ul>
      <li v-for="group in activity.groups" :key="group.kind">
        <component :is="describe(group.kind)[1]" :size="14" aria-hidden="true" />
        <span class="kind">{{ describe(group.kind)[0] }}</span>
        <span v-if="group.total > group.running + group.failed">已结束 {{ group.total - group.running - group.failed }}</span>
        <span v-if="group.running" class="running">进行中 {{ group.running }}</span>
        <span v-if="group.failed" class="failed">未成功 {{ group.failed }}</span>
      </li>
    </ul>
  </details>
</template>
<style scoped>
.tool-activity { color: var(--muted); font-size: 12px; margin-block: 6px 9px; font-variant-numeric: tabular-nums; }
summary, li { display: flex; gap: 4px 8px; align-items: center; flex-wrap: wrap; }
summary { cursor: pointer; min-height: 32px; list-style: none; padding-block: 3px; }
summary::-webkit-details-marker { display: none; }
.tool-label { font-size: 13px; font-weight: 500; }
summary:hover .tool-label, .kind { color: var(--ink); }
[open] .chevron { transform: rotate(90deg); }
ul { margin: 2px 0 6px 7px; padding: 0 0 0 15px; list-style: none; border-left: 1px solid var(--edge); }
li { min-height: 28px; }
li span { white-space: nowrap; }
.kind { margin-right: 4px; }
.running, .working { color: var(--green); }
.failed { color: var(--phone-alert); }
@media (width <= 700px) {
  .tool-activity { margin-block: 0; min-width: 0; }
  summary { min-height: 44px; gap: 3px 6px; }
  ul { margin-block: 0 4px; }
  li { min-height: 24px; }
}
@media (width > 700px) {
  .tool-activity { font-size: 14px; line-height: 1.55; }
  .tool-label { font-size: 15px; }
  .tool-activity svg { width: 16px; height: 16px; }
}
@media (prefers-reduced-motion: no-preference) {
  .working { animation: spin 1.35s linear infinite; }
}
@keyframes spin { to { transform: rotate(360deg); } }
</style>
