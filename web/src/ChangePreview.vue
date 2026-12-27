<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import type { Edits } from './thread'
const props = defineProps<{ edits: Edits }>()
const expanded = ref(new Set<number>())
const files = computed(() => props.edits.files.map(file => {
  const lines = file.text ? file.text.replace(/\n$/,'').split('\n') : []
  const patch = file.kind === 'update' || lines.some(line => /^@@ /.test(line))
  let hunk = false
  const rows = lines.map(line => {
    if (line.startsWith('@@ ')) hunk = true
    const text = patch ? line : (file.kind === 'add' ? '+' : '-') + line
    const sign = !hunk && /^(?:\+\+\+ |--- )/.test(text) && patch ? '' : text[0]
    const style = sign === '+' ? 'plus' : sign === '-' ? 'minus' : sign === '@' ? 'hunk' : ''
    return {style,text}
  })
  return { ...file, rows, plus:rows.filter(row=>row.style==='plus').length, minus:rows.filter(row=>row.style==='minus').length }
}))
const total = computed(()=>files.value.reduce((totals,file)=>({
  plus:totals.plus+file.plus,minus:totals.minus+file.minus,partial:totals.partial||file.truncated
}),{plus:0,minus:0,partial:props.edits.limited}))
function toggle(index:number) {
  if (!expanded.value.delete(index)) expanded.value.add(index)
}
</script>
<template>
  <details class="changes" aria-label="代码变更">
    <summary><ChevronRight :size="15" aria-hidden="true"/><b>代码变更 · {{ files.length }} 项</b>
      <small v-if="total.partial">部分预览</small>
      <small class="plus">+{{total.plus}}</small><small class="minus">−{{total.minus}}</small>
    </summary>
    <div v-for="(file,i) in files" :key="file.path+i">
      <button type="button" :aria-expanded="expanded.has(i)" @click="toggle(i)">
        <ChevronRight :size="15" /><b dir="ltr">{{ file.path }}{{ file.to ? ' → '+file.to : '' }}</b>
        <small v-if="file.truncated">部分</small>
        <small class="plus">+{{ file.plus }}</small><small class="minus">−{{ file.minus }}</small>
      </button>
      <div v-if="expanded.has(i)" class="patch" tabindex="0">
        <code v-for="(line,n) in file.rows" :key="n" :class="line.style">{{ line.text || ' ' }}</code>
        <p v-if="file.truncated">改动较长，仅显示前一部分。</p>
        <p v-else-if="!file.rows.length">没有可预览的文本差异。</p>
      </div>
    </div>
  </details>
</template>
<style scoped>
.changes{margin:12px 0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--raised);color:var(--ink);font-size:13px;min-width:0;max-width:100%}
summary,button{display:flex;align-items:center;gap:8px;padding:10px 12px}
summary{font-size:13px;color:var(--muted);cursor:pointer;list-style:none;min-height:42px;box-sizing:border-box}
summary::-webkit-details-marker{display:none}
.changes[open]>summary svg{transform:rotate(90deg)}
button{width:100%;min-height:44px;text-align:left;background:none;border:0;border-top:1px solid var(--line);color:inherit;font:inherit}
button[aria-expanded=true] svg{transform:rotate(90deg)}
b{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:550}
small{font-size:12px;font-variant-numeric:tabular-nums}
.patch{overflow:auto;max-height:47dvh;overscroll-behavior:contain;background:var(--base);padding-block:6px;display:grid;grid-template-columns:minmax(100%,max-content)}
code{white-space:pre;font:12px/1.65 ui-monospace,Consolas,monospace;padding:0 12px;tab-size:2}
.plus{color:#13734b}.minus{color:#b52c3c}
:global([data-theme=dark]) .plus{color:#75dbab}:global([data-theme=dark]) .minus{color:#ffa5a8}
code.plus,code.minus{background:color-mix(in srgb,currentColor 9%,transparent)}
.hunk,p{color:var(--muted)}p{padding:0 12px}
</style>
