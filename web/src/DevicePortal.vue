<script setup lang="ts">
import { noticeKey, parseNotice, hermesNoticeKey, parseHermesNotice, type HermesNotice } from './notificationLink'
import { prepareShared, type SharedArrival } from './sharedNavigation'
import { computed, shallowRef, watch, reactive, ref, nextTick, provide, onMounted, onBeforeUnmount } from 'vue'
import { Check, Laptop, Monitor, RefreshCw, X, ChevronRight } from 'lucide-vue-next'
import OwnerShell from './OwnerShell.vue'
import { availablePeer, deviceKey, deviceEntry, localEntry, type Device, type DeviceRole } from './devices'
import FirstConnection from './FirstConnection.vue'
import { localGet, localSet, agentLabels, type Platform, type External, type AgentFilter } from './platform'
import { aim, aimThread, changeDevice, forgetDevice } from './recent'
import { provideActivity, type ActivityRow } from './activity'
import { resetSharedHeads } from './sharedList'

const windows=document.documentElement.hasAttribute('data-windows')
const primary=ref(false)
const current=ref<Device>()
const jumpVersion=ref(0)
const localAlias=ref('')
const activity=provideActivity(windows,row=>void jump(row.device,row.platform,'',row),deviceEntry,()=>localAlias.value)
const inbox=ref<HTMLDialogElement>()
const showRunning=ref(false)
const waiting=computed(()=>activity.rows.value.filter(row=>!row.device&&row.platform==='codex'&&
  (row.attention||showRunning.value&&row.running)).sort((a,b)=>Number(!!b.attention)-Number(!!a.attention)))
