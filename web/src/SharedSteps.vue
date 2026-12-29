<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { BookOpen, FilePenLine, Folder, Globe, Search, SquareTerminal, Asterisk, Wrench, FoldVertical, Monitor, Calculator, ChevronDown, Check, CircleAlert } from 'lucide-vue-next'
import type { SharedStep } from './thread'

const props = defineProps<{ steps: SharedStep[]; active: boolean }>()
const types = {
  read: [BookOpen, '查看', '文件'], search: [Search, '搜索', '文件'], list: [Folder, '列出', '目录'],
  edit: [FilePenLine, '修改', '文件'], command: [SquareTerminal, '运行', '命令'], web: [Globe, '搜索', '网页'],
  agent: [Asterisk, '执行', '协作任务'], tool: [Wrench, '调用', '工具'], compact: [FoldVertical, '压缩', '上下文'],
} as const
const icons = { computer: Monitor, calculator: Calculator, browser: Globe }
const listId = useId()
const expanded = ref(false)
watch(() => props.active, active => { if (!active) expanded.value = false })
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
const summary = computed(() => {
  const latest = props.steps.at(-1)
  if (props.active && latest) return {
    icon: icon(latest), label: describe(latest), state: latest.state, status: stateLabel(latest),
  }
  const total = props.steps.reduce((count, step) => count + step.count, 0)
  const failed = props.steps.reduce((count, step) => count + (step.state === 'failed' ? step.count : 0), 0)
  return {
    icon: failed ? CircleAlert : Check, label: total + ' 项工具操作', state: failed ? 'failed' : 'done',
    status: failed ? failed + ' 项未成功' : undefined,
  }
})
</script>
<template>
  <div class="shared-steps">
    <button class="step-toggle" :class="summary.state" type="button" :aria-expanded="expanded" :aria-controls="listId" @click="expanded = !expanded">
      <component :is="summary.icon" :size="15" aria-hidden="true" />
      <span class="step-label" dir="auto">
        <span :key="steps.length + ':' + summary.state + ':' + summary.label" class="step-text">{{ summary.label }}</span>
      </span>
      <span v-if="summary.status" class="step-state">{{ summary.status }}</span>
      <ChevronDown :size="14" class="chevron" aria-hidden="true" />
    </button>
    <ul v-show="expanded" :id="listId" class="step-list" aria-label="工具操作记录">
      <template v-if="expanded">
        <li v-for="(step, index) in steps" :key="index" class="shared-step" :class="step.state">
          <component :is="icon(step)" :class="{ agent: step.kind === 'agent' }" :size="15" aria-hidden="true" />
          <span dir="auto">{{ describe(step) }}</span>
          <span v-if="stateLabel(step)" class="step-state">{{ stateLabel(step) }}</span>
        </li>
      </template>
    </ul>
  </div>
</template>
<style scoped>
.shared-steps { margin-block: 6px; }
.shared-step, .step-toggle { display: flex; gap: 8px; color: var(--phone-muted); font-size: 14px; line-height: 1.5; }
.shared-step svg, .step-toggle svg { flex: none; stroke-width: 1.65; }
.shared-step .agent { color: #edb328; stroke-width: 3; }
.step-toggle { align-items: center; max-width: 100%; min-height: 32px; text-align: start; background: none; padding: 0; border: 0; cursor: pointer; }
.step-label { min-width: 0; overflow: hidden; }
.step-text { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-toggle:hover, .running { color: var(--ink); }
.step-toggle[aria-expanded="false"] .chevron { transform: rotate(-90deg); }
.step-state { flex: none; font-size: .85em; white-space: nowrap; }
.step-list { list-style: none; border-inline-start: 1px solid var(--edge); padding-inline-start: 12px; margin: 3px 0 9px 7px; }
.shared-step { align-items: baseline; overflow-wrap: anywhere; }
.shared-step > svg { align-self: flex-start; margin-top: 3px; }
.shared-step + .shared-step { margin-top: 8px; }
.failed { color: var(--phone-alert); }
@media (width <= 700px) {
  .step-toggle { min-height: 44px; }
  .shared-step, .step-toggle { gap: 6px; }
}
@media (prefers-reduced-motion: no-preference) {
  .step-toggle.running > svg:first-child { animation: step-pulse 1.6s ease-in-out infinite; }
  .step-text { animation: step-enter 180ms ease-out; }
}
@keyframes step-enter { from { transform: translateY(75%); opacity: .3; } }
@keyframes step-pulse { 50% { opacity:.38 } }
</style>
