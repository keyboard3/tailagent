<script setup lang="ts">
import ConnectionView from './ConnectionView.vue'
import PlatformMenu from './PlatformMenu.vue'
import AgentManagement from './AgentManagement.vue'
import { useManagementDialog } from './useManagementDialog'
import { agentConnections } from './agentConnections'
import { deviceKey } from './devices'
import { useCollaborationBase } from './collaborationBase'
import { createHermesHandoff, hermesHandoffKey, inspectHermes, type HandoffSource } from './hermesHandoff'
import { activate, aim, aimThread, navigate, receive, splitCodex, forgetDevice } from './recent'
import PlatformWorkspace from './PlatformWorkspace.vue'
import { names, platformKey, localGet, localSet, type Platform, type External } from './platform'
import { activityKey } from './activity'
import {inject, watch, computed, onMounted, onBeforeUnmount, provide, reactive, ref} from 'vue'
import { ArrowLeftRight, Check, CircleAlert, Globe, Monitor, ShieldCheck, X, LoaderCircle } from 'lucide-vue-next'
import WindowsSession from './WindowsSession.vue'
import App from './App.vue'
import PhoneWorkspace from './PhoneWorkspace.vue'
import RemoteLibrary from './RemoteLibrary.vue'
import type { Device } from './devices'
import { takeWorkspaceResume, useWorkspaceUpdates } from './updates'
import type { SharedArrival } from './sharedNavigation'
import { fetchSharedList, invalidateSharedList } from './sharedList'
const props=defineProps<{ newAgent?:External; arrival?: SharedArrival; localAlias?:string; device?:Device;initialPlatform?:Platform;handoffThread?:string}>()
const emit=defineEmits<{'agent-started':[];devices:[];home:[];restricted:[value:boolean];selection:[id:string];control:[]}>()
const device=props.device
const resume=ref(takeWorkspaceResume(device?.id||''))
const justUpdated=ref(!!resume.value)
let updatedTimer=0
const reconnect=ref(false)
const reconnectKey='tailagent:workspace-reconnect'
function rememberDisconnect(value:boolean){
  reconnect.value=value
  try{
    if(value)sessionStorage.setItem(reconnectKey,String(Date.now()+300000))
    else sessionStorage.removeItem(reconnectKey)
  }catch{ /* The visible reminder still works without storage. */ }
}
const base=device?'/api/owner/via/'+device.id:'/api/owner'
const split=computed(()=>splitCodex&&!device&&!state.value?.platformOverview)
const namespace=(scope:string)=>device?device.id+':'+scope:scope
const sharedRoot=device?.shared?base+'/shared':'/api/shared'
const sharedBase=sharedRoot+'/workspace'
const shared=computed(()=>device?.shared===true||!device&&state.value?.sharedWorkspace===true)
const workspace=ref<{scope:string;generation:string;available:boolean;host?:string}|undefined>(props.arrival?.workspace)
const feed=inject(activityKey)
watch(workspace,(next,previous)=>{
  if(!previous||previous.scope===next?.scope&&previous.generation===next?.generation)return
  feed?.resetWorkspace(device?.id??'')
  if(previous.scope!==next?.scope){
    firstRead=undefined
    resume.value=undefined
    initialId.value=undefined
    phoneSelected.value=undefined
  }
},{flush:'sync'})
const startup=ref('')
const startupFailed=ref(false)
const paused=ref(false)
function retryStartup(){
  startupFailed.value=false
  disconnected.value=false
  startup.value=''
  void refresh(true)
}
const startupBlockers=ref<Blocker[]>([])
const sharedReady=ref(!!props.arrival)
type Status = {
  remoteWorkspace?:boolean
  remoteWindows?:boolean
  sharedWorkspace?:boolean
  delegated?:boolean; role?:'read'|'control';platformOverview?:boolean
  platforms?:boolean; canChooseAccess?:boolean; threadDesktop?:boolean; host:string; mode:'desktop'|'waiting'|'phone'|'blocked'; generation:string
  local:boolean; paired:boolean; claimed?:boolean; workspace?:boolean; trusted:boolean; changing:boolean; scope?:string; activeCount?:number; activityRevision?:number
  phase?:'checking'|'busy'|'quitting'|'starting'|'failed'
  message?:string; automatic?:boolean; cancellable?:boolean; restoring?:boolean
  blockers?:Blocker[]
}
type Blocker = {
  kind:'task'|'automation'|'app'|'unknown'
  title?:string; elapsedSeconds?:number; pid?:number; app?:string; locks?:number
  completed?:number; running?:number; unknown?:number; lastCompletedAt?:number
}
type Action = 'take'|'cancel'|'release'|'recheck'
type ActionResult = {message?:string; ready?:boolean; sameAccount?:boolean; desktopScope?:string}
const windows = !device&&document.documentElement.hasAttribute('data-windows')
const state=ref<Status|undefined>(props.arrival?.owner)
let firstRead=props.arrival
if(!device)watch(state,s=>emit('restricted',!s||(!s.paired&&s.mode!=='desktop'&&!(s.workspace&&s.trusted))),{immediate:true})
function canEnterWorkspace(status?:Status){
  if(shared.value||!device&&status?.sharedWorkspace)return !!workspace.value
  if(status?.mode!=='phone'||!status.scope||status.role==='read')return false
  if(device)return status.delegated===true&&status.role==='control'
  // The original ticket remains valid even without a shared browser identity.
  return !status.delegated&&(status.paired||status.workspace===true)
}
const dialog=ref<HTMLDialogElement>()
const dialogOpen=ref(false)
const busy=ref(false)
const error=ref('')
const disconnected=ref(false)
const notice=ref('')
const initialId=ref<string|undefined>(device?props.handoffThread:undefined)
const initialNew=ref(false)
const phoneSelected=ref<string>()
const desktopReturn=ref<{ threadId?:string; scope?:string }>()
const releasing=ref(false)
let interval:number|undefined, read=0, checking=false, destroyed=false
const platform = ref<Platform>('codex')
const initialScanPending = ref(!!props.initialPlatform && props.initialPlatform !== 'codex')
const openingJump = computed(() => !shared.value && !!props.initialPlatform && !disconnected.value &&
  (!state.value || (initialScanPending.value && state.value.platforms)))
