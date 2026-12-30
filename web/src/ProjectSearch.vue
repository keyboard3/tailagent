<script lang="ts">
export function matchingProjects<T extends {name:string; parent?:string}>(items:T[], query:string) {
  const term = query.trim().toLocaleLowerCase()
  return items.filter(item => [item.name,item.parent].join(' ').toLocaleLowerCase().includes(term))
}
</script>

<script setup lang="ts">
import { ref } from 'vue'
import { Search, X } from 'lucide-vue-next'
defineProps<{folder:boolean; disabled:boolean}>()
const query = defineModel<string>({required:true})
const input = ref<HTMLInputElement>()
function clear(){
  query.value = ''
  input.value?.focus()
}
</script>

<template>
  <div class="project-search">
    <Search :size="18" aria-hidden="true"/>
    <input :disabled="disabled" ref="input" v-model="query" type="search" autocomplete="off"
      :aria-label="folder?'搜索当前目录':'搜索项目'" :placeholder="folder?'搜索当前层级的文件夹':'搜索项目名称或路径'"/>
    <button :disabled="disabled" v-if="query" type="button" aria-label="清空搜索" @click="clear"><X :size="16"/></button>
  </div>
</template>

<style scoped>
.project-search {
  flex-shrink:0; display:flex; align-items:center; gap:9px; padding:0 5px 0 13px; margin:10px 0 14px;
  background:var(--surface); color:var(--muted); border:1px solid var(--line); border-radius:14px;
}
.project-search:focus-within { border-color:var(--green); box-shadow:0 0 0 3px color-mix(in srgb,var(--green) 12%,transparent); }
.project-search input {
  appearance:none; flex:1; min-width:0; height:44px; margin:0; padding:0; font:inherit;
  font-size:16px; background:transparent; color:var(--ink); border:none; outline:none;
}
input::placeholder { color:var(--muted); font-size:14px; }
input::-webkit-search-cancel-button { appearance:none; }
.project-search button { display:grid; place-items:center; width:36px; height:36px; padding:0; border:none; border-radius:50%; background:transparent; color:inherit; }
</style>
