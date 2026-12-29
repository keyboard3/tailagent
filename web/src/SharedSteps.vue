<script setup lang="ts">
import { computed, ref } from 'vue'
import { BookOpen, FilePenLine, Folder, Globe, Search, SquareTerminal, Asterisk, Wrench, FoldVertical, Monitor, Calculator, ChevronDown } from 'lucide-vue-next'
import type { SharedStep } from './thread'

const props = defineProps<{ steps?: SharedStep[]; commandGroup?: { title?: string } }>()
const types = {
  read: [BookOpen, '查看', '文件'], search: [Search, '搜索', '文件'], list: [Folder, '列出', '目录'],
  edit: [FilePenLine, '修改', '文件'], command: [SquareTerminal, '运行', '命令'], web: [Globe, '搜索', '网页'],
  agent: [Asterisk, '执行', '协作任务'], tool: [Wrench, '调用', '工具'], compact: [FoldVertical, '压缩', '上下文'],
} as const
const icons = { computer: Monitor, calculator: Calculator, browser: Globe }
const detailsOpen = ref<boolean>()
const expanded = computed(() => detailsOpen.value ?? !props.commandGroup)
function describe(step: SharedStep) {
  if (step.kind === 'tool' && step.title) return step.title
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
  const result: (Pick<SharedStep, 'kind' | 'state' | 'icon' | 'title'> & {label:string})[] = []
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
// PhoneWorkspace mounts one instance per visible message anchor.
const header = computed(() => {
  const items = rows.value
  if (!items.length) return
  const newest = [...items].reverse()
  const titled = newest.find(row => row.title)
  if (!props.commandGroup && items.length < 2) return
  const running = newest.find(row => row.state === 'running')
  const latest = running ?? items[items.length - 1]
  const current = props.commandGroup
    ? { ...latest, label: props.commandGroup.title || (running ? running.label : '命令执行详情') }
    : titled && (running ?? titled)
  if (!current) return
  const failures = props.steps?.reduce((sum, step) => sum + (step.state === 'failed' ? step.count : 0), 0)
  return { current, running, failures }
})
function icon(row: Pick<SharedStep, 'kind' | 'icon'>) {
  return row.icon ? icons[row.icon] : types[row.kind][0]
}
</script>
<template>
  <button v-if="header" class="step-toggle" :class="{ active: commandGroup }" type="button" :aria-expanded="expanded" @click="detailsOpen = !expanded">
    <component :is="icon(header.current)" :size="15" aria-hidden="true" />
    <span dir="auto">{{ header.current.label }}</span>
    <span v-if="header.running && (header.running.title || commandGroup?.title)" class="step-state">运行中</span>
    <span v-if="(!expanded || commandGroup) && header.failures" class="step-state failed">{{ header.failures }} 项未成功</span>
    <ChevronDown :size="14" class="chevron" aria-hidden="true" />
  </button>
  <div v-if="!header || expanded" :class="{ 'step-list': header }">
    <div v-for="(row,index) in rows" :key="index" class="shared-step" :class="row.state">
      <component :is="icon(row)" :class="{agent:row.kind==='agent'}" :size="15" aria-hidden="true"/>
      <span dir="auto">{{ row.label }}</span>
      <span v-if="row.title && row.state !== 'done'" class="step-state">{{ row.state === 'running' ? '运行中' : row.state === 'failed' ? '未成功' : '状态未知' }}</span>
    </div>
  </div>
</template>
<style scoped>
.shared-step,.step-toggle { display:flex; align-items:baseline; gap:9px; margin:16px 0; color:color-mix(in srgb,var(--ink) 54%,var(--base)); font-size:15px; line-height:1.55; overflow-wrap:anywhere }
.shared-step svg,.step-toggle svg { flex:none; align-self:flex-start; margin-top:4px; stroke-width:1.65 }
.shared-step .agent { color:#edb328; stroke-width:3 }
.step-toggle { max-width:100%; text-align:start; background:none; padding:3px 0; border:0; cursor:pointer; margin-bottom:10px; color:color-mix(in srgb,var(--ink) 60%,var(--base)) }
.step-toggle span:first-of-type { min-width:0 }
@media (prefers-reduced-motion: no-preference) {
  .step-toggle.active > svg:first-child { animation: step-pulse 1.6s ease-in-out infinite }
}
@keyframes step-pulse { 50% { opacity:.38 } }
.step-toggle:hover,.running { color:var(--ink) }
.step-toggle[aria-expanded="false"] .chevron { transform:rotate(-90deg) }
.step-state { flex:none; font-size:.85em }
.step-list { border-left:1px solid color-mix(in srgb,var(--ink) 10%,transparent); padding-left:16px; margin:0 0 16px 7px }
.step-list .shared-step { margin:0 }
.step-list .shared-step + .shared-step { margin-top:11px }
.failed { color:var(--phone-alert) }
@media (width <= 700px) { .shared-step,.step-toggle { margin:12px 0; font-size:14px; gap:7px } .step-list { padding-left:12px } }
</style>