const installed = ref<External[]>([])
const platformScope = ref('')
const discoveryError = ref('')
const discovered = ref(false)
const devices = inject(deviceKey)
const { dialog: manager, visible: managing, show: showManager, close: closeManager } = useManagementDialog()
const supported: External[] = ['hermes', 'deepseek', 'antigravity', windows ? 'dshphone' : 'antigravitydesktop']
const canManage = computed(() => !device && !disconnected.value && state.value &&
  !state.value.delegated && state.value.role !== 'read' && !state.value.changing &&
  (state.value.platforms || (split.value && (state.value.mode === 'desktop' || canEnterWorkspace(state.value)))))
const detecting = ref(false)
const detectionError = ref('')
const openingAgent = ref(false)
const openError = ref('')
const connections = agentConnections(supported, api)
const selectable = computed(() => installed.value.filter(name => !connections.matching('blocked').includes(name)))
watch([canManage, () => state.value?.generation, () => state.value?.scope, split], () => {
  connections.reset()
  if (managing.value) void closeManager()
})
function manage() {
  if (!canManage.value) return
  if (split.value) {
    // Keep the workspace in its tab. No conversation handoff on inspection.
    const target = new URL('/#platforms', location.origin)
    target.port = '10444'
    window.open(target, '_blank', 'noopener,noreferrer')
    return
  }
  showManager()
  void detect()
}
async function detect() {
  if (detecting.value || !canManage.value || !managing.value) return
  detecting.value = true
  detectionError.value = ''
  openError.value = ''
  try {
    await scan(true)
  } finally {
    detecting.value = false
  }
}
async function openManaged(name: Platform) {
  if (!managing.value || busy.value || detecting.value || openingAgent.value || !canManage.value) return
  const identity = state.value?.generation
  const scope = platformScope.value
  const source = manager.value
  const valid = () => !destroyed && canManage.value && state.value?.generation === identity &&
    platformScope.value === scope && !busy.value && (name === 'codex' || selectable.value.includes(name))
  if (!valid()) return
  openingAgent.value = true
  openError.value = ''
  try {
    // A failed open must leave the source workspace and its unsent files mounted.
    const result = name === 'codex' ? undefined : await api('/platforms/' + name, { action: 'connect' })
    if (name !== 'codex' && !result?.epoch) throw Error('未能确认助手连接，请重试。')
    if (!valid() || !source || source !== manager.value) return
    await closeManager()
    if (!valid()) return
    if (name !== 'codex') connections.handoff(name, result)
    if (devices?.autoShared.value) {
      devices.all.value = false
      devices.filter.value = name
    }
    choose(name)
  } catch (cause) {
    if (source === manager.value) openError.value = cause instanceof Error ? cause.message : '打开失败，请重试。'
  } finally {
    openingAgent.value = false
  }
}
let scanId = 0
let restored = false
const {wake:checkWeb,message:updateMessage}=useWorkspaceUpdates(device?.id||'',
  ()=>!!state.value&&(canEnterWorkspace(state.value)||!!device||platform.value!=='codex'||reconnect.value),
  ()=>!busy.value&&!disconnected.value&&!state.value?.changing&&!waiting.value&&!dialogOpen.value&&!managing.value,
  ()=>reconnect.value&&state.value?.mode==='desktop'&&platform.value==='codex')
function choose(name: Platform, alias = '') {
  resume.value=undefined
  if (name !== 'codex' && !installed.value.includes(name)) return
  if (name !== 'codex' && split.value) { void navigate(name, alias); return }
  aim(alias)
  if (name !== 'codex' && platform.value === 'codex') {
    // Handoff targets are one-shot. Let PhoneWorkspace restore its latest selection.
    initialId.value = undefined
    initialNew.value = false
  }
  platform.value = name
  if(name==='codex'&&shared.value)void refresh(true)
  if (platformScope.value) localSet('tailagent:active:' + platformScope.value, name)
}
async function scan(inspect = false) {
  const id = inspect ? scanId : ++scanId
  const current = state.value
  if (!inspect) {
    discovered.value = false
    discoveryError.value = ''
  }
  if (split.value && current && (current.mode === 'desktop' || canEnterWorkspace(current))) {
    installed.value = ['hermes', 'deepseek', 'antigravity']
    discovered.value = true
    return
  }
  if (!current?.platforms) {
    platform.value = 'codex'
    installed.value = []
    platformScope.value = ''
    discoveryError.value = current?.role==='read' ? '此设备仅授权阅读 Codex 会话。' : current?.platforms === undefined
      ? '当前执行端尚未加载多平台服务，重启新版 Relay 后可检测。'
      : '请使用本机或已验证的主控设备。'
    return
  }
  try {
    const result = await api('/platforms')
    if (id !== scanId || destroyed) return
    if (inspect && (!managing.value || !canManage.value)) return
    if (!result.scope || !Array.isArray(result.installed)) throw Error('Invalid discovery response')
    if (inspect && platformScope.value && platformScope.value !== namespace(result.scope)) {
      connections.reset()
      detectionError.value = '访问身份已变化，请刷新工作台。'
      return
    }
    if (platformScope.value !== namespace(result.scope)) connections.reset()
    platformScope.value = namespace(result.scope)
    activate('hermes', platformScope.value, false)
    activate('dshphone', platformScope.value, false)
    activate('deepseek', platformScope.value, false)
    activate('antigravity', platformScope.value, false)
    activate('antigravitydesktop', platformScope.value, false)
    installed.value = result.installed.filter((p: string) => p === 'hermes' || p === 'deepseek' || p === 'antigravity' || p === 'antigravitydesktop' || p === 'dshphone')
    discovered.value = true
    connections.forgetMissing(installed.value)
    if (inspect) {
      discoveryError.value = ''
      return
    }
    const saved=resume.value
    const destination=saved?.view==='codex'||saved?.view==='read'?'codex':
      saved?.scope===platformScope.value?saved.view:undefined
    if (!restored && (destination || props.initialPlatform || !location.hash) && !desktopReturn.value && !dialogOpen.value) {
      const last = (destination || props.initialPlatform || localGet('tailagent:active:' + platformScope.value)) as External
      if (installed.value.includes(last)) platform.value = last
    }
    restored = true
    if (!device && result.autoConnect === true) {
      const failed: string[] = []
      for (const name of installed.value) {
        if (name === platform.value) continue
        void api('/platforms/' + name, { action: 'ensure' }).then(() => {
          if (!destroyed && id === scanId) window.dispatchEvent(new Event('platform-ready'))
        }).catch(() => {
          if (destroyed || id !== scanId) return
          failed.push(names[name])
          discoveryError.value = failed.join('、') + ' 暂未连接，选择平台可重试。'
        })
      }
    }
    if (platform.value !== 'codex' && !installed.value.includes(platform.value)) choose('codex')
  } catch {
    if (id === scanId) {
      if (inspect) detectionError.value = '暂时无法检测这台电脑上的助手。请重新检测或返回会话。'
      else discoveryError.value = '暂时无法读取本机平台，请重新检测。'
    }
  }
}
watch(() => [state.value?.generation, state.value?.platforms, canEnterWorkspace(state.value), state.value?.mode].join(':'), async () => {
  const scanning = scan()
  const id = scanId
  await scanning
  if (id === scanId) initialScanPending.value = false
})
const remoteThread=ref('')
watch(()=>[state.value?.generation,state.value?.role,state.value?.mode],()=>{
  const s=state.value
  if(device&&s&&(s.mode==='desktop'||s.role==='read'))remoteThread.value=activate('codex',namespace(s.scope||s.generation))
})
function companion(){void navigate('platforms')}
provide(platformKey, { current: platform, installed, ready: discovered, error: discoveryError, choose,
  selectable,
  get manage() { return canManage.value && (discovered.value || discoveryError.value) ? manage : undefined },
  rescan:()=>split.value?companion():scan(), get companion(){return split.value?companion:undefined} })

