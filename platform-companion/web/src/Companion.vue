<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, provide } from 'vue'
import { activate, aim, clearRecent, navigate, receive } from './recent'
import { ArrowUpRight, ChevronRight, RefreshCw, Settings2, Terminal, Feather, Waves, Orbit, ShieldCheck } from 'lucide-vue-next'
import PlatformWorkspace from './PlatformWorkspace.vue'
import AgentManagement from '../../../web/src/AgentManagement.vue'
import { useManagementDialog } from '../../../web/src/useManagementDialog'
import { agentConnections } from '../../../web/src/agentConnections'
import type { Platform as Agent } from '../../../web/src/platform'
import { platformKey, names, localGet, localSet, isExternal, supported, type Platform, type External } from './platform'

const installed=ref<External[]>([])
const ready=ref(false)
const error=ref('')
const scope=ref('')
const current=ref<Platform>('codex')
const home=ref(true)
const refreshing=ref(false)
const wide = matchMedia('(min-width: 768px)')
const desktop = ref(wide.matches)
const managementEntry = ref(location.hash==='#platforms')
const { dialog, visible, show, close } = useManagementDialog()
const opening = ref(false)
const openError = ref('')
const connections = agentConnections(supported, api)
const selectable = computed(() => installed.value.filter(name => !connections.matching('blocked').includes(name)))
let generation = 0
const management = computed(() => ({
  host: location.hostname.split('.')[0] || '本机',
  supported,
  detected: installed.value,
  connected: connections.matching('connected'),
  failed: connections.matching('failed'),
  blocked: connections.matching('blocked'),
  scanning: refreshing.value || (!ready.value && !error.value),
  error: error.value,
  opening: opening.value,
  openError: openError.value,
  canOpen: !refreshing.value && !opening.value,
}))
const options=[
  {name:'codex',icon:Terminal,hint:'继续电脑上的会话',accent:'jade'},
  {name:'hermes',icon:Feather,hint:'查看桌面会话与实时进度',accent:'amber'},
  {name:'deepseek',icon:Waves,hint:'恢复上下文，继续对话',accent:'blue'},
  {name:'antigravity',icon:Orbit,hint:'连接 ACP 会话',accent:'violet'},
] as const
function resetIdentity(){
  generation++
  connections.reset()
  clearRecent(scope.value)
  void close()
  overview()
  scope.value=''
  installed.value=[]
  ready.value=false
  opening.value=false
}
async function api(path:string,body?:Record<string,unknown>){
  const identity = generation
  const observe = connections.observe(path, body)
  let form:FormData|undefined
  if(body && Array.isArray(body.files) && body.files.length){
    const {files,...payload}=body
    form=new FormData()
    form.append('payload',JSON.stringify(payload))
    for(const file of files)form.append('files',file,file.name)
  }
  const response=await fetch('/api'+path,{
    method:body?'POST':'GET',cache:'no-store',redirect:'error',credentials:'omit',
    headers:{'X-Mobile-Request':'1',...(body&&!form?{'Content-Type':'application/json'}:{})},
    body:form??(body?JSON.stringify(body):undefined),signal:AbortSignal.timeout(body?69000:12000)
  }).catch(()=>{throw new Error('连接中断，请核对原平台状态，勿重复发送。')})
  const result=await response.json()
  if(identity !== generation)throw new Error('设备身份已变化，请重新检测。')
  observe?.(response.status, result)
  if(!response.ok){
    if(response.status===401 || (response.status===403 && path==='/platforms')){
      resetIdentity()
      error.value=result.message || '请核对本机访问权限。'
    }else if(response.status===403){
      // A platform denial can also mean the entire device grant has expired.
      void scan(false,true)
    }
    throw new Error(result.message||'未能确认平台状态。')
  }
  return result
}
function overview(){
  managementEntry.value=false
  home.value=true
  current.value='codex'
  if(scope.value)localSet('tailagent:active:'+scope.value,'')
  history.replaceState(null,'',location.pathname)
}
function choose(name:Platform, alias=''){
  if(opening.value)return
  if(name==='codex'){void navigate(name,alias);return}
  if(!installed.value.includes(name)||!scope.value)return
  aim(alias)
  localSet('tailagent:active:'+scope.value,name)
  current.value=name
  managementEntry.value=false
  home.value=false
  history.replaceState(null,'',location.pathname+'#'+name)
}
async function openAgent(name: Agent){
  if(opening.value || refreshing.value)return
  if(name!=='codex' && (!ready.value || !isExternal(name) || !selectable.value.includes(name)))return
  const identity = generation
  const source = dialog.value
  opening.value=true
  openError.value=''
  try{
    if(name==='codex'){
      await close()
      if(identity===generation)await navigate(name)
      return
    }
    const result=await api('/platforms/'+name,{action:'connect'})
    if(identity!==generation || source!==dialog.value || (!source && !home.value))return
    if(!result.epoch)throw new Error('未能确认平台连接，请重试。')
    await close()
    if(identity!==generation || !ready.value || !installed.value.includes(name))return
    connections.handoff(name,result)
    opening.value=false
    choose(name)
  }catch(e){
    if(identity===generation && source===dialog.value)openError.value=e instanceof Error?e.message:'未能打开平台。'
  }finally{
    if(identity===generation)opening.value=false
  }
}
async function scan(initial=false, managementOnly=false){
  if(refreshing.value)return
  refreshing.value=true;error.value='';openError.value=''
  try{
    const result=await api('/platforms')
    if(!result.scope || !Array.isArray(result.installed))throw new Error('未能确认本机平台，请重新检测。')
    if(scope.value&&scope.value!==result.scope){
      resetIdentity()
      managementOnly=true
    }
    scope.value=result.scope
    for(const platform of supported) activate(platform, result.scope, false)
    installed.value=supported.filter(name=>result.installed.includes(name))
    connections.forgetMissing(installed.value)
    ready.value=true
    if(initial && !managementOnly){
      const last=location.hash.slice(1)||localGet('tailagent:active:'+scope.value)
      if(isExternal(last)){
        if(installed.value.includes(last)){ current.value=last;home.value=false;localSet('tailagent:active:'+scope.value,last) }
        else { overview();error.value=names[last]+' 暂不可用，请重新检测。' }
      }
    }
    const onManagementPage=visible.value || (home.value && (desktop.value || managementEntry.value))
    if(result.autoConnect===true && !managementOnly && !onManagementPage){
      const identity=generation
      for(const name of installed.value){
        if(!home.value&&name===current.value)continue
        void api('/platforms/'+name,{action:'ensure'}).catch(()=>{
          if(generation===identity && !visible.value)error.value=names[name]+' 暂未连接，选择平台可重试。'
        })
      }
    }
  }catch(e){
    ready.value=false
    installed.value=[]
    error.value=e instanceof Error?e.message:'请检查 Tailscale 连接。'
  }finally{refreshing.value=false}
}
function manage(){
  show()
  void scan(false,true)
}
provide(platformKey,{current,installed:selectable,ready,error,choose,manage,rescan:()=>void scan()})
function resize(){
  desktop.value=wide.matches
}
function resume(e:PageTransitionEvent){
  if(e.persisted){
    opening.value=false
    void scan(true,visible.value || (home.value && (desktop.value || managementEntry.value)))
  }
}
onMounted(async()=>{
  wide.addEventListener('change',resize)
  window.addEventListener('pageshow',resume)
  await receive()
  managementEntry.value=location.hash==='#platforms'
  void scan(true,managementEntry.value)
})
onBeforeUnmount(()=>{
  wide.removeEventListener('change',resize)
  window.removeEventListener('pageshow',resume)
})
async function openSettings(){
  const name=current.value
  await close()
  window.dispatchEvent(new CustomEvent('tailagent:open-settings',{detail:name}))
}
</script>