function openInbox(tasks=false){
  showRunning.value=tasks
  activity.recheck()
  if(!inbox.value?.open)inbox.value?.showModal()
}
// Only the local Codex view mounted for this click may consume its target.
let pendingNotice: { target: NonNullable<ReturnType<typeof parseNotice>>; version: number } | undefined
provide(noticeKey, scope => {
  const pending = pendingNotice
  if (!pending || pending.version !== jumpVersion.value) return
  pendingNotice = undefined
  const fallback = () => {
    if (pending.version === jumpVersion.value) openInbox(true)
  }
  if (pending.target.scope !== scope) { void nextTick(fallback); return }
  return { ...pending.target, fallback }
})
let hermesTarget:{target:HermesNotice;version:number}|undefined
provide(hermesNoticeKey,()=>{
  const pending=hermesTarget
  hermesTarget=undefined
  if(pending?.version===jumpVersion.value)return pending.target
})
function openNotice(value: unknown){
  const hermes=parseHermesNotice(value)
  if(hermes){
    cancelSwitch()
    inbox.value?.close()
    switchTo(undefined,'hermes')
    hermesTarget={target:hermes,version:jumpVersion.value}
    return
  }
  const target = parseNotice(value)
  if (!target) { openInbox(true); return }
  cancelSwitch()
  inbox.value?.close()
  switchTo(undefined,'codex')
  pendingNotice = { target, version: jumpVersion.value }
}
function pushMessage(event:MessageEvent){
  if(event.origin && event.origin!==location.origin)return
  if(event.data?.type==='open-notice')openNotice(event.data.destination)
  if(event.data?.type==='open-inbox')openInbox()
  if(event.data?.type==='inbox-arrived'){
    resetSharedHeads()
    activity.reset()
  }
}
function openNative(event:Event){
  if(!(event instanceof CustomEvent)||typeof event.detail!=='string')return
  const target=/^native=([\w-]{43})\.([0-9a-f-]{36})$/.exec(event.detail)
  if(target){
    event.preventDefault()
    inbox.value?.close()
    switchTo(undefined,'codex','',{platform:'codex',scope:target[1],id:target[2]})
  }else if(event.detail==='inbox'){
    event.preventDefault()
    openInbox(true)
  }
}
function checkInboxLink(){
  if(location.hash.startsWith('#notice=')){
    const value=location.hash.slice(8)
    history.replaceState(history.state,'',location.pathname+location.search)
    openNotice(value)
    return
  }
  if(location.hash!=='#inbox')return
  history.replaceState(history.state,'',location.pathname+location.search)
  openInbox()
}
onMounted(()=>{
  navigator.serviceWorker?.addEventListener('message',pushMessage)
  window.addEventListener('hashchange',checkInboxLink)
  window.addEventListener('tailagent-open',openNative)
  checkInboxLink()
})
onBeforeUnmount(()=>{
  navigator.serviceWorker?.removeEventListener('message',pushMessage)
  window.removeEventListener('hashchange',checkInboxLink)
  window.removeEventListener('tailagent-open',openNative)
})
const newAgent=ref<External>()
const initial=ref<Platform>()
const restricted=ref(true)
const panel=ref<HTMLDialogElement>()
const peers=ref<Device[]>([])
const autoShared=ref(false)
const filter=ref<AgentFilter>('codex')
const installed=ref<External[]>([])
// A restored peer can mount before the local OwnerShell ever scans platforms.
async function discoverLocalAgents(signal:AbortSignal){
  try{
    const response=await fetch('/api/owner/platforms',{cache:'no-store',headers:{'X-Mobile-Request':'1'},redirect:'error',signal})
    if(signal.aborted)return
    if(response.status===401||response.status===403){installed.value=[];return}
    if(!response.ok)return
    const result=await response.json()
    if(!signal.aborted)installed.value=result.installed.filter((p:string)=>p==='hermes'||p==='deepseek'||p==='antigravity'||p==='antigravitydesktop'||p==='dshphone')
  }catch{ /* Keep the previous menu until the next discovery. */ }
}
// Device discovery updates the current peer on every successful scan.
watch(current,(peer,_,cleanup)=>{
  if(!peer?.shared||!autoShared.value)return
  const controller=new AbortController()
  cleanup(()=>controller.abort())
  void discoverLocalAgents(controller.signal)
})
const expanded=reactive(new Set<string>())
const previewKeys=reactive(new Set<string>())
const scrollOffsets=new Map<string,number>()
const all=ref(false)
const filterKey='tailagent:sidebar-filter'
let restoredFilters=false
watch([all,filter],()=>{
  if(autoShared.value&&restoredFilters)localSet(filterKey,JSON.stringify({all:all.value,agent:filter.value}))
})
const localName=windows?'Windows':'Mac'
const busy=ref(false)
const message=ref('')
const selected=ref<string>()
const readThread=ref('')
const handoffThread=ref('')
const directConnect=ref<boolean>()
const remembered='tailagent:current-device'
let savedPeer:Device|undefined
if(deviceEntry){
  try{
    const saved=JSON.parse(sessionStorage.getItem(remembered)||'null')
    if(saved && typeof saved.id==='string'&&/^[\w-]{43}$/.test(saved.id)&&['Mac','Windows'].includes(saved.os)&&typeof saved.name==='string'){
      if(saved.shared===true)savedPeer=saved
      else{
        current.value=saved
        changeDevice(saved.id,saved.name)
      }
    }
  }catch{}
}
function switchTo(p?:Device,platform?:Platform,alias='',row?:Pick<ActivityRow,'platform'|'scope'|'id'|'request'>,opened=false){
  savedPeer=undefined
  newAgent.value=undefined
  all.value=false
  const upgrading=p&&current.value?.id===p.id&&current.value.role==='read'&&p.role==='control'
  handoffThread.value=upgrading?readThread.value:''
  readThread.value=''
  panel.value?.close()
  initial.value=handoffThread.value?'codex':platform
  changeDevice(p?.id||'',p?.alias||p?.name||localAlias.value||localName)
  aim(alias)
  if(row)aimThread(row.platform,row.scope,row.id,row.request,opened)
  if(platform)jumpVersion.value++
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
  if(!response.ok&&!body&&response.status===403&&value.message==='此设备没有控制权。'){
    throw Error('当前执行端尚未支持设备直连。请更新并重启 Relay。')
  }
  if(!response.ok)throw Error(value.message||'请先更新两台设备的执行端。')
  return value
}
let discoveryVersion=0
async function refresh(){
  const version=++discoveryVersion
  const {devices,primary:isPrimary,directConnect:supported,autoShared:automatic,alias}=await call('')
  if(version!==discoveryVersion)return
  primary.value=isPrimary===true
  autoShared.value=automatic===true
  localAlias.value=typeof alias==='string'?alias:''
  peers.value=autoShared.value ? devices.map((peer:Device)=>availablePeer(peer)?{...peer,role:'control'}:peer) : devices
  directConnect.value=supported===true
  const active=current.value||savedPeer
  if(autoShared.value&&active){
    const peer=peers.value.find(p=>p.id===active.id&&availablePeer(p))
    if(!peer){
      activity.reset(active.id)
      if(!current.value?.shared)switchTo()
      else if(current.value.online)current.value={...active,online:false}
    }else if(!current.value||!current.value.shared)switchTo(peer,'codex')
    else current.value=peer
  }else if(!autoShared.value){
    all.value=false
    if(active?.shared)switchTo()
  }
  if(autoShared.value&&!restoredFilters){
    restoredFilters=true
    try{
      const saved=JSON.parse(localGet(filterKey))
      all.value=saved.all===true
      if(Object.hasOwn(agentLabels,saved.agent))filter.value=saved.agent
    }catch{ /* First visit. */ }
  }
}
async function run(op:()=>Promise<void>){
  if(busy.value)return
  busy.value=true;message.value=''
  try{await op()}catch(e){message.value=e instanceof Error?e.message:'无法连接设备，请稍后再试。'}
  finally{busy.value=false}
}
const editing=ref<{id:string;original:string}>()
const draftName=ref('')
const nameInput=ref<HTMLInputElement>()
async function editName(peer?:Device){
  message.value=''
  editing.value={id:peer?.id||'local',original:peer?.name||localName}
  draftName.value=peer ? peer.alias||peer.name : localAlias.value||localName
  await nextTick()
  nameInput.value?.select()
}
function saveName(value:string){
  const target=editing.value
  if(!target)return
  void run(async()=>{
    discoveryVersion++
    const alias=value.trim()===target.original?'':value.trim()
    const result=await call('/alias',{id:target.id,alias})
    if(target.id==='local')localAlias.value=result.alias
    else{
      const peer=peers.value.find(p=>p.id===target.id)
      if(peer)peer.alias=result.alias
      if(current.value?.id===target.id)current.value.alias=result.alias
    }
    editing.value=undefined
    activity.recheck()
  })
}
function reset(){
  editing.value=undefined
  selected.value=undefined
  message.value=''
}
function open(){
  reset()
  if(!autoShared.value){
    peers.value=[]
    directConnect.value=undefined
  }
  panel.value?.showModal()
  void run(refresh)
}
function requestControl(){
  open()
  selected.value=current.value?.id
}
function canConnect(p:Device){
  if(autoShared.value)return availablePeer(p)
  return primary.value&&directConnect.value===true&&!restricted.value&&p.online
}
const arrival=shallowRef<SharedArrival>()
const switching=ref('')
const switchError=ref('')
const showProgress=ref(false)
let navigation:AbortController|undefined
function cancelSwitch(){
  navigation?.abort()
  navigation=undefined
  switching.value=''
  showProgress.value=false
}
onBeforeUnmount(cancelSwitch)
function startExternal(name:External){
  if(busy.value||!installed.value.includes(name))return
  const keep=all.value
  switchTo(undefined,name)
  newAgent.value=name
  all.value=keep
}
function start(id:string,scope:string,project:string){
  const peer=id?peers.value.find(p=>p.id===id&&availablePeer(p)):undefined
  if(id&&!peer){switchError.value='目标设备不可用。';return}
  void openShared(peer,undefined,'',{scope,project})
}
async function openShared(peer?:Device,row?:ActivityRow,alias='',draft?:{scope:string;project:string}){
  if(busy.value)return
  cancelSwitch()
  const controller=navigation=new AbortController()
  const progress=setTimeout(()=>{if(navigation===controller)showProgress.value=true},200)
  const timeout=setTimeout(()=>controller.abort(),12000)
  switching.value=peer ? peer.alias||peer.name : localAlias.value||localName
  switchError.value=''
  ++discoveryVersion
  try{
    const catalog=row && activity.catalogs.value.find(c=>c.device===row.device&&c.scope===row.scope)
    const ready=await prepareShared(peer,row,alias,controller.signal,catalog?.generation)
    if(navigation!==controller)return
    controller.signal.throwIfAborted()
    if(draft&&draft.scope!==ready.workspace.scope)throw Error('账号已变化，请刷新列表。')
    const keepAll=all.value&&(!!ready.path||!!draft)
    arrival.value={...ready,project:draft?.project}
    switchTo(peer,'codex',alias,row,!!row)
    all.value=keepAll
    await nextTick()
    arrival.value=undefined
  }catch(error){
    if(navigation===controller)switchError.value=controller.signal.aborted?'连接超时，请重试。':
      error instanceof Error && !(error instanceof TypeError)?error.message:'目标设备暂时不可用。'
  }finally{
    clearTimeout(progress)
    clearTimeout(timeout)
    if(navigation===controller)cancelSwitch()
  }
}
function select(peer?:Device){
  if(!autoShared.value||busy.value)return
  if(peer?.id===current.value?.id){
    if(all.value&&!peer&&filter.value!=='codex'&&filter.value!=='all'){
      switchTo(undefined,filter.value)
    }else all.value=false
    return
  }
  if(!peer||availablePeer(peer))void openShared(peer)
}
function showAll(){
  if(!autoShared.value||busy.value)return
  all.value=true
  activity.reset()
}
function disable(peer:Device){
  void run(async()=>{
    discoveryVersion++
    const disabled=!peer.disabled
    await call('/disable',{id:peer.id,disabled,version:peer.version})
    peer.disabled=disabled
    activity.reset(peer.id)
    if(disabled&&current.value?.id===peer.id){
      switchTo()
      panel.value?.showModal()
    }
    await refresh()
  })
}
function connect(p:Device,role:DeviceRole){
  if(!canConnect(p))return
  void run(async()=>{
    const grant=await call('/connect',{id:p.id,role})
    if(grant.linked!==true||grant.role!==role||!Number.isFinite(grant.until)){
      throw Error('无法确认设备授权，请刷新设备列表后重试。')
    }
    switchTo({...p,role:grant.role,until:grant.until})
    activity.reset(p.id)
  })
}
function choose(p:Device){
  if(busy.value||!canConnect(p))return
  if(autoShared.value){select(p);return}
  if(p.role){switchTo(p);return}
  connect(p,'read')
}
function revoke(p:Device,direction:'inbound'|'outbound'){
  void run(async()=>{
    await call('/forget',{id:p.id,direction})
    if(direction==='inbound'){await refresh();return}
    reset();forgetDevice(p.id)
    activity.reset(p.id)
    if(current.value?.id===p.id)switchTo()
    else await refresh()
  })
}
async function jump(id:string,platform:Platform,alias:string,row?:ActivityRow){
  if(busy.value)return
  if(autoShared.value&&platform==='codex'){
    const peer=id?peers.value.find(p=>p.id===id&&availablePeer(p)):undefined
    if(id&&!peer){switchError.value='设备离线、已禁用或不支持共享。';return}
    return openShared(peer,row,alias)
  }
  if(!id){
    const keepAll=all.value&&!!row
    switchTo(undefined,platform,alias,row,!!row)
    all.value=keepAll
    return
  }
  await run(async()=>{
    await refresh()
    if(autoShared.value){
      const peer=peers.value.find(p=>p.id===id&&availablePeer(p))
      if(!peer)throw Error('设备离线、已禁用或不支持共享。')
      switchTo(peer,platform,alias,row,!!row)
      return
    }
    if(!primary.value||!directConnect.value)throw Error('请先更新两台设备的执行端。')
    const peer=peers.value.find(d=>d.id===id&&d.role&&d.online&&Number(d.until)>Date.now()&&(platform==='codex'||d.role==='control'))
    if(!peer){forgetDevice(id);panel.value?.showModal();message.value='设备离线或授权已失效。';return}
    switchTo(peer,platform,alias,row,!!row)
  })
  if(message.value)panel.value?.showModal()
}
if(deviceEntry){
  provide(deviceKey,{current,restricted,open,jump,autoShared,localAlias,peers,all,filter,installed,expanded,previewKeys,scrollOffsets,start,startExternal,select,showAll})
  let timer=0
  async function discover(){
    if(!busy.value&&!switching.value&&!document.hidden){
      try{await refresh()}catch{ /* The management panel can retry discovery. */ }
    }
  }
  onMounted(()=>{
    void discover()
    timer=window.setInterval(()=>{if(autoShared.value)void discover()},18000)
  })
  onBeforeUnmount(()=>clearInterval(timer))
}
</script>
<template>
  <FirstConnection v-if="localEntry" />
  <main v-if="current?.shared && !current.online" class="control-landing">
    <p>{{current.alias||current.name}} 当前不可用，草稿仍保留在此浏览器。</p>
    <button class="mode-alt" @click="switchTo()">返回本机</button>
    <button class="mode-alt" @click="open">设备管理</button>
  </main>
  <div v-else style="display:contents" :inert="!!switching">
  <OwnerShell :arrival="arrival" :new-agent="newAgent" @agent-started="newAgent=undefined" :key="(current ? current.id+':'+current.role : 'local')+':'+jumpVersion" :device="current" :local-alias="localAlias" :initial-platform="initial"
    :handoff-thread="handoffThread" @selection="readThread=$event" @control="requestControl"
    @restricted="restricted=$event" @devices="open" @home="switchTo()" />
  </div>
  <div v-if="showProgress" class="switch-progress" role="progressbar" :aria-label="'正在打开 '+switching">
    <button type="button" aria-label="取消切换" title="取消切换" @click="cancelSwitch"><X :size="16"/></button>
  </div>
  <div v-else-if="switchError" class="switch-notice" role="status">
    {{ switchError }}
    <button @click="switchError=''">关闭</button>
  </div>
  <dialog ref="inbox" class="devices" aria-label="通知待办" @click.self="inbox?.close()">
    <div>
      <header>
        <strong>{{ windows?'Windows':'Mac' }} · {{ showRunning?'当前任务':'当前待办' }}</strong>
        <button aria-label="重新核对待办" :disabled="activity.loading.value" @click="activity.recheck"><RefreshCw :size="17"/></button>
        <button aria-label="关闭通知待办" @click="inbox?.close()"><X :size="19"/></button>
      </header>
      <p v-if="activity.loading.value" role="status">正在核对账号和请求…</p>
      <template v-else>
        <p v-if="activity.note.value" role="status">{{ activity.note.value }}</p>
        <p v-if="!waiting.length">{{ showRunning?'当前没有可查看的 Codex 任务。':'当前没有可查看的 Codex 待办。' }}请求可能已处理，或访问权限已变化。</p>
        <button v-for="row in waiting" :key="row.id" class="device" :disabled="busy"
          @click="inbox?.close(); jump('', 'codex', '', row)">
          <span>{{ row.title || '未命名会话' }}<small v-if="row.attention">{{ row.attention==='waitingBoth'?'待答和审批':row.attention==='waitingAnswer'?'待答':'待审批' }} · {{ row.access }}</small><small v-else>进行中</small></span>
          <ChevronRight :size="17"/>
        </button>
      </template>
    </div>
  </dialog>
  <dialog ref="panel" class="devices" aria-label="设备管理" @close="reset" @cancel="busy&&$event.preventDefault()" @click.self="!busy&&panel?.close()">
    <div>
      <form v-if="editing" @submit.prevent="saveName(draftName)">
        <header><strong>编辑设备名称</strong></header>
        <p>默认名称为「{{ editing.original }}」。修改仅在当前 TailAgent 入口生效，所有访问此入口的浏览器共用。</p>
        <input ref="nameInput" v-model="draftName" aria-label="设备名称" :placeholder="editing.original" maxlength="48" :disabled="busy" />
        <div class="device-actions">
          <button type="button" :disabled="busy" @click="saveName('')">恢复默认</button>
          <button type="button" :disabled="busy" @click="reset()">取消</button>
          <button type="submit" class="allow-control" :disabled="busy||!draftName.trim()">保存</button>
        </div>
      </form>
      <template v-else>
      <header><strong>设备管理</strong><button aria-label="刷新设备" :disabled="busy" @click="run(refresh)"><RefreshCw :size="17"/></button><button aria-label="关闭设备管理" :disabled="busy" @click="panel?.close()"><X :size="19"/></button></header>
      <button class="device" :disabled="busy" @click="switchTo()"><Monitor :size="20"/><span>{{ localAlias||localName }} · 本机<small>当前网页所在的电脑</small></span><Check v-if="!current" :size="18"/></button>
      <div v-if="autoShared" class="device-actions">
        <button :disabled="busy" @click="editName()">编辑本机名称</button>
      </div>
      <p v-if="autoShared">同一账号下的共享设备可直接切换。禁用会停止两台设备间的双向转发。同账号浏览器仍可直接打开各自的网址。</p>
      <p v-else-if="primary&&restricted">请从同一 Tailscale 账号的工作区或原接管浏览器管理设备。</p>
      <p v-else-if="directConnect===false">当前执行端需要更新。请更新两台设备后重试。</p>
      <p v-else-if="directConnect">{{primary?'首次选择在线设备时以只读方式打开。需要操作时，请允许控制。':'可撤销其他设备对本机的访问。'}}</p>
      <template v-for="peer in peers" :key="peer.id">
        <template v-if="autoShared">
          <button class="device" :disabled="busy||!canConnect(peer)" @click="choose(peer)">
            <Laptop :size="20"/><span>{{ peer.alias||peer.name }}<small>{{ peer.alias ? peer.name+' · ' : '' }}{{ peer.os }} · {{ peer.disabled?'已禁用':!peer.online?'离线':peer.shared?'在线':'不支持共享' }}</small></span>
            <Check v-if="current?.id===peer.id" :size="18"/><ChevronRight v-else-if="canConnect(peer)" :size="18"/>
          </button>
          <div class="device-actions">
            <button :disabled="busy" :aria-label="'编辑 '+peer.name+' 名称'" @click="editName(peer)">编辑名称</button>
            <button :disabled="busy" @click="disable(peer)">{{ peer.disabled?'恢复':'禁用' }} {{ peer.name }}</button>
          </div>
        </template>
        <template v-else>
        <component :is="primary ? 'button' : 'div'" class="device" :disabled="primary ? busy||!canConnect(peer) : undefined" @click="choose(peer)">
          <Laptop :size="20"/><span>{{ peer.name }}<small>{{ peer.online?'在线':'离线' }} · {{ peer.role==='control'?'已允许控制':peer.role==='read'?'只读':'未连接' }}</small></span>
          <Check v-if="current?.id===peer.id" :size="18"/><ChevronRight v-else-if="canConnect(peer)" :size="18"/>
        </component>
        <div class="device-actions" v-if="peer.role||(canConnect(peer)&&peer.role!=='control')">
          <small v-if="peer.until">有效至 {{new Date(peer.until).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}}</small>
          <button v-if="canConnect(peer)&&peer.role!=='control'&&selected!==peer.id" class="allow-control" :disabled="busy" @click="selected=peer.id">允许控制</button>
          <button v-if="peer.role" :disabled="busy||(primary&&restricted)" @click="revoke(peer,'outbound')">断开本机访问</button>
        </div>
        <div class="device-actions" v-if="peer.inboundRole">
          <small>对方访问本机：{{ peer.inboundRole==='control'?'可控制':'只读' }}</small>
          <button :disabled="busy" @click="revoke(peer,'inbound')">撤销对方访问</button>
        </div>
        <section class="authorization" v-if="canConnect(peer)&&peer.role!=='control'&&selected===peer.id">
          <h3>允许控制 {{ peer.name }}</h3>
          <ul>
            <li>查看会话、发送消息、更改模型、处理审批和管理项目</li>
            <li>接管及交还目标设备，访问其上的其他平台</li>
          </ul>
          <p>授权有效期为 12 小时，可随时撤销。任一端重启后需重新授权。</p>
          <button class="confirm" :disabled="busy" @click="connect(peer,'control')">确认控制授权</button>
          <button :disabled="busy" @click="reset">取消</button>
        </section>
        </template>
      </template>
      <p v-if="(autoShared||directConnect)&&!busy&&!peers.length&&!message">未找到同一 Tailscale 账号下的其他设备。请检查设备是否已加入私网。</p>
      </template>
      <p role="status">{{message||(busy?'正在核对设备…':'')}}</p>
    </div>
  </dialog>
