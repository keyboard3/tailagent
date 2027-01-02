<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { X } from 'lucide-vue-next'

type Batch={key:string;createdAt:number;count:number;bytes:number}
const props=defineProps<{
  api:(path:string,body:Record<string,unknown>)=>Promise<any>
  base:string
  epoch:string
  disabled:boolean
}>()
const emit=defineEmits<{removed:[keys:string[]]}>()
const dialog=ref<HTMLDialogElement>()
const batches=ref<Batch[]>([])
const selected=ref<string[]>([])
const confirming=ref(false)
const busy=ref(false)
const error=ref('')
const status=ref('')
const formatter=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'})
const visible=computed(()=>confirming.value?batches.value.filter(b=>selected.value.includes(b.key)):batches.value)
let ticket=''
let active=true
onBeforeUnmount(()=>{active=false})

async function load(){
  if(busy.value)return
  busy.value=true
  ticket=''
  error.value=''
  status.value=''
  batches.value=[]
  selected.value=[]
  confirming.value=false
  if(!dialog.value?.open)dialog.value?.showModal()
  try{
    const result=await props.api(props.base,{action:'imageInventory',epoch:props.epoch})
    if(!active)return
    if(!Array.isArray(result.batches)||!result.ticket)throw Error()
    batches.value=result.batches
    ticket=result.ticket
  }catch{
    error.value='无法读取图片副本列表，请重新加载。'
  }finally{busy.value=false}
}
async function remove(){
  if(busy.value||!confirming.value||!selected.value.length||!ticket)return
  busy.value=true
  const keys=selected.value.slice()
  try{
    const result=await props.api(props.base,{action:'imageRemove',epoch:props.epoch,ticket,keys})
    if(!active)return
    if(result.removed!==keys.length)throw Error()
    emit('removed',keys)
    status.value='已删除 '+keys.length+' 批图片副本。'
  }catch{
    error.value='无法确认删除结果，请重新加载列表核对。'
  }finally{
    busy.value=false
    confirming.value=false
    ticket=''
    selected.value=[]
    batches.value=[]
  }
}
</script>

<template>
  <button type="button" class="manage" aria-haspopup="dialog" :disabled="disabled" @click="load">管理图片副本</button>
  <Teleport to="body">
    <dialog ref="dialog" aria-label="管理图片副本" @cancel.prevent="!busy&&dialog?.close()">
      <header>
        <strong>管理图片副本</strong>
        <button type="button" aria-label="关闭图片副本管理" :disabled="busy" @click="dialog?.close()"><X :size="18"/></button>
      </header>
      <p>TailAgent 在这台执行机保存的发送副本。删除只影响回看，不影响 Hermes 会话和本机路径文件。</p>
      <p v-if="busy" role="status">{{ confirming?'正在删除…':'正在读取…' }}</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <p v-else-if="status" role="status">{{ status }}</p>
      <p v-else-if="!batches.length">暂无图片副本。</p>
      <p v-else-if="confirming">确定删除以下 {{ selected.length }} 批图片副本？删除后无法恢复。</p>
      <div class="batches">
        <label v-for="batch in visible" :key="batch.key">
          <input v-if="!confirming" v-model="selected" type="checkbox" :value="batch.key"/>
          <span>{{ formatter.format(batch.createdAt) }} · {{ batch.count }} 张 · {{ (batch.bytes/1024).toFixed(1) }} KiB</span>
        </label>
      </div>
      <footer v-if="!busy">
        <template v-if="confirming">
          <button type="button" @click="confirming=false">返回选择</button>
          <button type="button" class="remove" @click="remove">确认删除</button>
        </template>
        <button v-else-if="!ticket" type="button" @click="load">重新加载</button>
        <button v-else-if="batches.length" type="button" :disabled="!selected.length" @click="confirming=true">删除所选副本</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.manage { display:block; border:0; background:none; color:var(--muted); font-size:12px; margin:0 8px; padding:0; min-height:32px; }
.manage:hover { color:var(--ink); }
dialog { box-sizing:border-box; width:min(440px,calc(100vw - 32px)); max-height:85dvh; padding:18px; border:1px solid var(--line); border-radius:16px; background:var(--raised); color:var(--ink); }
dialog[open] { display:flex; flex-direction:column; }
dialog::backdrop { background:#0006; }
header, footer, label { display:flex; align-items:center; gap:10px; }
header { justify-content:space-between; }
footer { justify-content:flex-end; margin-top:12px; }
p, label { font-size:14px; line-height:1.5; }
p { margin:8px 0; color:var(--muted); }
.batches { overflow:auto; min-height:0; }
label { padding:10px 0; border-top:1px solid var(--line); }
label input { width:18px; height:18px; flex:none; }
dialog button { min-height:36px; border:1px solid var(--line); border-radius:8px; background:var(--surface); color:var(--ink); padding:0 12px; }
header button { background:none; border:0; padding:0 8px; }
.remove, p[role=alert] { color:var(--phone-alert); }
</style>
