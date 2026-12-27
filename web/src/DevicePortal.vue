<script setup lang="ts">
import { ref, onBeforeUnmount, provide } from 'vue'
import { Check, Laptop, Monitor, RefreshCw, X, ChevronRight } from 'lucide-vue-next'
import OwnerShell from './OwnerShell.vue'
import { deviceKey, deviceEntry, type Device } from './devices'
import type { Platform } from './platform'
import { aim, changeDevice, forgetDevice } from './recent'

const windows=document.documentElement.hasAttribute('data-windows')
const current=ref<Device>()
const initial=ref<Platform>()
const restricted=ref(true)
const panel=ref<HTMLDialogElement>()
const peers=ref<Device[]>([])
const busy=ref(false)
const message=ref('')
const selected=ref<Device>()
const pin=ref('')
const write=ref(false)
let timer=0
const remembered='mobidesk:current-device'
if(deviceEntry&&windows){
  try{
    const saved=JSON.parse(sessionStorage.getItem(remembered)||'null')
    if(saved && typeof saved.id==='string'&&/^[\w-]{43}$/.test(saved.id)&&saved.os==='Mac'&&typeof saved.name==='string'){
      current.value=saved
      changeDevice(saved.id,saved.name)
    }
  }catch{}
}
function switchTo(p?:Device,platform?:Platform,alias=''){
  if(busy.value)return
  panel.value?.close()
  initial.value=platform
  changeDevice(p?.id||'',p?.name||'Windows')
  aim(alias)
  current.value=p
  try{
    if(p)sessionStorage.setItem(remembered,JSON.stringify(p))
    else sessionStorage.removeItem(remembered)
  }catch{}
}
async function call(path:string,body?:Record<string,unknown>){
  const headers:Record<string,string>={'X-Mobile-Request':'1'}
  if(body){
    const response=await fetch('/api/owner/status',{cache:'no-store',headers,redirect:'error',signal:AbortSignal.timeout(16000)})
    if(!response.ok)throw Error('无法核对本机状态。')
    headers['X-Owner-Generation']=(await response.json()).generation
    headers['Content-Type']='application/json'
  }
  const response=await fetch('/api/owner/devices'+path,{method:body?'POST':'GET',headers,
    body:body?JSON.stringify(body):undefined,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(16000)})
  const value=await response.json()
  if(!response.ok)throw Error(value.message||'请先更新两台设备的执行端。')
  return value
}
async function refresh(){
  const {devices}=await call('')
  peers.value=devices
  if(selected.value&&windows&&peers.value.some(p=>p.id===selected.value?.id&&p.role)){
    clearInterval(timer);pin.value='';selected.value=undefined;message.value='已连接，选择设备即可查看会话。'
  }
}
async function run(op:()=>Promise<void>){
  if(busy.value)return
  busy.value=true;message.value=''
  try{await op()}catch(e){message.value=e instanceof Error?e.message:'无法连接设备，请稍后再试。'}
  finally{busy.value=false}
}
function reset(){
  clearInterval(timer);pin.value='';write.value=false;selected.value=undefined;message.value=''
}
function open(){
  reset()
  peers.value=[]
  panel.value?.showModal()
  void run(refresh)
}
function choose(p:Device){
  if(windows&&p.role){switchTo(p);return}
  reset();selected.value=p
  if(windows)void run(async()=>{
    const value=await call('/start',{id:p.id})
    if(!panel.value?.open)return
    pin.value=value.code
    const until=Date.now()+300000
    timer=window.setInterval(()=>{
      if(Date.now()>until){reset();message.value='配对码已过期，请重新生成。'}
      else if(!busy.value)void run(refresh)
    },3000)
  })
}
function approve(){
  if(!selected.value||!/^\d{8}$/.test(pin.value))return
  void run(async()=>{
    await call('/share',{id:selected.value!.id,code:pin.value,role:write.value?'control':'read'})
    reset();await refresh();message.value='已授权，随时可以撤销。'
  })
}
function revoke(p:Device){
  void run(async()=>{
    await call('/forget',{id:p.id})
    reset();forgetDevice(p.id)
    if(current.value?.id===p.id){busy.value=false;switchTo()}
    else await refresh()
  })
}
async function jump(id:string,platform:Platform,alias:string){
  if(!id){switchTo(undefined,platform,alias);return}
  await run(async()=>{
    await refresh()
    const peer=peers.value.find(d=>d.id===id&&d.role&&d.online)
    if(!peer){forgetDevice(id);panel.value?.showModal();message.value='设备离线或授权已失效。';return}
    busy.value=false
    switchTo(peer,platform,alias)
  })
  if(message.value)panel.value?.showModal()
}
if(deviceEntry)provide(deviceKey,{current,restricted,open,jump})
onBeforeUnmount(reset)
</script>
<template>
  <OwnerShell :key="current?.id||'local'" :device="current" :initial-platform="initial" @restricted="restricted=$event" @devices="open" @home="switchTo()" />
  <dialog ref="panel" class="devices" aria-label="设备管理" @close="reset" @cancel="busy&&$event.preventDefault()" @click.self="!busy&&panel?.close()">
    <div>
      <header><strong>设备管理</strong><button aria-label="刷新设备" :disabled="busy" @click="run(refresh)"><RefreshCw :size="17"/></button><button aria-label="关闭设备管理" :disabled="busy" @click="panel?.close()"><X :size="19"/></button></header>
      <button class="device" :disabled="busy" @click="switchTo()"><Monitor :size="20"/><span>{{ windows?'Windows · 主端':'Mac · 本机' }}<small>当前网页所在的电脑</small></span><Check v-if="!current" :size="18"/></button>
      <p v-if="restricted">请在原接管浏览器中配对设备。</p>
      <p v-else>{{windows?'选择 Mac 生成配对码，再到 Mac 的 MobiDesk 网页授权。':'选择 Windows 主端，输入主端显示的配对码。'}}</p>
      <template v-for="peer in peers" :key="peer.id">
        <button class="device" :disabled="busy||restricted||!peer.online||(!windows&&!!peer.role)" @click="choose(peer)">
          <Laptop :size="20"/><span>{{ peer.name }}<small>{{ peer.online?'在线':'离线' }} · {{ peer.role==='control'?'允许控制':peer.role==='read'?'只读':'未配对' }}</small></span>
          <Check v-if="current?.id===peer.id" :size="18"/><ChevronRight v-else-if="peer.online" :size="18"/>
        </button>
        <div v-if="peer.role" class="revoke"><small>有效至 {{new Date(peer.until!).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}}</small><button :disabled="busy" @click="revoke(peer)">{{ windows?'移除设备':'撤销授权' }}</button></div>
        <section v-if="!restricted&&selected?.id===peer.id">
          <template v-if="windows">
            <output>{{pin || '生成中…'}}</output><p>5 分钟内有效，仅使用一次。请在 Mac 对应网页的「设备管理」中输入。</p>
          </template>
          <form v-else @submit.prevent="approve">
            <input v-model="pin" aria-label="主端配对码" inputmode="numeric" placeholder="8 位配对码" maxlength="8" autocomplete="off"/>
            <label><input type="checkbox" v-model="write"/>允许控制这台 Mac</label>
            <p>{{write?'允许查看会话、发送消息、改模型、审批、管理项目、接管及交还 Mac，并访问本机其他平台。':'仅共享当前账号的 Codex 会话列表与文字记录。'}} 授权持续 12 小时，任一端重启后需重新配对。</p>
            <button class="confirm" :disabled="busy||!/^\d{8}$/.test(pin)">确认{{write?'控制':'只读'}}授权</button>
          </form>
        </section>
      </template>
      <p v-if="!busy&&!peers.length&&!message">未找到同一 Tailscale 账号下的{{windows?' Mac':' Windows'}}。请检查设备是否已加入私网。</p>
      <p role="status">{{message||(busy?'正在核对设备…':'')}}</p>
    </div>
  </dialog>