</template>
<style scoped>
.switch-progress{position:fixed;inset:env(safe-area-inset-top) 0 auto;z-index:1000;height:2px;overflow:visible;pointer-events:none}
.switch-progress::before{content:'';display:block;width:100%;height:100%;background:var(--green);transform-origin:left;animation:advance 10s ease-out forwards}
.switch-progress button{position:absolute;right:6px;top:4px;padding:8px;min-height:32px;border-radius:50%;background:var(--base);pointer-events:auto}
@keyframes advance{from{transform:scaleX(.12)}15%{transform:scaleX(.65)}to{transform:scaleX(.96)}}
@media(prefers-reduced-motion:reduce){.switch-progress::before{animation:none}}
.switch-notice{position:fixed;top:calc(8px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);z-index:1000;display:flex;align-items:center;gap:8px;width:max-content;max-width:94vw;overflow-wrap:anywhere;padding:0 8px 0 16px;background:var(--base);color:var(--ink);box-shadow:var(--lift);border:1px solid var(--line);border-radius:16px;font-size:13px}
.switch-notice button{flex:none}
.devices{width:min(420px,calc(100vw - 24px));padding:0;max-height:84dvh;border:1px solid var(--line);border-radius:22px;color:var(--ink);background:var(--base);box-shadow:var(--lift);margin:auto}
.devices::backdrop{background:#09202160}
.devices>div{padding:14px 18px}
form input{box-sizing:border-box;width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font-size:16px;color:inherit;background:var(--raised)}
form p,.device-actions button{overflow-wrap:anywhere}
form .device-actions{margin:10px 0 0;padding:0}
form .device-actions button:first-child{margin-right:auto}
header,button,.device,.device-actions{display:flex;align-items:center;gap:10px}
header strong,.device span{flex:1;min-width:0;overflow-wrap:anywhere}
button{border:0;color:var(--green);background:none;min-height:40px;justify-content:center;padding:8px;font-size:14px}
.device{width:100%;box-sizing:border-box;text-align:left;background:var(--raised);border:1px solid var(--line);border-radius:15px;color:inherit;padding:12px 14px;margin:8px 0}
small,p{display:block;color:var(--muted);font-size:12px;line-height:1.6;margin:4px 0}
p{margin:12px 4px}
.device-actions{justify-content:flex-end;flex-wrap:wrap;padding-left:8px;margin-bottom:12px}
.device-actions small{margin-right:auto}
.device-actions .allow-control{background:var(--control);border-radius:12px;font-weight:600;padding-inline:14px}
.authorization{background:var(--raised);border:1px solid var(--line);border-radius:15px;padding:12px;margin:8px 0 14px}
.authorization h3{font-size:14px;margin:0;overflow-wrap:anywhere}
.authorization ul{font-size:13px;line-height:1.5;margin:8px 0;padding-inline-start:20px}
.confirm{background:var(--accent);color:var(--on-accent);width:100%;border-radius:14px}
button:disabled{opacity:.6}
</style>
