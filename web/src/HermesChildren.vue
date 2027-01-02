<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Network, RefreshCw, X } from 'lucide-vue-next'
const props=defineProps<{request:()=>Promise<{available:boolean;rows:Child[]}>;disabled:boolean}>()
type Child={id:string;title:string;status:string}
const dialog=ref<HTMLDialogElement>()
const rows=ref<Child[]>()
const busy=ref(false)
const labels:Record<string,string>={running:'执行中',completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断',pending:'等待中'}
async function refresh(){
  if(busy.value||props.disabled)return
  busy.value=true
  await nextTick()
  try{
    const data=await props.request()
    rows.value=data.available?data.rows:undefined
  }catch{rows.value=undefined}
  finally{busy.value=false}
}
function open(){
  rows.value=undefined
  dialog.value?.showModal()
  void refresh()
}
</script>
<template>
  <button class="phone-icon" aria-label="查看子任务" title="查看子任务" :disabled="disabled" @click="open"><Network :size="16"/></button>
  <Teleport to="body">
    <dialog ref="dialog" aria-label="Hermes 子任务" @click.self="dialog?.close()">
      <div class="children">
        <header><strong>Hermes 子任务</strong>
          <button aria-label="刷新子任务" :disabled="busy||disabled" @click="refresh"><RefreshCw :size="16" :class="{spinning:busy}"/></button>
          <button aria-label="关闭子任务" @click="dialog?.close()"><X :size="18"/></button>
        </header>
        <p>只显示 Hermes 能归到本会话的子任务。列表为空不代表任务已完成。</p>
        <p v-if="busy" role="status">正在核对子任务…</p>
        <p v-else-if="!rows" role="status">暂时无法读取，请确认网关支持子任务并重新打开会话。</p>
        <p v-else-if="!rows.length" role="status">当前没有可显示的子任务。</p>
        <ul v-else><li v-for="(row,index) in rows" :key="row.id"><span dir="auto">{{row.title||'子任务 '+(index+1)}}</span><small>{{labels[row.status]||'状态待核对'}}</small></li></ul>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
dialog{margin:auto;width:min(480px,93vw);max-height:82dvh;background:var(--base);color:var(--ink);padding:0;border:0;border-radius:18px}
dialog::backdrop{background:#0005}
.children{padding:20px;font-size:15px}
header,li{display:flex;align-items:center;gap:10px}
strong{margin-right:auto;font-size:17px}
header button{border:none;background:var(--surface);padding:9px;color:inherit;display:flex;border-radius:10px;cursor:pointer}
p,small{color:var(--muted);line-height:1.65;font-size:13px}
ul{padding:0;margin:0}
li{border-top:1px solid var(--line);padding:14px 0;justify-content:space-between;overflow-wrap:anywhere}
small{flex:none}
</style>
