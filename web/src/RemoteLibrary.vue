<script setup lang="ts">
import {ref,onMounted,onBeforeUnmount} from 'vue'
import {ArrowLeft,ChevronRight,RefreshCw} from 'lucide-vue-next'
import type {Thread,Turn} from './thread'
import PlatformMenu from './PlatformMenu.vue'
import MessageBody from './MessageBody.vue'
const props=defineProps<{name:string;control:boolean;api:(path:string)=>Promise<any>}>()
defineEmits<{take:[];home:[]}>()
const rows=ref<Thread[]>([]),turns=ref<Turn[]>([])
const selected=ref(''),error=ref(''),loading=ref(false)
let seq=0,timer=0,refreshing=false
async function load(id='',quiet=false){
  if(quiet&&refreshing)return
  refreshing=true
  const n=++seq
  if(id!==selected.value)turns.value=[]
  selected.value=id
  if(!quiet)loading.value=true
  try{
    const value=await props.api('/threads'+(id?'/'+encodeURIComponent(id):''))
    if(n!==seq)return
    if(id)turns.value=value.turns
    else rows.value=value.threads
    error.value=''
  }catch(e){if(n===seq){turns.value=[];rows.value=[];error.value=e instanceof Error?e.message:'请重新连接副端。'}}
  finally{if(n===seq){loading.value=false;refreshing=false}}
}
onMounted(()=>{void load();timer=window.setInterval(()=>{if(!document.hidden&&!loading.value)void load(selected.value,true)},5000)})
onBeforeUnmount(()=>{++seq;clearInterval(timer)})
</script>
<template>
  <main class="remote">
    <header>
      <button @click="selected?load():$emit('home')"><ArrowLeft :size="17"/>{{selected?'列表':'Windows'}}</button>
      <strong>{{name}}</strong>
      <button aria-label="刷新副端会话" @click="load(selected)"><RefreshCw :size="16"/></button>
    </header>
    <PlatformMenu/>
    <div class="info">{{control?'电脑主控 · 接管后可以发送消息':'只读授权 · 仅显示会话文字'}}<button v-if="control" @click="$emit('take')">接管 Mac</button></div>
    <div class="library">
      <p v-if="error" role="alert">{{error}}</p>
      <p v-else-if="loading">正在同步…</p>
      <template v-else-if="selected">
        <section v-for="t of turns" :key="t.id">
          <article v-for="item of t.items" :key="item.id" :class="item.kind"><MessageBody :text="item.text"/></article>
        </section>
      </template>
      <template v-else>
        <button class="row" v-for="row of rows" :key="row.id" @click="load(row.id)"><span>{{row.title||'未命名会话'}}<small>{{row.project}}</small></span><ChevronRight :size="16"/></button>
        <p v-if="!rows.length">暂无会话</p>
      </template>
    </div>
  </main>
</template>
<style scoped>
.remote{height:100dvh;margin:auto;max-width:780px;display:flex;flex-direction:column;color:var(--ink);background:var(--base);padding-top:env(safe-area-inset-top)}
header,.info,button{display:flex;align-items:center;justify-content:space-between;gap:7px}
header,.info{padding:6px 14px;min-height:46px}
button{background:none;border:0;color:var(--green);font-size:14px;padding:9px 5px}
strong,span{overflow-wrap:anywhere;min-width:0}
.info,small,p{font-size:12px;color:var(--muted)}
.info button{background:var(--control-active);border-radius:12px;padding:10px 14px}
.library{flex:1;overflow:auto;min-height:0;padding:0 16px 30px}
.row{padding:15px 4px;width:100%;border-bottom:1px solid var(--line);text-align:left;font-size:15px;color:inherit}
small{display:block;margin-top:4px}article{font-size:15px;margin:12px 0;overflow-wrap:anywhere}.user{background:var(--control-active);padding:10px 16px;border-radius:16px 16px 3px 16px;margin-left:auto;width:fit-content;max-width:90%}
</style>