<template>
  <PlatformWorkspace v-if="!home && current!=='codex'" :key="current+scope" :name="current" :scope="scope" :api="connections.workspaceApi" @home="overview" />
  <AgentManagement v-else-if="!visible && (desktop || managementEntry)" class="management-home" v-bind="management" :can-return="false"
    @open="openAgent" @refresh="scan(false,true)" />
  <main v-else class="platform-home">
    <div class="chooser">
      <header><img src="/mark.svg" alt="" width="34" height="34"/>TailAgent
        <button aria-label="重新检测平台" :disabled="refreshing" @click="scan()"><RefreshCw :size="17" :class="{spinning:refreshing}"/></button>
      </header>
      <div class="choice-heading">
        <h1>选择平台</h1>
        <button type="button" aria-haspopup="dialog" @click="manage"><Settings2 :size="16"/>智能体管理</button>
      </div>
      <p class="subtitle">在这台 Windows 上继续对话</p>
      <div v-if="error" class="error" role="alert">{{error}}</div>
      <div class="choices">
        <button v-for="item in options" :key="item.name" class="choice" :class="item.accent"
          :aria-label="names[item.name]" :disabled="item.name!=='codex' && !installed.includes(item.name)" @click="choose(item.name)">
          <span class="icon"><component :is="item.icon" :size="22" :stroke-width="1.8"/></span>
          <span class="copy"><strong>{{names[item.name]}}</strong>
            <small>{{item.name==='codex'||installed.includes(item.name)?item.hint:ready?'未检测到本机程序':error?'暂时无法检测':'正在检测…'}}</small>
          </span>
          <ArrowUpRight v-if="item.name==='codex'" :size="18"/><ChevronRight v-else :size="18"/>
        </button>
      </div>
      <p class="note">Codex 在原入口打开。切换平台会保留当前任务，各自的草稿和阅读位置独立保存。</p>
      <footer><ShieldCheck :size="15"/>Tailscale 私网 · 仅限本机所属账号</footer>
    </div>
  </main>
  <dialog v-if="visible" ref="dialog" class="agent-management-dialog" aria-label="智能体管理" @cancel.prevent="close">
    <AgentManagement v-bind="management" :current="home ? undefined : current" can-return :back-label="home ? '返回列表' : '返回会话'"
      :has-settings="!home && current!=='codex'" @settings="openSettings" @back="close" @open="openAgent" @refresh="scan(false,true)" />
  </dialog>
