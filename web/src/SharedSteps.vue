<script setup lang="ts">
import { computed } from 'vue'
import { BookOpen, FilePenLine, Folder, Globe, Search, SquareTerminal, Asterisk, Wrench, FoldVertical, Monitor, Calculator, Check, CircleAlert } from 'lucide-vue-next'
import StepDisclosure from './StepDisclosure.vue'
import type { SharedStep } from './thread'

const props = defineProps<{ steps: SharedStep[]; active: boolean }>()
const types = {
  read: [BookOpen, '查看', '文件'], search: [Search, '搜索', '文件'], list: [Folder, '列出', '目录'],
  edit: [FilePenLine, '修改', '文件'], command: [SquareTerminal, '运行', '命令'], web: [Globe, '搜索', '网页'],
  agent: [Asterisk, '执行', '协作任务'], tool: [Wrench, '调用', '工具'], compact: [FoldVertical, '压缩', '上下文'],
} as const
const icons = { computer: Monitor, calculator: Calculator, browser: Globe }
function describe(step: SharedStep) {
  if (step.kind === 'tool' && step.title) return step.title
  const [, verb, object] = types[step.kind]
  if (step.kind === 'agent' && (step.state === 'started' || step.agent && step.state === 'done'))
    return (step.agent || '协作任务') + (step.state === 'started' ? ' 已启动' : ' 已完成')
  if (step.kind === 'compact' && step.state === 'running') return '正在压缩上下文 · 可能需要几分钟'
  const prefix = step.state === 'running' ? '正在' : step.state === 'done' ? '已' : ''
  if (step.state === 'done' && step.kind === 'command') return '已运行 ' + step.count + ' 条命令'
  const name = step.file || step.agent
  const target = name ? ' ' + name : object
  return prefix + verb + target + (step.count > 1 ? ' ' + step.count + ' 次' : '')
}
function stateLabel(step: SharedStep) {
  if (step.state === 'failed') return '未成功'
  if (step.state === 'unknown') return '状态未知'
  if (step.title && step.state === 'running') return '运行中'
  if (step.title && step.state === 'done') return '已完成'
}
function icon(step: SharedStep) {
  return step.icon ? icons[step.icon] : types[step.kind][0]
}
function row(step: SharedStep) {
  return { icon: icon(step), label: describe(step), state: step.state, status: stateLabel(step), agent: step.kind === 'agent' }
}
const rows = computed(() => props.steps.map(row))
const summary = computed(() => {
  const latest = props.steps.at(-1)
  if (props.active && latest) return row(latest)
  const total = props.steps.reduce((count, step) => count + step.count, 0)
  const failed = props.steps.reduce((count, step) => count + (step.state === 'failed' ? step.count : 0), 0)
  const complete = props.steps.every(step => step.state === 'done')
  return {
    icon: failed ? CircleAlert : complete ? Check : Wrench, label: total + ' 项工具操作',
    state: failed ? 'failed' : complete ? 'done' : 'unknown',
    status: failed ? failed + ' 项未成功' : undefined,
  }
})
</script>
<template>
  <StepDisclosure :steps="rows" :summary="summary" :active="active" />
</template>
