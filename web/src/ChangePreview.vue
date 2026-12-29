<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import type { Edits } from './thread'
import DiffView from './DiffView.vue'
import { parseDiff, type DiffRow } from './diff'

const props = defineProps<{ edits: Edits }>()
const opened = ref(false)
const files = computed(() => props.edits.files.map(file => {
  const path = file.to ? file.path + ' → ' + file.to : file.path
  const lines = file.text ? file.text.replace(/\n$/, '').split('\n') : []
  const patch = file.kind === 'update' || lines.some(line => line.startsWith('@@ '))
  const rows: DiffRow[] = patch
    ? parseDiff(file.text).flatMap(part => part.rows)
    : lines.map((line, i) => file.kind === 'add'
      ? { kind: 'add', next: i + 1, text: '+' + line }
      : { kind: 'del', old: i + 1, text: '-' + line })
  if (!rows.length) rows.push(...lines.map(text => ({ text, kind: 'meta' as const })))
  return { path, rows, truncated: file.truncated }
}))
const total = computed(() => {
  const rows = files.value.flatMap(file => file.rows)
  return { plus: rows.filter(r => r.kind === 'add').length, minus: rows.filter(r => r.kind === 'del').length }
})
const source = computed(() => props.edits.files.map(file => file.text).join('\n'))
</script>

<template>
  <details class="changes" aria-label="代码变更" @toggle="opened = ($event.target as HTMLDetailsElement).open">
    <summary><ChevronRight :size="15" aria-hidden="true"/><b>代码变更 · {{ files.length }} 项</b>
      <small v-if="edits.limited || files.some(file => file.truncated)">部分预览</small>
      <small class="plus">+{{total.plus}}</small><small class="minus">−{{total.minus}}</small>
    </summary>
    <DiffView v-if="opened" :files="files" :source="source" collapsed />
  </details>
</template>
<style scoped>
.changes{margin:12px 0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--raised);color:var(--ink);font-size:13px;min-width:0;max-width:100%}
summary{display:flex;align-items:center;gap:8px;padding:10px 12px}
summary{font-size:13px;color:var(--muted);cursor:pointer;list-style:none;min-height:42px;box-sizing:border-box}
summary::-webkit-details-marker{display:none}
.changes[open]>summary svg{transform:rotate(90deg)}
b{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:550}
small{font-size:12px;font-variant-numeric:tabular-nums}
.plus{color:#13734b}.minus{color:#b52c3c}
[data-theme=dark] .plus{color:#75dbab}[data-theme=dark] .minus{color:#ffa5a8}
</style>