</template>
<style scoped>
.devices{width:min(420px,calc(100vw - 24px));padding:0;max-height:84dvh;border:1px solid var(--line);border-radius:22px;color:var(--ink);background:var(--base);box-shadow:var(--lift);margin:auto}
.devices::backdrop{background:#09202160}
.devices>div{padding:14px 18px}
header,button,.revoke,label{display:flex;align-items:center;gap:10px}
header strong,.device span{flex:1;min-width:0;overflow-wrap:anywhere}
button{border:0;color:var(--green);background:none;min-height:40px;justify-content:center;padding:8px;font-size:14px}
.device{width:100%;text-align:left;background:var(--raised);border:1px solid var(--line);border-radius:15px;color:inherit;padding:12px 14px;margin:8px 0}
small,p{display:block;color:var(--muted);font-size:12px;line-height:1.6;margin:4px 0}
p{margin:12px 4px}
.revoke{justify-content:space-between;padding-left:8px}
.revoke button{font-size:12px}
output{display:block;text-align:center;font-size:26px;letter-spacing:4px;font-variant-numeric:tabular-nums;color:var(--green)}
input[inputmode]{width:100%;padding:12px;box-sizing:border-box;background:var(--control);border:1px solid var(--line);color:inherit;border-radius:12px;font-size:16px}
label{font-size:14px;margin-top:16px}
.confirm{background:var(--green);color:white;width:100%;border-radius:14px}
button:disabled{opacity:.6}
</style>
