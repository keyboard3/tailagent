<script setup lang="ts">
import { computed } from 'vue'
import { BookOpen, FilePenLine, Folder, Globe, Search, SquareTerminal, Asterisk, Wrench, FoldVertical } from 'lucide-vue-next'
import type { SharedStep } from './thread'

const props = defineProps<{ steps?: SharedStep[] }>()
const types = {
  read: [BookOpen, '查看', '文件'], search: [Search, '搜索', '文件'], list: [Folder, '列出', '目录'],
  edit: [FilePenLine, '修改', '文件'], command: [SquareTerminal, '运行', '命令'], web: [Globe, '搜索', '网页'],
  agent: [Asterisk, '执行', '协作任务'], tool: [Wrench, '调用', '工具'], compact: [FoldVertical, '压缩', '上下文'],
} as const
function describe(step: SharedStep) {
  const [, verb, object] = types[step.kind]
  if (step.kind === 'agent' && (step.agent || step.state === 'started'))
    return (step.agent || '协作任务') + (step.state === 'started' ? ' 已启动' : ' 已完成')
  if (step.kind === 'compact' && step.state === 'running') return '正在压缩上下文 · 可能需要几分钟'
  const prefix = step.state === 'running' ? '正在' : step.state === 'done' ? '已' : ''
  if (step.state === 'done' && step.kind === 'command') return '已运行 ' + step.count + ' 条命令'
  const target = step.file ? ' ' + step.file : object
  return prefix + verb + target + (step.count > 1 ? ' ' + step.count + ' 次' : '') +
    (step.state === 'failed' ? ' · 未成功' : '')
}
const rows = computed(() => {
  const result: {kind: SharedStep['kind']; state: SharedStep['state']; label: string}[] = []
  let group = new Map<SharedStep['kind'],SharedStep>()
  function flush() {
    const steps = [...group.values()]
    if (!steps.length) return
    const labels = steps.map(step => step.kind === 'read' && step.count > 1
      ? '已读取文件 ' + step.count + ' 次' : describe(step))
    result.push({kind: steps.length > 1 ? 'read' : steps[0].kind, state:'done', label:labels.join('，')})
    group.clear()
  }
  for (const step of props.steps ?? []) {
    if (step.state === 'done' && ['read','search','list','command'].includes(step.kind)) {
      const prev = group.get(step.kind)
      if (prev) prev.count += step.count
      else group.set(step.kind,{...step})
    } else {
      flush()
      result.push({...step,label:describe(step)})
    }
  }
  flush()
  return result
})
</script>
<template>
  <div v-for="(row,index) in rows" :key="index" class="shared-step" :class="row.state">
    <component :is="types[row.kind][0]" :class="{agent:row.kind==='agent'}" :size="15" aria-hidden="true"/>
    <span dir="auto">{{ row.label }}</span>
  </div>
</template>
<style scoped>
.shared-step { display:flex; align-items:baseline; gap:9px; margin:16px 0; color:color-mix(in srgb,var(--ink) 48%,var(--base)); font-size:15px; line-height:1.55; overflow-wrap:anywhere }
.shared-step svg { flex:none; align-self:flex-start; margin-top:4px; stroke-width:1.65 }
.shared-step .agent { color:#edb328; stroke-width:3 }
.failed { color:var(--phone-alert) }
.running { color:var(--phone-muted) }
@media (width <= 700px) { .shared-step { margin:12px 0; font-size:14px } }
</style>