const waiting=computed(()=>state.value?.mode==='waiting')
const automaticWaiting=computed(()=>waiting.value&&!!state.value?.automatic)
const failed=computed(()=>state.value?.phase==='failed')
const isPhone=computed(()=>state.value?.mode==='phone')
const direct=computed(()=>!device&&!state.value?.delegated&&!!(state.value?.local||state.value?.trusted))
provide('remoteWorkspaceAvailable', computed(() => direct.value && state.value?.remoteWorkspace === true))
provide('remoteWindows', computed(() => state.value?.remoteWindows === true))
const pendingControl=computed(()=>busy.value||disconnected.value||!!state.value?.changing)
const held=computed(()=>isPhone.value||state.value?.mode==='blocked')
const label=computed(()=>device?.name ?? state.value?.host ?? (windows?'Windows':'Mac'))
const directHermes=computed(()=>!!canManage.value&&!destroyed&&!device&&!split.value&&!busy.value&&
  !!state.value?.platforms&&!!platformScope.value&&selectable.value.includes('hermes'))
const collaboration=useCollaborationBase(platformScope,
  computed(()=>directHermes.value&&managing.value&&!detecting.value&&!openingAgent.value&&!detectionError.value),
  ()=>JSON.stringify([destroyed,platformScope.value,state.value?.generation,state.value?.scope,scanId]),
  valid=>inspectHermes(api,valid))
// Return navigation belongs to this verified visit only. Never index messages
// across workspaces or carry the origin in a URL or a request to Hermes.
type Origin={scope:string;generation:string;thread:string;source?:HandoffSource;result?:string}
let pendingOrigin:Origin|undefined
const handoffReturn=ref<{id:string;epoch:string;message:boolean;go:(result?:string)=>void}>()
watch([platform,platformScope,shared,split,canManage,()=>state.value?.scope,()=>state.value?.generation,
  ()=>workspace.value?.scope,()=>workspace.value?.generation],()=>{
  handoffReturn.value=undefined
  pendingOrigin=undefined
},{flush:'sync'})
provide(hermesHandoffKey,createHermesHandoff({
  base:collaboration,
  available:computed(()=>directHermes.value&&platform.value==='codex'&&(!shared.value||sharedReady.value)),
  host:computed(()=>[props.localAlias||label.value,location.hostname].join(' · ')),
  identity:()=>JSON.stringify([destroyed,platform.value,phoneSelected.value,platformScope.value,state.value?.generation,state.value?.scope,
    workspace.value?.scope,workspace.value?.generation]),
  scope:()=>platformScope.value,
  api,
  takeOrigin(scope,generation,id){
    const origin=pendingOrigin
    pendingOrigin=undefined
    if(origin?.scope===scope&&origin.generation===generation&&origin.thread===id)return origin
  },
  activate(id,listing,source){
    const workspaceState=shared.value?workspace.value:state.value
    const thread=phoneSelected.value
    if(!thread||!workspaceState?.scope||!workspaceState.generation)throw Error()
    const origin:Origin={scope:workspaceState.scope,generation:workspaceState.generation,thread,source}
    connections.handoff('hermes',listing)
    if(devices?.autoShared.value){
      devices.all.value=false
      devices.filter.value='hermes'
    }
    choose('hermes')
    // choose clears any previous jump. Set the exact target before Vue mounts.
    aimThread('hermes',platformScope.value,id)
    const go=(result?:string)=>{
      if(destroyed||platform.value!=='hermes'||handoffReturn.value?.go!==go||!canManage.value||busy.value)return
      if(devices?.autoShared.value){
        devices.all.value=false
        devices.filter.value='codex'
      }
      choose('codex')
      aimThread('codex',origin.scope,origin.thread)
      pendingOrigin={...origin,result}
    }
    handoffReturn.value={id,epoch:listing.epoch,message:!!source,go}
  }
}))
const canRelease=computed(()=>state.value?.local||state.value?.paired||state.value?.trusted)
const canRetry=computed(()=>!!(failed.value&&(direct.value||state.value?.trusted)&&(state.value?.paired||state.value?.delegated)))
const canCancel=computed(()=>canRelease.value&&state.value?.cancellable===true)
const promptedGeneration=ref<string>()
const blockedHandoff=computed(()=>automaticWaiting.value&&(state.value?.phase==='busy'||
  state.value?.phase==='checking'&&promptedGeneration.value===state.value.generation))
const canRecheck=computed(()=>blockedHandoff.value&&state.value?.cancellable&&
  (state.value.paired||state.value.delegated&&state.value.role==='control'))
