<script lang="ts">
// The desktop bridge exposes these gateway notifications as ordinary messages.
// Match the envelope, never keywords in someone's answer or pasted test output.
export function hermesNotice(text: string) {
  const start = text.slice(0, 120).trimStart()
  if (/^\[ASYNC DELEGATION (?:BATCH )?COMPLETE\b/.test(start)) return '子任务报告'
  if (/^\[IMPORTANT: (?:\d+ background process results arrived\b|Background process \S+ (?:completed|exited|failed)\b)/i.test(start)
      && text.includes('[INTERNAL NOTIFICATION')) {
    return text.includes('[ASYNC DELEGATION ') ? '子任务报告' : '后台任务日志'
  }
  if (start.startsWith('[CONTEXT COMPACTION — REFERENCE ONLY]') &&
      /--- END OF CONTEXT SUMMARY [^\n]*---\s*$/.test(text.slice(-250))) return '上下文摘要'
  return ''
}

function sections(text: string) {
  const parts: { title: string; body: string; status: string }[] = []
  const lines = text.replace(/\r\n?/g,'\n').split('\n')
  let inside = false, start = -1, title = '', status = ''
  function finish(end: number) {
    if (start < 0) return
    const body = lines.slice(start,end).join('\n').trim()
    parts.push({title, body, status})
    start = -1
  }
  for (let i=0; i<lines.length; i++) {
    const line = lines[i]
    if (/^\[ASYNC DELEGATION (?:BATCH )?COMPLETE\b/.test(line)) {
      finish(i)
      inside = true
    } else if (inside && /^\[INTERNAL NOTIFICATION\b/.test(line)) {
      finish(i)
      inside = false
    } else if (inside) {
      if (line.length > 8192 || !line.trimEnd().endsWith(' ---')) continue
      const header = /^---\s+(?:\S+\s+)?TASK\s+\d+\/\d+:\s*(.*)$/i.exec(line.trimEnd().slice(0,-4))
      if (!header) continue
      finish(i)
      const meta = / \(status=([\w-]+)[^()]*\)$/.exec(header[1])
      title = header[1].slice(0,meta?.index).trim()
      status = meta?.[1] ?? ''
      start = i+1
    }
  }
  finish(lines.length)
  return parts
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, FileText } from 'lucide-vue-next'

const props = defineProps<{ text: string; label: string }>()
const expanded = ref(false)
const raw = ref(false)
watch(() => props.text, () => { expanded.value = raw.value = false })
const tasks = computed(() => props.label === '子任务报告' ? sections(props.text.trimStart()) : [])
const failed = computed(() => tasks.value.filter(t => /^(failed|error|timeout|cancelled)$/i.test(t.status)).length)
const preview = computed(() => {
  const first = tasks.value[0]
  if (!first) return ''
  const line = first.body.slice(0,160).split('\n')[0].replace(/^[#\s>*-]+|[*]+$/g,'').trim()
  return (line && !/^[|~]/.test(line) ? line : first.title).slice(0,100)
})
</script>

<template>
  <div class="hermes-report">
    <button class="report-toggle" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      <FileText :size="17" aria-hidden="true"/>
      <span class="report-summary">
        <span>{{ label }}<span v-if="tasks.length > 1"> · {{ tasks.length }} 项</span>
          <span v-if="failed" class="warning"> · {{ failed }} 项异常</span>
        </span>
        <span v-if="preview" class="preview">{{ preview }}</span>
      </span>
      <ChevronDown :size="16" aria-hidden="true"/>
    </button>
    <div v-if="expanded" class="report-content">
      <template v-if="tasks.length && !raw">
        <section v-for="(task,index) in tasks" :key="index">
          <div v-if="tasks.length > 1 || !task.body" class="task-title">
            {{ index+1 }} · {{ task.title.slice(0,64) || '子任务' }}{{ task.title.length > 64 ? '…' : '' }}
          </div>
          <slot :body="task.body" />
        </section>
      </template>
      <pre v-else tabindex="0">{{ text }}</pre>
      <div class="report-actions">
        <button v-if="tasks.length" type="button" @click="raw = !raw">{{ raw ? '查看报告' : '查看原文和日志' }}</button>
        <button type="button" @click="expanded = false; raw = false">收起</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hermes-report { min-width:0; border:1px solid var(--line); border-radius:13px; background:var(--surface); color:var(--ink); }
.report-toggle { display:flex; align-items:center; gap:10px; padding:10px 12px; min-height:44px; width:100%; text-align:left; border:0; border-radius:inherit; background:transparent; color:var(--green); }
.report-toggle[aria-expanded="true"] > :last-child { transform:rotate(180deg); }
.report-summary { flex:1; min-width:0; color:var(--ink); font-size:13px; line-height:1.5; font-weight:600; }
.preview { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-weight:400; font-size:12px; color:var(--muted); }
.warning { color:var(--danger, #be642a); }
.report-content { padding:0 12px; overflow-wrap:anywhere; }
section { padding:12px 0; border-top:1px solid var(--line); }
.task-title { color:var(--muted); font-size:12px; line-height:1.5; margin-bottom:8px; }
.report-content :deep(.markdown) { font-size:14px; line-height:1.6; }
.report-content :deep(.markdown table) { display:block; overflow:auto; max-width:100%; font-size:12px; }
.report-content :deep(.markdown :is(td,th)) { white-space:nowrap; padding:5px 7px; }
.report-content > pre { max-height:50dvh; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; line-height:1.5; }
.report-actions { display:flex; justify-content:flex-end; gap:16px; border-top:1px solid var(--line); }
.report-actions button { color:var(--green); border:0; background:transparent; font-size:12px; padding:0 3px; min-height:42px; }
</style>
