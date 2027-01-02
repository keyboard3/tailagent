<script lang="ts">
export function matchingSessions<T extends { title: string; project: string }>(rows: T[], query: string) {
  const term = query.trim().toLowerCase()
  return rows.filter(row => row.title?.toLowerCase().includes(term) || row.project?.toLowerCase().includes(term))
}
</script>

<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Search, X } from 'lucide-vue-next'

const query = defineModel<string>({ required: true })
const input = ref<HTMLInputElement>()
const trigger = ref<HTMLButtonElement>()
const expanded = ref(false)
async function open(){
  expanded.value=true
  await nextTick()
  input.value?.focus()
}
function clear() {
  query.value = ''
  input.value?.focus()
}
function close(){
  query.value = ''
  expanded.value=false
  nextTick(()=>trigger.value?.focus())
}
</script>

<template>
  <button v-show="!expanded" ref="trigger" type="button" class="search-trigger" @click="open">
    <Search :size="17" aria-hidden="true"/>搜索会话
  </button>
  <div v-if="expanded" class="session-search" @keydown.esc.stop="close">
    <Search :size="16" aria-hidden="true" />
    <input ref="input" v-model="query" type="search" autocomplete="off"
      aria-label="搜索会话" placeholder="搜索已加载的标题或项目" />
    <button v-if="query" type="button" aria-label="清空搜索" @click="clear">
      <X :size="16" aria-hidden="true" />
    </button>
    <button v-else type="button" aria-label="关闭搜索" @click="close">
      <X :size="16" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.search-trigger { display:flex; gap:12px; flex:none; width:100%; height:40px; padding:0 12px; color:var(--ink); font-size:14px; }
.session-search {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px 0 10px;
  margin-bottom: 8px;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--base);
}
.session-search:focus-within { border-color: var(--muted); }
.session-search input {
  flex: 1;
  min-width: 0;
  height: 40px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 16px;
  outline: none;
}
input::placeholder { color: var(--muted); font-size: 14px; }
input::-webkit-search-cancel-button { appearance: none; }
button {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  color: inherit;
  background: transparent;
}
button:hover { background: var(--control-hover); color: var(--ink); }
</style>