const blockers=computed(()=>state.value?.phase==='busy'&&Array.isArray(state.value.blockers)?state.value.blockers:[])
function elapsed(seconds?:number){
  if(seconds===undefined||!Number.isFinite(seconds)||seconds<0)return ''
  const hours=Math.floor(seconds/3600)
  const minutes=Math.floor(seconds/60)%60
  return '已运行 '+(hours?hours+' 小时 ':'')+(minutes?minutes+' 分钟 ':'')+Math.floor(seconds%60)+' 秒'
}
function lockDetails(item:Blocker){
  const details=[]
  if(item.pid)details.push('PID '+item.pid)
  if(item.locks!==undefined)details.push(item.locks+' 个锁')
  if(item.running)details.push(item.running+' 个运行中')
  if(item.completed!==undefined)details.push(item.completed+' 个已完成')
  if(item.unknown!==undefined)details.push(item.unknown+' 个状态未知')
  if(item.lastCompletedAt){
    const date=new Date(item.lastCompletedAt)
    if(Number.isFinite(date.getTime()))details.push('最近完成于 '+date.toLocaleString())
  }
  return details.join(' · ')
}
watch([blockedHandoff,()=>state.value?.generation],([blocked,generation],[wasBlocked])=>{
  if(!blocked){
    if(wasBlocked)close()
    if(!automaticWaiting.value)promptedGeneration.value=undefined
    return
  }
  if(generation!==promptedGeneration.value){
    promptedGeneration.value=generation
    showDialog()
  }
},{flush:'post'})
const progressSteps=['等待任务结束并核验空闲','正常退出桌面并等待写锁释放','启动 Web 工作区']
const progressStep=computed(()=>state.value?.phase==='starting'?2:state.value?.phase==='quitting'?1:0)
const progressMessage=computed(()=>{
  if(state.value?.message)return state.value.message
  switch(state.value?.phase){
    case 'busy': return '尚未确认电脑空闲，正在等待。'
    case 'quitting': return '电脑已核验空闲，正在正常退出桌面并等待写锁释放。'
    case 'starting': return '桌面已退出，正在启动 Web 工作区。'
    case 'failed': return '这次接管未完成，请重试或取消等待。'
    default: return '正在检查电脑上是否有任务运行。'
  }
})
function showDialog(){
  if(dialog.value&&!dialog.value.open){
    dialog.value.showModal()
    dialogOpen.value=true
  }
}
function openDialog(){
  error.value=''
  showDialog()
  void refresh()
}
function startTakeover(){
  if(pendingControl.value)return
  if(direct.value&&state.value?.mode==='desktop')void change('take')
  else openDialog()
}
function open(id?:string){
  if(pendingControl.value)return
  if(!held.value){
    initialId.value=id
    initialNew.value=false
  }else if(!isPhone.value){
    phoneSelected.value=id||phoneSelected.value
  }
  startTakeover()
}
function openNew(){
  if(busy.value||state.value?.mode!=='desktop')return
  initialId.value=undefined
  initialNew.value=true
  startTakeover()
}
function openRelease(id?:string){
  if(busy.value)return
  phoneSelected.value=id
  openDialog()
}
function finishDesktopReturn(message?:string){
  desktopReturn.value=undefined
  if(message)notice.value=message
}
function close(){
  dialog.value?.close()
  dialogOpen.value=false
}
provide('ownerControl',reactive({open,openNew,host:label,waiting,direct,pendingControl,ready:computed(()=>!!state.value)}))
async function workspaceApi(path:string,body?:Record<string,unknown>){
  const current=workspace.value
  if(!current||!sharedReady.value||disconnected.value){
    if(path==='/threads'&&body)return {state:'rejected',message:'正在重新连接，尚未发送。'}
    throw Error('正在重新连接，请稍后再试。')
  }
  if(!body && firstRead && firstRead.path===path && firstRead.workspace.scope===current.scope &&
    firstRead.workspace.generation===current.generation){
    const detail=firstRead.detail
    firstRead=undefined
    return detail
  }
  if (!body) return api(path,body,current.generation)
  invalidateSharedList(sharedBase,current.scope,current.generation)
  try { return await api(path,body,current.generation) }
  finally { invalidateSharedList(sharedBase,current.scope,current.generation) }
}
async function api(path:string,body?:Record<string,unknown>,generation?:string):Promise<any>{
  const headers:Record<string,string>={'X-Mobile-Request':'1'}
  const observe = !device && !generation ? connections.observe(path, body) : undefined
  if(generation||state.value)headers['X-Owner-Generation']=generation||state.value!.generation
  let requestBody: BodyInit | undefined
  if(body){
    const { files, ...payload } = body
    if(Array.isArray(files) && files.length){
      if(device&&!device.shared)return {state:'rejected',message:'请在目标设备的直接入口上传附件。'}
      const form = new FormData()
      form.append('payload', JSON.stringify(payload))
      for(const file of files) form.append('files', file, file.name)
      requestBody = form
    }else{
      headers['Content-Type']='application/json'
      requestBody = JSON.stringify(body)
    }
  }
  const abort=new AbortController()
  const timer=setTimeout(()=>abort.abort(),body?65000:35000)
  try{
    const listScope=!body && (path==='/threads'||path==='/threads?fast=1'||path.startsWith('/threads?cursor=')||path.startsWith('/unread?ticket=')) && workspace.value?.scope
    const res=generation && listScope
      ? await fetchSharedList(sharedBase,listScope,generation,path,abort.signal)
      : await fetch((generation?sharedBase:base)+path,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',
        redirect:'error',headers,body:requestBody,signal:abort.signal})
    if(generation && (workspace.value?.generation!==generation||(listScope && workspace.value.scope!==listScope)))throw Error('工作区已切换。')
    if((path==='/status'||generation)&&(res.status===403||res.status===401))workspace.value=undefined
    const data=await res.json()
    observe?.(res.status, data)
    if(!res.ok){
      if(generation&&res.status===409){
        sharedReady.value=false
        void refresh(true)
      }else if(path!=='/status'&&!busy.value&&(res.status===403||res.status===409))void refresh()
      const threadWrite=/^\/threads\/[0-9a-f-]{36}$/.test(path)&&(body?.action==='send'||body?.action==='steer')
      if(data?.state==='rejected'&&(threadWrite||(generation&&path==='/threads')||(!path.startsWith('/platforms/')&&requestBody instanceof FormData)))return data
      throw Object.assign(new Error(data.message||'请刷新后核对控制状态。'), {status:res.status})
    }
    if (data?.state === 'accepted' && (body?.action === 'send' || body?.action === 'steer')) {
      const times = /^prepare;dur=([\d.]+), dispatch;dur=([\d.]+)(?:,|$)/.exec(res.headers.get('Server-Timing') ?? '')
      if (times) return { ...data, relayMs: Math.round(Number(times[1]) + Number(times[2])) }
    }
    return data
  }catch(e){
    if(e instanceof TypeError||abort.signal.aborted)throw new Error('连接中断，请核对结果，勿重复提交。')
    throw e
  }finally{clearTimeout(timer)}
}
async function refreshShared(id:number){
  const options={headers:{'X-Mobile-Request':'1'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)} as const
  try{
    const response=await fetch(sharedRoot+'/status',options)
    if(response.status===403||response.status===401)workspace.value=undefined
    if(!response.ok)throw Error('无法读取 Codex 启动状态。')
    const status=await response.json()
    if(destroyed||id!==read)return
    startupBlockers.value=!status.available&&Array.isArray(status.startup?.blockers)?status.startup.blockers:[]
    startupFailed.value=!status.available && status.startup?.phase==='failed'
    paused.value=!status.available && status.startup?.phase==='paused'
    if(!status.available){
      startup.value=status.startup?.phase==='ready'?'桌面连接已断开，正在重新检查。':
        status.startup?.message||'正在等待 Codex 连接。'
      sharedReady.value=false
      return
    }
    const result=await fetch(sharedBase+'/status',options)
    const next=await result.json()
    if(destroyed||id!==read)return
    if(!result.ok||!next.available||!next.scope||!next.generation){
      if(result.status===403||result.status===401)workspace.value=undefined
      throw Error(next.message||'请在电脑上检查 Codex 登录状态。')
    }
    next.scope=namespace(next.scope)
    workspace.value=next
    sharedReady.value=true
    startup.value=''
  }catch(e){
    if(destroyed||id!==read)return
    sharedReady.value=false
    startupFailed.value=true
    startupBlockers.value=[]
    startup.value=e instanceof Error?e.message:'无法连接 Codex。'
  }
}
async function refresh(force=false){
  if(destroyed||(!force&&(busy.value||checking||document.hidden)))return
  checking=true
  const id=++read
  try{
    if(device?.shared){
      await refreshShared(id)
      return
    }
    const fresh=await api('/status') as Status
    if(destroyed||id!==read)return
    if(device&&!fresh.delegated)throw Error('无法核对副端授权。')
    if(!device&&fresh.sharedWorkspace){
      state.value=fresh
      disconnected.value=false
      if(platform.value==='codex')await refreshShared(id)
      return fresh
    }
    const joined=canEnterWorkspace(fresh)&&!canEnterWorkspace(state.value)
    const changed=!!state.value&&(state.value.generation!==fresh.generation||disconnected.value)
    if(state.value&&state.value.generation!==fresh.generation)resume.value=undefined
    if(!device&&!fresh.restoring){
      if(!state.value&&fresh.mode==='desktop'){
        try{reconnect.value=Number(sessionStorage.getItem(reconnectKey))>Date.now()}catch{}
        if(resume.value?.view==='codex')rememberDisconnect(true)
      }
      if(canEnterWorkspace(state.value)&&fresh.mode==='desktop'&&!releasing.value)rememberDisconnect(true)
      if(joined||releasing.value)rememberDisconnect(false)
    }
    if(joined&&!fresh.paired&&!fresh.delegated){
      // Another browser took over while this one was still on the desktop page.
      initialId.value=undefined
      initialNew.value=false
    }
    const beganWaiting=!automaticWaiting.value&&fresh.mode==='waiting'&&fresh.automatic
    disconnected.value=false
    // Preserve a confirmed takeover destination through a reload of the waiting page.
    const intentKey='tailagent:owner:handoff'+(device?':'+device.id:'')
    try{
      if(fresh.mode==='waiting'&&(fresh.paired||fresh.delegated&&fresh.role==='control')){
        if(!state.value){
          const saved=JSON.parse(sessionStorage.getItem(intentKey)||'null')
          if(saved?.generation===fresh.generation){
            initialNew.value=saved.newDraft===true
            if(!initialNew.value&&typeof saved.id==='string')initialId.value=saved.id
          }
        }
        sessionStorage.setItem(intentKey,JSON.stringify({generation:fresh.generation,newDraft:initialNew.value,id:initialId.value}))
      }else sessionStorage.removeItem(intentKey)
    }catch{ /* Recovery remains optional when storage is unavailable. */ }
    state.value=fresh
    if(changed)checkWeb()
    if(joined||beganWaiting)close()
    return fresh
  }catch{if(id===read){disconnected.value=true;if(device){state.value=undefined;forgetDevice(device.id)}}}
  finally{if(id===read)checking=false}
}
async function change(action:Action){
  if(busy.value||!state.value)return
  const current=state.value
  const automatic=action==='take'&&(direct.value||!!(device&&current.delegated&&current.trusted&&current.role==='control'))
  if(action==='take'&&!automatic)return
  const returnId=action==='release'?phoneSelected.value:undefined
  read++;checking=false;busy.value=true;error.value='';notice.value=''
  releasing.value=action==='release'
  try{
    let target=current
    // Older manual tickets cannot authorize an automatic handoff.
    if(automatic&&!current.delegated&&(!current.paired||current.claimed===false)){
      if(current.mode!=='desktop')throw new Error('请先取消等待，再重新接管。')
      await api('/claim',{generation:current.generation})
      const claimed=await refresh(true)
      if(!claimed?.paired||claimed.claimed===false||!direct.value||claimed.mode!=='desktop'||claimed.local!==current.local){
        throw new Error('未能确认接管身份和电脑状态，请刷新后重试。')
      }
      target=claimed
    }
    const result=await api('/'+action,{generation:target.generation,
      ...(automatic?{automatic:true}:{})}) as ActionResult
    if(action==='release'){
      const recoveryScope=windows&&result.desktopScope&&/^[\w-]{43}$/.test(result.desktopScope)
        ?result.desktopScope:undefined
      const mayRestore=result.ready===true&&result.sameAccount===true&&(!windows||!!recoveryScope)
      desktopReturn.value={threadId:mayRestore?returnId:undefined,scope:mayRestore?recoveryScope:undefined}
    }
    await refresh(true)
    if(result.message)notice.value=result.message
    if(['release','cancel'].includes(action)||(action==='take'&&isPhone.value)){
      close()
      if(action!=='take'){
        initialId.value=undefined
        initialNew.value=false
        phoneSelected.value=undefined
      }
    }
  }catch(e){
    error.value=e instanceof Error?e.message:'操作未确认，请核对控制状态。'
    const fresh=await refresh(true)
    if(action==='release'&&fresh?.mode==='desktop'){
      desktopReturn.value={}
      notice.value=error.value
      close()
    }
  }finally{busy.value=false;releasing.value=false}
}
function visibility(){if(!document.hidden)void refresh()}
onMounted(async()=>{
  if(justUpdated.value)updatedTimer=window.setTimeout(()=>{justUpdated.value=false},2800)
  const prepared=!!props.arrival
  firstRead=undefined
  if(!device)await receive()
  if(destroyed)return
  if(!prepared)void refresh()
  else if(!device)void scan()
  let ticks=0
  interval=window.setInterval(()=>{
    ticks++
    if(shared.value||automaticWaiting.value||ticks%3===0)void refresh()
  },2000)
  document.addEventListener('visibilitychange',visibility)
})
onBeforeUnmount(()=>{destroyed=true;clearInterval(interval);clearTimeout(updatedTimer);document.removeEventListener('visibilitychange',visibility)})
async function openSettings(){
  const name=platform.value
  await closeManager()
  window.dispatchEvent(new CustomEvent('tailagent:open-settings',{detail:name}))
}
</script>
<template>
  <dialog v-if="managing" ref="manager" class="agent-management-dialog" aria-label="智能体管理" @cancel.prevent="closeManager">
    <AgentManagement :collaboration="collaboration" :host="localAlias || state?.host || '本机'" :current="platform" :supported="supported"
      :detected="detectionError ? [] : installed" :connected="connections.matching('connected')" :failed="connections.matching('failed')"
      :blocked="connections.matching('blocked')" :scanning="detecting" :error="detectionError" :open-error="openError" :opening="openingAgent" can-return
      :can-open="!!canManage && !busy && !openingAgent" :has-settings="(platform!=='codex' ? !!(platformScope && state?.platforms) : !!(shared && workspace || state?.scope && canEnterWorkspace(state)))" @settings="openSettings" @back="closeManager" @refresh="detect" @open="openManaged" />
  </dialog>
  <ConnectionView v-if="openingJump" title="正在打开会话"/>
  <main v-else-if="device&&!shared&&!state" class="control-landing">
    <Monitor :size="27"/><h1>{{device.name}}</h1>
    <p>{{disconnected?'副端离线、执行端尚未更新或授权已失效。不会自动重发消息。':'正在核对副端连接…'}}</p>
    <button class="mode-alt" @click="emit('home')">返回本机</button><button class="mode-alt" @click="emit('devices')">设备管理</button>
  </main>
  <ConnectionView v-else-if="!shared && state?.restoring" title="正在恢复 Web 主控" message="正在核对账号和会话归属，桌面任务会继续运行。"/>
  <PlatformWorkspace v-else-if="platform !== 'codex' && platformScope && state?.platforms" :key="platform + platformScope"
    :handoff-return="handoffReturn"
    :generation="state.generation"
    :start-new="newAgent===platform" @agent-started="emit('agent-started')" :name="platform" :scope="platformScope" :api="connections.workspaceApi" :resume="resume" :remote="!!device" />
  <PhoneWorkspace v-else-if="shared && workspace" :key="workspace.generation+':'+workspace.scope"
    :host="device?.name || workspace.host || label" :host-alias="device ? props.device?.alias : props.localAlias"
    :scope="workspace.scope" :generation="workspace.generation" :base="sharedBase"
    :api="workspaceApi" :start-project="arrival?.project" :resume="resume" :busy="!sharedReady||disconnected" :initial-id="initialId"
    @refresh="refresh()" @selected="id=>phoneSelected=id||undefined" />
  <ConnectionView v-else-if="shared || (!device&&!state)"
    :paused="paused"
    :failed="startupFailed || disconnected" :title="startupFailed || disconnected ? '无法连接 Codex' : paused ? 'Codex 保活已暂停' : '正在连接 Codex'"
    :message="disconnected ? '暂时无法获取电脑状态。' : startup" @retry="retryStartup">
    <template #navigation>
      <button v-if="device?.shared" class="text-button" @click="emit('home')">返回本机</button>
      <PlatformMenu v-else/>
    </template>
    <ul v-if="startupBlockers.length" class="handoff-blockers" aria-label="等待原因">
      <li v-for="(item,index) in startupBlockers" :key="index">
        <strong v-if="item.kind==='task'||item.kind==='automation'">{{item.title||'任务进行中'}} {{elapsed(item.elapsedSeconds)}}</strong>
        <span v-else>{{lockDetails(item)}}</span>
      </li>
    </ul>
    <template #help>请在电脑上确认 Codex 已登录、Relay 正在运行。如果仍无法连接，请查看 Relay 启动日志。</template>
  </ConnectionView>
  <RemoteLibrary v-else-if="device&&state&&(state.mode==='desktop'||state.role==='read')" :key="state.generation" :name="device.name"
    :api="api" :initial-thread="remoteThread||initialId" :control="state.role==='control'" :resume="resume"
    :scope="namespace(state.scope||state.generation)" @take="open" @home="emit('home')"
    @selection="id=>{initialId=id||undefined;emit('selection',id)}" @control="emit('control')"/>
  <PhoneWorkspace v-else-if="state?.scope && canEnterWorkspace(state)" :key="state.generation+':'+state.scope" :generation="state.generation" :host="label" :scope="namespace(state.scope)" :base="base"
    :can-choose-access="direct && state.canChooseAccess===true" :thread-desktop="windows && state.threadDesktop===true"
    :activity-revision="state.activityRevision" :initial-id="initialNew ? undefined : initialId" :initial-new="initialNew" :busy="busy||disconnected||state.changing" :api="api" :resume="resume"
    @refresh="refresh()" @selected="id => phoneSelected = id || undefined" @release="openRelease" />
  <main v-else-if="automaticWaiting" class="control-landing automatic-landing">
    <section class="progress-panel" aria-labelledby="progress-title">
      <div class="progress-host"><Monitor :size="16"/><span>{{label}}</span></div>
      <div class="progress-icon" :class="{'progress-icon-error':failed}">
        <CircleAlert v-if="failed" :size="25"/>
        <ArrowLeftRight v-else :size="25"/>
      </div>
      <h1 id="progress-title">{{failed?'接管未完成':'正在接管电脑'}}</h1>
      <p class="progress-message" role="status">{{progressMessage}}</p>
      <ol v-if="!failed" class="progress-steps" aria-label="接管进度">
        <li v-for="(step,index) in progressSteps" :key="step" :aria-current="index===progressStep?'step':undefined"
          :class="{'step-current':index===progressStep,'step-done':index<progressStep}">
          <span class="step-icon" aria-hidden="true">
            <Check v-if="index<progressStep" :size="14"/>
            <LoaderCircle v-else-if="index===progressStep" class="spinning" :size="15"/>
            <span v-else class="step-dot"/>
          </span>
          {{step}}
        </li>
      </ol>
      <p v-if="!failed" class="progress-detail">确认任务空闲后会请求桌面正常退出，等会话写锁释放后再启动 Web 工作区。最多等待 10 分钟。你可以稍后回来查看。</p>
      <p v-else-if="direct&&!state?.paired" class="progress-detail">这次交接已失效。请取消等待，再重新接管。</p>
      <p v-if="busy" class="progress-detail" role="status">正在提交，请稍候…</p>
      <p v-if="error" class="mode-error" role="alert">{{error}}</p>
      <button v-if="canRetry" class="mode-action" :disabled="busy||disconnected||state?.changing" @click="change('take')">重试接管</button>
      <button v-if="blockedHandoff" class="mode-action" @click="showDialog">查看等待原因</button>
      <button v-if="canCancel" class="mode-alt" :disabled="busy||disconnected" @click="change('cancel')">取消等待</button>
      <button v-if="device" class="mode-alt" :disabled="busy" @click="emit('home')">返回本机</button>
    </section>
  </main>
  <main v-else-if="held || waiting" class="control-landing">
    <Globe v-if="isPhone" :size="29"/><ArrowLeftRight v-else :size="29"/>
    <h1>{{waiting?'等待电脑释放':isPhone?'Web 主控中':'控制连接已断开'}}</h1>
    <p>{{waiting?'请等当前任务结束并确认会话空闲，然后继续接管。':isPhone?'当前浏览器无法加入工作区。请使用本机地址或已验证的同账号 Tailscale 地址。':'请核对后台状态，确认释放后再由电脑接手。'}}</p>
    <PlatformMenu />
    <button v-if="canRelease" class="mode-action" @click="openDialog">{{waiting?'继续交接':'交还电脑'}}</button>
  </main>
  <WindowsSession v-else-if="windows" :handoff="desktopReturn" @handoff-complete="finishDesktopReturn" />
  <App v-else :desktop-generation="state?.generation" :handoff-returning="!!desktopReturn" :handoff-thread-id="desktopReturn?.threadId" @handoff-complete="finishDesktopReturn" />
  <div v-if="shared&&workspace&&platform==='codex'&&(!sharedReady||disconnected)" class="owner-toast" role="status">
    {{ paused||startupFailed ? '' : '正在重新连接。' }}{{ startup }}
    <button @click="refresh(true)">重试</button>
  </div>
  <div v-else-if="!shared&&(device||state)&&(notice&&!waiting||disconnected||error&&!automaticWaiting)&&!dialogOpen" class="owner-toast" role="status">
    {{disconnected?'无法核对主控状态':error||notice}}
    <button v-if="disconnected" @click="refresh()">重试</button><button v-else @click="notice='';error=''" aria-label="关闭提示"><X :size="16"/></button>
  </div>
  <div v-else-if="!shared&&reconnect&&state?.mode==='desktop'&&direct&&platform==='codex'&&!dialogOpen" class="owner-toast" role="status">
    Web 主控已结束
    <button :disabled="pendingControl" @click="open()">重新接管</button>
    <button aria-label="关闭接管提示" @click="rememberDisconnect(false)"><X :size="16"/></button>
  </div>
  <div v-else-if="(updateMessage||justUpdated)&&!dialogOpen" class="owner-toast web-update" role="status">
    <Check v-if="justUpdated" :size="15"/>{{updateMessage||'已自动更新网页'}}
  </div>
  <dialog v-if="!shared" ref="dialog" class="mode-panel" aria-labelledby="mode-title" @cancel="busy && $event.preventDefault()" @close="dialogOpen=false">
    <div class="mode-top">
      <h2 id="mode-title">{{blockedHandoff?(state?.phase==='checking'?'正在重新检测':'接管暂时受阻'):releasing?'正在交还电脑':initialNew&&!held?'接管后新建会话':'设备控制'}}</h2>
      <button class="icon-button" :aria-label="blockedHandoff?'关闭等待原因':'关闭设备控制'" :disabled="busy" @click="close()"><X :size="19"/></button>
    </div>
    <div class="mode-host"><component :is="isPhone?Globe:Monitor" :size="20"/>
      <strong>{{label}}</strong><span>{{waiting?'等待交接':isPhone?'Web 主控':held?'待核对':'电脑主控'}}</span>
    </div>
    <template v-if="blockedHandoff">
      <p role="status">{{progressMessage}}</p>
      <ul v-if="blockers.length" class="handoff-blockers" aria-label="等待原因">
        <li v-for="(item,index) in blockers" :key="index">
          <template v-if="item.kind==='task'">
            <strong>运行中的会话 · {{item.title || '未提供标题'}}</strong>
            <span v-if="elapsed(item.elapsedSeconds)">{{elapsed(item.elapsedSeconds)}}</span>
          </template>
          <template v-else-if="item.kind==='automation'">
            <strong>定时任务 · {{item.title || '未提供名称'}}</strong>
          </template>
          <template v-else-if="item.kind==='app'||item.kind==='unknown'">
            <strong>{{item.kind==='app'?(item.app||'持锁应用'):'未知进程'}}</strong>
            <span v-if="lockDetails(item)">{{lockDetails(item)}}</span>
            <span v-if="item.kind==='app'">请先确认任务已结束、工作已保存。若仍被占用，可手动退出该应用。</span>
            <span v-else>请在电脑上的活动监视器或任务管理器中核对进程及其用途。</span>
          </template>
        </li>
      </ul>
      <p v-if="disconnected" class="mode-error" role="alert">暂时无法核对电脑状态，正在重试。</p>
      <button v-if="canRecheck" class="mode-action" :disabled="pendingControl||state?.phase==='checking'" @click="change('recheck')">重新检测</button>
      <button class="mode-alt" :disabled="busy" @click="close()">继续等待</button>
      <button v-if="canCancel" class="mode-alt" :disabled="busy||disconnected" @click="change('cancel')">取消接管</button>
    </template>
    <template v-else-if="held">
      <p v-if="state?.activeCount">还有 {{state.activeCount}} 个任务在运行。请等待完成，或先在会话中停止任务。</p>
      <p v-else>交还后，所有浏览器都会退出 Web 工作区。若桌面 Codex 已关闭，会尝试重新打开；未能打开时请手动启动。草稿不会自动发送。</p>
      <button v-if="canRelease" class="mode-action" :disabled="busy||!!state?.activeCount" @click="change('release')">确认交还电脑</button>
    </template>
    <template v-else-if="waiting">
      <p>{{notice||'请先结束正在运行的任务并确认会话空闲，再继续接管。'}}</p>
      <p>交接期间不会强制停止任务，也不会自动重发消息。</p>
      <button v-if="state?.paired||state?.delegated" class="mode-action" :disabled="busy" @click="change('take')">{{initialNew?'接管并打开新建草稿':'自动完成交接'}}</button>
      <button v-if="canRelease" class="mode-alt" :disabled="busy" @click="change('cancel')">取消交接，保留电脑主控</button>
    </template>
    <template v-else-if="device&&state?.delegated&&state.role==='control'">
      <div class="mode-verified"><ShieldCheck :size="17"/><span>已获得设备控制授权</span></div>
      <p>确认任务空闲后，TailAgent 会请求桌面应用正常退出，等会话写锁释放后再开启 Web 工作区。</p>
      <button class="mode-action" :disabled="pendingControl" @click="change('take')">接管电脑</button>
    </template>
    <p v-else>无法验证当前浏览器。请直接使用本机地址，或通过同一账号的 Tailscale 私网地址打开。</p>
    <p v-if="busy" role="status"><LoaderCircle class="spinning" :size="14"/> {{releasing?'正在交还控制权并核对桌面状态…':'正在核对，请稍候…'}}</p>
    <p v-if="error" class="mode-error" role="alert">{{error}}</p>
  </dialog>
