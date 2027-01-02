<script setup lang="ts">
import { ref } from 'vue'

const props=defineProps<{request:()=>Promise<{available:boolean;lines:string[]}>;disabled:boolean}>()
const loading=ref(false)
const result=ref<string[]>()
async function query(){
  if(loading.value||props.disabled)return
  loading.value=true
  result.value=undefined
  try{
    const response=await props.request()
    result.value=response.available?response.lines:[]
  }catch{result.value=[]}
  finally{loading.value=false}
}
</script>
<template>
  <section class="usage">
    <div><strong>供应商额度</strong>
      <button type="button" :disabled="loading||disabled" @click="query">{{loading?'查询中…':'查询额度'}}</button>
    </div>
    <p>点击后，Hermes 可能联网查询本会话当前或下一轮使用的账号及 Nous 余额。此操作不验证新填的密钥。</p>
    <div v-if="result" role="status" class="result">
      <template v-if="result.length"><p v-for="(line,i) in result" :key="i">{{line}}</p><p>数据由 Hermes 提供，请以供应商账单为准。</p></template>
      <p v-else>未取得可核对的额度。请检查会话连接或在供应商处查看。</p>
    </div>
  </section>
</template>
<style scoped>
.usage{padding:14px 0;border-block:1px solid var(--line);font-size:14px}
.usage>div:first-child{display:flex;align-items:center;justify-content:space-between}
button{font:inherit;padding:7px 13px;background:var(--ink);color:var(--base);border-radius:20px;border:0;cursor:pointer}
button:disabled{opacity:.55}
p{margin:8px 0 0;color:var(--muted);font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.result p:first-child{color:var(--ink);font-weight:550}
</style>