</template>
<style scoped>
.management-home { height: 100dvh; }
.platform-home { min-height:100dvh; padding: max(20px,env(safe-area-inset-top)) 21px max(26px,env(safe-area-inset-bottom)); color:var(--ink); background:var(--base); }
.chooser { max-width:460px; margin:auto; }
header, footer, .choice, .icon, header button {display:flex;align-items:center}
header {gap:10px;font-size:18px;font-weight:650;letter-spacing:-.4px}
header img {border-radius:10px}
header button {margin-left:auto; justify-content:center;width:42px;height:42px;background:var(--surface);border-radius:50%;color:var(--muted);border:0}
.choice-heading {display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:clamp(32px,7dvh,80px) 0 6px}
.choice-heading button {display:flex;align-items:center;gap:6px;font-size:14px;min-height:44px;background:none;color:var(--ink);border:0;padding:0 4px}
h1 {font-size:27px;letter-spacing:-.6px;line-height:1.35;margin:0}
.subtitle,.note,footer,.error {color:var(--muted);line-height:1.7;font-size:14px;margin:0}
.choices {display:grid;gap:12px;margin:26px 0 18px}
.choice {border:1px solid var(--line);border-radius:18px;padding:18px 15px;gap:13px;text-align:left;background:var(--raised);box-shadow:var(--lift);color:var(--muted)}
.choice:active {background:var(--surface)}
.choice:disabled {opacity:.62}
.icon {width:44px;height:44px;justify-content:center;flex:none;border-radius:14px;background:var(--control-active);color:var(--green)}
.amber .icon {background:#c583221a;color:#b47926}
.violet .icon {background:#8752db1a;color:light-dark(#6742ae,#c7afff)}
.blue .icon {background:#467ee81a;color:#4581db}
.copy {flex:1;min-width:0}
strong,small {display:block}
strong {font-size:16px;font-weight:620;letter-spacing:-.3px;color:var(--ink)}
small {font-size:12px;margin-top:5px;line-height:1.5}
.note {font-size:13px}
.error {color:var(--green);margin-top:12px}
footer {gap:6px;margin-top:38px;font-size:12px}
@media(max-width:350px){.platform-home{padding-inline:14px}.choice{gap:9px;padding-inline:11px}.icon{width:36px;height:36px}}
</style>