</template>
<style scoped>
.control-landing {display:grid;place-items:center;align-content:center;min-height:90dvh;padding:24px;max-width:440px;margin:auto;text-align:center;color:var(--ink)}
.control-landing h1 {font-size:21px;margin:20px 0 0}
.mode-panel {width:min(400px,calc(100% - 24px));max-height:88dvh;overflow:auto;background:var(--base);color:var(--ink);border:1px solid var(--line);border-radius:22px;padding:18px 20px 22px;box-shadow:0 12px 60px #0b26222b;overflow-wrap:anywhere}
.handoff-blockers {display:grid;gap:8px;list-style:none;padding:0;margin:0 0 8px;font-size:14px;line-height:1.55}
.handoff-blockers li {display:grid;gap:4px;min-width:0;background:var(--control);border-radius:12px;padding:12px}
.handoff-blockers span {color:var(--muted);font-size:13px}
.mode-panel::backdrop {background:#071e1e62}
.mode-top,.mode-host,.owner-toast {display:flex;align-items:center;gap:10px}
.mode-top {justify-content:space-between;margin-bottom:12px}
.mode-top h2 {margin:0;font-size:19px}
.mode-host {background:var(--control);padding:15px;border-radius:14px;font-size:14px}
.mode-host span {color:var(--green);margin-left:auto;font-size:13px}
.mode-panel p,.control-landing p {font-size:14px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere;margin:16px 0}
.mode-panel .mode-error,.progress-panel .mode-error {color:var(--danger,#b44b3b)}
.mode-verified {display:flex;align-items:center;gap:7px;margin-top:18px;color:var(--green);font-size:13px;font-weight:650}
.automatic-landing {min-height:100dvh;max-width:none;box-sizing:border-box}
.progress-panel {width:min(100%,380px);padding:24px;box-sizing:border-box;border:1px solid var(--line);border-radius:23px;background:var(--raised)}
.progress-host {display:flex;justify-content:center;align-items:center;gap:7px;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.progress-icon {display:grid;place-items:center;width:54px;height:54px;margin:20px auto 0;border-radius:17px;background:var(--control);color:var(--green)}
.progress-icon-error {color:var(--danger,#b44b3b)}
.progress-panel h1 {margin-top:14px}
.progress-panel .progress-message {margin:8px 0 18px}
.progress-steps {display:grid;gap:9px;padding:12px;margin:0;list-style:none;border-radius:14px;background:var(--control);text-align:left}
.progress-steps li {display:flex;align-items:center;gap:10px;min-height:28px;font-size:13px;color:var(--muted)}
.progress-steps .step-current {color:var(--ink);font-weight:650}
.step-current .step-icon,.step-done .step-icon {color:var(--green)}
.step-icon {display:grid;place-items:center;flex:0 0 26px;height:26px}
.step-dot {display:block;width:5px;height:5px;border-radius:50%;background:currentColor}
.progress-panel .progress-detail {font-size:12px;margin:14px 0 4px}
.mode-action,.mode-alt {border:0;border-radius:13px;width:100%;min-height:46px;font-size:14px;font-weight:600;margin-top:10px}
.mode-action {background:#126956;color:white}
.mode-alt {color:var(--green);background:var(--control)}
.mode-panel button:disabled,.progress-panel button:disabled {opacity:.48}
.owner-toast {position:fixed;bottom:12px;left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100% - 24px);box-sizing:border-box;background:var(--raised);padding:8px 14px;border:1px solid var(--line);border-radius:14px;font-size:13px;z-index:20}
.owner-toast button {flex-shrink:0;border:0;color:var(--green);background:transparent}
.web-update {bottom:auto;top:calc(8px + env(safe-area-inset-top));pointer-events:none;color:var(--muted)}
</style>
