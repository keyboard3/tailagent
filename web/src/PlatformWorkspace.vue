<script setup lang="ts">
import JumpToLatest from './JumpToLatest.vue'
import RemoteWorkspace from './RemoteWorkspace.vue'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Menu, SquarePen, RefreshCw, ChevronLeft, X, LoaderCircle, Unplug, Folder, CircleUserRound } from 'lucide-vue-next'
import WorkspaceHeading from './WorkspaceHeading.vue'
import PlatformThreadList from './PlatformThreadList.vue'
import CurrentThread from './CurrentThread.vue'
import PinButton from './PinButton.vue'
import { usePlatformPins } from './platformPins'
import AgySendModel from './AgySendModel.vue'
import PlatformComposerTools, { type PlatformModelOption } from './PlatformComposerTools.vue'
import { usePlatformSettings, usePreviewSettings, type Setting, type PlatformSettings } from './platformSettings'
import ConnectionView from './ConnectionView.vue'
import PlatformMenu from './PlatformMenu.vue'
import DeviceList from './DeviceList.vue'
import CombinedThreads from './CombinedThreads.vue'
import { deviceKey } from './devices'
const devices=inject(deviceKey)
const combined=computed(()=>devices?.autoShared.value&&(devices.all.value||devices.filter.value==='all'))
const emit=defineEmits<{'agent-started':[]}>()
import OwnerAttachments from './OwnerAttachments.vue'
import PlatformSentDiff from './PlatformSentDiff.vue'
import PictureGallery from './PictureGallery.vue'
import PictureTile from './PictureTile.vue'
import './pictureGrid.css'
import { useSentDiffs } from './useSentDiffs'
import { useOwnerAttachments } from './useOwnerAttachments'
import { composerKeys } from './composer'
import QuickSwitch from './QuickSwitch.vue'
import { activate, takeVisitTarget, visit } from './recent'
import { beforeWebUpdate, type WorkspaceResume } from './updates'
import { type External, names, localGet, localSet } from './platform'
import MessageBody from './MessageBody.vue'
import FilePreview from './FilePreview.vue'
import { useFilePreview } from './useFilePreview'
import FloatingLinkPreview from './FloatingLinkPreview.vue'
import { parseMessage } from './markdown'
import { platformSuggestion } from './platformSuggestion'
import AnswerActions from './AnswerActions.vue'
import PlatformSteps from './PlatformSteps.vue'
import ToolPermission from './ToolPermission.vue'
import ArtifactCard, {type Artifact} from './ArtifactCard.vue'
import HermesReport, { hermesNotice } from './HermesReport.vue'
import { useImmersiveConversation } from './immersive'
import PlatformPanels, { type Capabilities, type SessionInfo, type ProjectRequest } from './PlatformPanels.vue'

type Row = {channel?:string; id:string; title:string; project:string; projectKey?:string; updatedAt?:number; running:boolean; pinned?:boolean; unreadReply?:string}
type Message = {role:'user'|'answer'|'tool';text:string;artifacts?:Artifact[]}
type Page = {id:string; messages:Message[]; partial:boolean; historyCursor?:string}
type Detail = PlatformSettings & Row & Page & {revision:number; info?:SessionInfo
  permission?: {id:string;title:string;allowLabel:string}
  tools:number; phase:string; notice:string; stop?:string; runId?:string; desktop?:boolean; attachments?:boolean
  live?:boolean; activity?: {name:string;state:string}[] }
const props = defineProps<{startNew?:boolean;name:External;scope:string;remote?:boolean;generation?:string;resume?:WorkspaceResume;api:(path:string,body?:Record<string,unknown>)=>Promise<any>}>()
const base = '/platforms/' + props.name
const resumed=props.resume?.scope===props.scope&&props.resume.view===props.name?props.resume:undefined
let startNew=props.startNew===true
let requested = activate(props.name, props.scope)||resumed?.id||''
const openingInitial = ref(!!requested)
const prefix = 'tailagent:external:' + props.scope + ':' + props.name + ':'
const drawer = ref(true)
const list = ref<Row[]>([])
const more = ref(false)
const desktop = ref(false)
const fallback = ref(false)
const capabilities = ref<Capabilities>()
const agyDesktop = props.name==='antigravitydesktop'
const canCreate = computed(()=>!agyDesktop&&capabilities.value?.create!==false)
const writable = computed(()=>agyDesktop ? !props.remote&&capabilities.value?.send===true : capabilities.value?.send!==false)
const canChooseProject = computed(()=>capabilities.value?.projects===true)
function requestQuota(){
  return props.api(base,{action:'quota',epoch:epoch.value})
}
const panel = ref<'projects'|'account'>()
const current = ref<Detail>()
const epoch = ref('')
const { filePreview, previewKey, openFile, requestPreview } = useFilePreview(() => {
  if (current.value?.channel || !['hermes','deepseek','antigravity'].includes(props.name) || props.remote || !props.generation || !epoch.value) return
  return { threadId: current.value?.id, platform: props.name, generation: props.generation, epoch: epoch.value, base: '/api/owner' }
})
const source = computed(()=>{
  const name=names[props.name]
  if(agyDesktop&&current.value)return name+(current.value.live===true?' · 实时':' · 索引')
  return name+' · '+(capabilities.value?.transport==='gateway' ||
    (!capabilities.value?.transport&&desktop.value) ? '桌面网关' : 'ACP')
})
const model = computed(()=>[current.value?.info?.model,current.value?.info?.provider]
  .filter(value=>typeof value==='string'&&value.trim()).join(' · '))
const runningCount = computed(()=>list.value.filter(r=>r.running).length)
const collapsed = ref(new Set<string>())
const expanded = ref(new Set<string>())
function toggle(keys:Set<string>,key:string){
  if(keys.has(key))keys.delete(key)
  else keys.add(key)
}
function byActivity<T>(items:T[],time:(item:T)=>number|undefined){
  // Keep undated entries in the positions returned by the platform.
  const dated = items.filter(item=>time(item)).sort((a,b)=>(time(b)??0)-(time(a)??0))
  let index=0
  return items.map(item=>time(item) ? dated[index++] : item)
}
function priority(row:Row){
  return row.running ? 3 : row.unreadReply ? 2 : row.pinned ? 1 : 0
}
const { withPin, setPin, pinError } = usePlatformPins()
const orderedRows = computed(()=>list.value.map(row=>withPin(props.scope,props.name,row))
  .sort((a,b)=>priority(b)-priority(a)))
const currentPin = computed(()=>{
  const view = current.value
  if(!view)return
  const {id,title,project,updatedAt,pinned} = orderedRows.value.find(row=>row.id===view.id)
    ?? withPin(props.scope,props.name,view)
  return {id,title,project,updatedAt:updatedAt??0,pinned,canPin:true}
})
const groups = computed(()=>{
  const rows = orderedRows.value
  const top = {key:'',label:'',suffix:'',rows,hidden:0}
  if(props.name!=='deepseek'&&!rows.some(row=>row.projectKey))return [top]
  top.rows=rows.filter(row=>priority(row)>0)
  const projects = new Map<string,Row[]>()
  for(const row of rows){
    if(priority(row)>0&&!row.pinned)continue
    const key = row.projectKey || 'project:'+row.project
    if(!projects.has(key))projects.set(key,[])
    projects.get(key)!.push(row)
  }
  const ordered = byActivity([...projects],([,rows])=>Math.max(...rows.map(row=>row.updatedAt??0)))
  const labels = ordered.map(([,rows])=>rows[0].project || '未分组')
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for(const label of labels){
    if(seen.has(label))duplicates.add(label)
    seen.add(label)
  }
  const rest = ordered.map(([key,items],i)=>{
    const rows = byActivity(items,row=>row.updatedAt)
    const name = labels[i]
    const suffix = duplicates.has(name) ? key.slice(0,6) : ''
    const limit = collapsed.value.has(key) ? 0 : expanded.value.has(key) ? rows.length : 6
    const visible = rows.filter((row,index)=>index<limit || row.id===current.value?.id)
    return {key,label:name,suffix,rows:visible,hidden:rows.length-visible.length}
  })
  return top.rows.length ? [top,...rest] : rest
})

function newHistory(cursor?:string){
  return {cursor, messages:[] as Message[], visited:new Set<string>(), loading:false, error:'', partial:false, reset:false}
}
const history = ref(newHistory())
function artifactText(message:Message){
  if(!message.artifacts?.length)return message.text
  return message.text.replace(/\[下载[^\]\n]*\](?=\(<?\/root\/workspace\/)/g,'[查看文件路径]')
}
const transcript = computed(()=>{
  const items: (Message & {index:number;notice:string;tools:string[]})[] = []
  const older = history.value.messages
  const messages = [...older, ...(current.value?.messages ?? [])]
  for(const [i,m] of messages.entries()){
    const last = items.at(-1)
    if(m.role==='tool' && last?.role==='tool'){
      last.index=i-older.length
      last.tools.push(m.text)
      continue
    }
    const notice = props.name==='hermes' && m.role!=='tool' ? hermesNotice(m.text) : ''
    // Keep the newest page's indices stable when older messages are prepended.
    items.push({...m,index:i-older.length,notice,tools:m.role==='tool'?[m.text]:[]})
  }
  return items
})
const connecting = ref(false)
const acting = ref(false)
const sending = ref(false)
const switchingModel = ref(false)
const modelFeedback = ref('')
const quickReply = ref<string>()
const sendingText = computed(()=>quickReply.value ?? draft.value)
const sendKeys = composerKeys()
let reading: Promise<unknown> | undefined
async function read(path:string,body?:Record<string,unknown>){
  const request=props.api(path,body)
  reading=request
  try{return await request}
  finally{if(reading===request)reading=undefined}
}
const stopped = ref(false)
const syncing = ref('')
const pendingStop = ref('')
const desktopModels = computed(()=>agyDesktop&&writable.value&&capabilities.value?.models===true)
const desktopModelOptions = ref<PlatformModelOption[]>([])
const loadingDesktopModels = ref(false)
const manualSendModel = ref<string>()
const actualModelId = computed(()=>current.value?.info?.modelId)
const automaticSendModel = computed(()=>desktopModelOptions.value.find(option=>option.value===actualModelId.value)?.value ?? '')
const sendModel = computed(()=>manualSendModel.value ?? automaticSendModel.value)
const desktopModelPending = computed(()=>agyDesktop&&manualSendModel.value===undefined&&
  (current.value?.info?.modelPending===true||(loadingDesktopModels.value&&!!actualModelId.value)))
const modelMismatch = computed(()=>{
  const info=current.value?.info
  if(!agyDesktop||!info?.requestedModelId||!info.modelId||info.requestedModelId===info.modelId)return
  const requested=desktopModelOptions.value.find(option=>option.value===info.requestedModelId)?.label
  if(requested&&requested!==info.model)return {requested,actual:info.model||info.modelId}
  return {requested:info.requestedModelId,actual:requested ? info.modelId : info.model||info.modelId}
})
let desktopModelRequest=0
watch([epoch,desktopModels,()=>current.value?.id],()=>{
  manualSendModel.value=undefined
  desktopModelRequest++
  desktopModelOptions.value=[]
  loadingDesktopModels.value=false
  if(epoch.value&&desktopModels.value&&current.value)void loadDesktopModels()
})
async function loadDesktopModels(){
  if(loadingDesktopModels.value)return
  const request=++desktopModelRequest
  loadingDesktopModels.value=true
  try{
    const {models:options}=await props.api(base,{action:'models',epoch:epoch.value})
    if(gone||request!==desktopModelRequest)return
    if(Array.isArray(options)&&options.every(item=>typeof item?.value==='string'&&item.value.trim()&&
      typeof item.label==='string'&&item.label.trim()))desktopModelOptions.value=options
  }catch{
    // Leave the picker empty so the composer offers a retry.
  }finally{
    if(!gone&&request===desktopModelRequest)loadingDesktopModels.value=false
  }
}
const settings=usePlatformSettings<Detail>(current,epoch,(id,body)=>props.api(base+'/'+id,body),accept,()=>gone)
const {pending:pendingSettings,caption:settingsCaption}=settings
const sentDiffs = useSentDiffs(epoch)
const drafts = useOwnerAttachments()
const attached = computed(()=>drafts(epoch.value+':'+current.value?.id))
const files = computed(()=>attached.value.state.items.map(item=>item.file))
const canAttach = computed(()=>!agyDesktop&&!!current.value?.attachments&&!props.remote)
const missingFiles = ref(false)
const fileMarker = computed(()=>current.value ? prefix+'files:'+current.value.id : '')
function clearMissingFiles(){
  if(fileMarker.value)localSet(fileMarker.value,'')
  missingFiles.value=false
}
watch([fileMarker,epoch,()=>files.value.length],([key,connection,count],[previousKey,previousConnection,previousCount])=>{
  if(!key)return
  if(count)localSet(key,'1')
  else if(previousCount&&previousKey===key&&previousConnection===connection)localSet(key,'')
  missingFiles.value=!count&&localGet(key)==='1'
},{flush:'sync'})
const canSend = computed(()=>(!agyDesktop||current.value?.live!==false)&&!desktopModelPending.value&&
  !missingFiles.value&&!attached.value.state.preparing && (!files.value.length||canAttach.value)
  && (!!draft.value.trim()||files.value.length>0))
const error = ref('')
const pendingChecks = ref(new Map<string,string>())
const pendingCheck = computed(()=>pendingChecks.value.get(current.value?.id??''))
function requireCheck(id:string,message:string){
  pendingChecks.value.set(id,message)
  error.value=''
}
const draft = ref('')
const latest = ref(true)
const narrow = matchMedia('(max-width: 700px)')
const small = ref(narrow.matches)
const timeline = ref<HTMLElement>()
const header = ref<HTMLElement>()
const footer = ref<HTMLElement>()
const textarea = ref<HTMLTextAreaElement>()
if(!CSS.supports('field-sizing: content')){
  watch([textarea,draft,small],()=>{
    const input=textarea.value
    if(!input)return
    input.style.height='auto'
    input.style.height=input.scrollHeight+'px'
  },{flush:'post'})
}
const chrome = useImmersiveConversation({active:computed(()=>small.value && !drawer.value && !!current.value && !current.value.permission),
  blocked:computed(()=>drawer.value),timeline,header,footer})
const { immersive } = chrome
const reconnecting = ref(false)
const unavailable = computed(()=>acting.value || connecting.value || reconnecting.value || history.value.loading || !epoch.value)
const suggestion = computed(()=>{
  if(!writable.value||unavailable.value||error.value||syncing.value||pendingCheck.value||pendingStop.value)return
  return platformSuggestion(current.value,transcript.value.at(-1),parseMessage)
})
let gone = false, serial = 0, timer = 0, frame = 0
let nextList = 0, nextRead = 0, failures = 0, forceRefresh = false
const polling=ref(false)
const {loading:loadingSettings,failed:settingsFailed,retry:retrySettings}=usePreviewSettings<Detail>(current,epoch,
  ()=>!gone&&!polling.value&&!unavailable.value&&!error.value&&!syncing.value&&!pendingCheck.value&&
    !agyDesktop&&!current.value?.channel&&!(small.value&&drawer.value),
  async view=>{
    const connection=epoch.value
    const result=await props.api(base+'/'+view.id,{epoch:connection,action:'open',revision:view.revision,loadSettings:true})
    if(gone||connection!==epoch.value||current.value!==view)return
    if(result?.id!==view.id||!Array.isArray(result.messages)||!Number.isSafeInteger(result.revision)||
       result.canLoadSettings||result.state==='unknown'||result.state==='rejected')throw Error('模型加载失败')
    await updateView(result)
    return current.value
  },task=>{
    reading=task
    void task.finally(()=>{
      if(reading===task)reading=undefined
      schedule()
    })
  })
const height = ref<number>()
function fitViewport(){height.value=window.visualViewport?.height}
function resize(){small.value=narrow.matches}
function showError(e:unknown){error.value=e instanceof Error?e.message:'暂时无法连接，请重试。'}
function updateDraft(value:string){
  draft.value=value
  if(current.value)localSet(prefix+'draft:'+current.value.id,value)
}
function readingPosition(){
  const el=timeline.value
  if(!el?.clientHeight||!current.value||drawer.value&&small.value)return
  const top=el.getBoundingClientRect().top+(small.value&&!immersive.value?(header.value?.offsetHeight||0):0)
  const nodes=Array.from(el.querySelectorAll<HTMLElement>('[data-index]'))
  const first=nodes.find(n=>n.getBoundingClientRect().bottom>top)
  if(first)return [Number(first.dataset.index),first.getBoundingClientRect().top-top] as const
}
function remember(){
  // Keep the bookmark captured just before leaving for the remote desktop.
  if(window.history.state?.returnToWorkspace)return
  const position=readingPosition()
  if(position && current.value)localSet(prefix+'pos:'+current.value.id,latest.value?'':JSON.stringify(position))
}
beforeWebUpdate(()=>{
  const id=current.value?.id
  if(drafts.hasFiles())return '新版已就绪，发送或移除附件后自动更新'
  if(panel.value||acting.value||connecting.value||history.value.loading||stopped.value||reconnecting.value||
    pendingChecks.value.size||pendingStop.value||current.value?.stop==='unknown')
    return '新版已就绪，待当前操作确认后自动更新'
  if(id&&localGet(prefix+'draft:'+id)!==draft.value)return '草稿未保存，暂缓更新'
  const position=readingPosition()
  if(id&&position){
    if(!latest.value&&position[0]<0)return '正在阅读早期消息，返回近期消息后自动更新'
    const mark=latest.value?'':JSON.stringify(position)
    localSet(prefix+'pos:'+id,mark)
    if(localGet(prefix+'pos:'+id)!==mark)return '无法保存阅读位置，暂缓更新'
  }
  return {view:props.name,scope:props.scope,id,drawer:drawer.value}
})
function scrollToPosition(index:number,dy:number){
  const el=timeline.value
  const node=el?.querySelector<HTMLElement>('[data-index="'+index+'"]')
  if(!el||!node||!Number.isFinite(dy))return false
  const inset=small.value&&!immersive.value?(header.value?.offsetHeight||0):0
  el.scrollTop+=node.getBoundingClientRect().top-el.getBoundingClientRect().top-inset-dy
  onScroll()
  return true
}
function onScroll(){
  const el=timeline.value
  if(el)latest.value=el.scrollHeight-el.scrollTop-el.clientHeight<6
  queueRead()
}
function follow(){
  const el=timeline.value
  if(el)el.scrollTop=el.scrollHeight
  latest.value=true
  queueRead()
}
async function restore(){
  const id=current.value?.id
  await nextTick()
  if(gone||!timeline.value||current.value?.id!==id)return
  try{
    const [index,dy]=JSON.parse(localGet(prefix+'pos:'+id))
    if(scrollToPosition(Number(index),dy))return
  }catch{ /* New thread or stale bookmark. */ }
  follow()
}
function accept(view:Detail){
  sentDiffs.reconcile(view)
  const updatingDeepSeek=props.name==='deepseek'&&current.value?.id===view.id
  if(current.value?.id!==view.id || current.value.historyCursor!==view.historyCursor){
    const reset = current.value?.id===view.id && (history.value.visited.size>0 || history.value.loading || history.value.reset)
    history.value=newHistory(view.historyCursor)
    history.value.reset=reset
  }
  if(view.stop==='unknown')requireCheck(view.id,'发送结果待核对，草稿已保留。')
  if(!view.running||view.id!==current.value?.id||(view.runId&&view.runId!==pendingStop.value))pendingStop.value=''
  current.value=view
  const {id,title,project,projectKey,updatedAt,running,pinned,unreadReply}=view
  const i=list.value.findIndex(row=>row.id===id)
  const row = {id,title,project,running,pinned,
    unreadReply:unreadReply ?? list.value[i]?.unreadReply,
    projectKey:projectKey ?? list.value[i]?.projectKey,updatedAt:updatedAt ?? list.value[i]?.updatedAt}
  // A detail update must not reinsert a row archived during a paged session.
  if(i>=0)list.value[i]=row
  else if(!updatingDeepSeek)list.value.unshift(row)
}
async function loadOlder(){
  const page = history.value
  const {cursor} = page
  const id = current.value?.id
  if(!id||!cursor||page.loading||unavailable.value)return
  page.loading=true
  serial++
  page.error=''
  try{
    while(reading)await reading.catch(()=>{})
    if(gone||history.value!==page)return
    const result:Page=await read(base+'/'+id,{action:'older',epoch:epoch.value,cursor})
    if(gone||history.value!==page)return
    if(result.id!==id||!Array.isArray(result.messages)||result.historyCursor===cursor||
       (result.historyCursor && page.visited.has(result.historyCursor))){
      throw new Error('历史记录已变化，请重试。')
    }
    const position=readingPosition()
    page.reset=false
    page.visited.add(cursor)
    page.messages=[...result.messages,...page.messages]
    page.cursor=result.historyCursor
    page.partial ||= result.partial
    await nextTick()
    if(position && !gone && history.value===page)scrollToPosition(...position)
  }catch(e){
    if(!gone && history.value===page)page.error=e instanceof Error ? e.message : '加载失败，请重试。'
  }finally{
    page.loading=false
    schedule()
  }
}
function schedule(){
  clearTimeout(timer)
  if(gone||document.hidden||acting.value||connecting.value||reading||history.value.loading||stopped.value)return
  const live=agyDesktop ? !props.remote&&current.value?.live===true&&current.value.stop!=='unknown' :
    props.name==='antigravity'&&capabilities.value?.liveUpdates===true
  const runningDelay=live ? 16 : 240
  const delay=failures ? Math.min(10000,500*2**failures) : current.value?.running ? runningDelay : 2700
  timer=window.setTimeout(()=>refresh(),forceRefresh?0:delay)
}
function replyInView(){
  const view=current.value
  const el=timeline.value
  if(!view?.unreadReply||view.running||!el?.clientHeight||document.hidden||gone||unavailable.value||
     (small.value&&drawer.value)||document.querySelector('dialog[open]'))return
  const index=view.messages.map(message=>message.role).lastIndexOf('answer')
  if(index<0||!view.messages[index].text.trim())return
  const node=el.querySelector<HTMLElement>('[data-index="'+index+'"]')
  if(!node)return
  const bounds=el.getBoundingClientRect()
  const rect=node.getBoundingClientRect()
  const viewport=window.visualViewport
  const overlay=small.value&&!immersive.value
  const top=Math.max(bounds.top,viewport?.offsetTop??0,overlay?header.value?.getBoundingClientRect().bottom??0:0)
  const bottom=Math.min(bounds.bottom,(viewport?.offsetTop??0)+(viewport?.height??innerHeight),
    overlay?footer.value?.getBoundingClientRect().top??innerHeight:innerHeight)
  const visibleTop=Math.max(rect.top,top)
  const visibleBottom=Math.min(rect.bottom,bottom)
  if(visibleBottom<=visibleTop||!rect.width)return
  const hit=document.elementFromPoint(rect.left+rect.width/2,(visibleTop+visibleBottom)/2)
  if(hit&&node.contains(hit))return view
}
function queueRead(){
  if(frame||gone||!current.value?.unreadReply||document.hidden)return
  frame=requestAnimationFrame(()=>{
    frame=0
    const view=replyInView()
    if(!view||reading||history.value.loading||Date.now()<nextRead)return
    const {id,unreadReply:reply}=view
    const connection=epoch.value
    polling.value=true
    reading=props.api(base+'/'+id,{action:'read',epoch:connection,reply}).then(async result=>{
      if(gone||connection!==epoch.value||result?.ok!==true)return
      const row=list.value.find(row=>row.id===id)
      if(row&&row.unreadReply===reply)row.unreadReply=undefined
      if(current.value?.id!==id||current.value.unreadReply!==reply)return
      current.value.unreadReply=undefined
      // Acknowledging an ACP reply advances the revision used by the next send.
      if(!view.desktop){
        const fresh=await props.api(base+'/'+id+'/'+view.revision)
        if(!gone&&connection===epoch.value&&!fresh.unchanged)await updateView(fresh)
      }
    }).catch(()=>{
      nextRead=Date.now()+2700
      nextList=0
      forceRefresh=true
    }).finally(()=>{
      reading=undefined
      polling.value=false
      schedule()
    })
  })
}
watch([current,drawer,small,immersive],queueRead,{flush:'post'})
async function updateView(view:Detail){
  const end=latest.value
  const position=end?undefined:readingPosition()
  accept(view)
  await nextTick()
  if(gone||small.value&&drawer.value)return
  if(end)follow()
  else if(position)scrollToPosition(...position)
}
async function checkDetail(view:Detail,n=serial){
  const fresh=await props.api(base+'/'+view.id+'/'+view.revision)
  if(gone||n!==serial||current.value?.id!==view.id)return
  if(!fresh.unchanged)await updateView(fresh)
  const row=list.value.find(item=>item.id===view.id)
  if(row&&row.running!==current.value?.running)throw new Error('会话状态已变化，请重新核对。')
}
async function poll(n:number,force:boolean){
  let issue=''
  let reconnect=false
  const failed=(e:unknown)=>{
    issue=e instanceof Error?e.message:'暂时无法连接，请重试。'
    reconnect ||= /请重新连接当前平台|平台连接已断开|连接已更新|请重新打开会话/.test(issue)
  }
  if(force||Date.now()>=nextList){
    try{
      const result=await props.api(base+'/activity')
      if(gone||n!==serial)return false
      if(!result.unchanged){
        if(result.epoch!==epoch.value)return true
        applyList(result)
      }
      nextList=Date.now()+5000
    }catch(e){failed(e)}
  }
  if(gone||n!==serial||document.hidden)return false
  const view=current.value
  if(view&&!reconnect){
    try{
      await checkDetail(view,n)
    }catch(e){failed(e)}
  }
  if(gone||n!==serial)return false
  syncing.value=issue
  failures=issue?failures+1:0
  return reconnect
}
async function refresh(force=false){
  if(gone||document.hidden||stopped.value)return
  forceRefresh ||= force
  if(acting.value||connecting.value||reading||history.value.loading)return
  if(!epoch.value||reconnecting.value){
    forceRefresh=false
    await connect(false,true)
    return
  }
  const n=serial
  const request=poll(n,forceRefresh)
  forceRefresh=false
  reading=request
  polling.value=true
  const reconnect=await request
  reading=undefined
  polling.value=false
  if(gone||serial!==n)return
  if(reconnect){
    reconnecting.value=true
    if(acting.value)return
    await connect(false,true)
    return
  }
  queueRead()
  schedule()
}
async function projectRequest(body:ProjectRequest){
  if(unavailable.value||!canChooseProject.value)throw Error('请重新连接平台后选择项目。')
  const connection=epoch.value
  acting.value=true
  try{
    await reading?.catch(()=>{})
    if(gone||connection!==epoch.value||reconnecting.value||!canChooseProject.value)
      throw Error('连接已变化，请重新选择项目。')
    return await props.api(base,{...body,epoch:connection})
  }finally{
    acting.value=false
    schedule()
  }
}
function closePanel(){
  panel.value=undefined
  queueRead()
}
function enterOpened(id?: string, projectKey?: string) {
  return enter(id, false, false, projectKey, true)
}
async function enter(id?:string,keepDrawer=false,rechecking=false,projectKey?:string,opened=false){
  if(unavailable.value||(!id&&!canCreate.value)||(projectKey&&!canChooseProject.value))return
  remember()
  const n=++serial
  acting.value=true
  error.value=''
  modelFeedback.value=''
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    const view=await props.api(id?base+'/'+id:base,{action:id?'open':'new',epoch:epoch.value,
      ...(projectKey?{projectKey}:{})})
    if(gone||n!==serial)return
    if(!view?.id||(id&&view.id!==id)||!Array.isArray(view.messages))throw new Error('未收到完整的会话状态。')
    if(rechecking&&id===view.id&&view.stop!=='unknown'){
      pendingChecks.value.delete(view.id)
      pendingStop.value=''
    }
    accept(view)
    if (opened) visit(props.name, view.id, view.title)
    syncing.value=''
    failures=0
    localSet(prefix+'last',view.id)
    draft.value=localGet(prefix+'draft:'+view.id)
    drawer.value=keepDrawer
    chrome.reset()
    if(!keepDrawer)await restore()
  }catch(e){
    if(!gone){
      showError(e)
      if(!id)error.value+=' 新建结果待核对，请检查会话列表。'
      forceRefresh=true
    }
  }finally{
    acting.value=false
    queueRead()
    schedule()
  }
}
function clearCurrent(){
  current.value=undefined
  history.value=newHistory()
  pendingStop.value=''
  drawer.value=true
}
function applyList(result:{rows:Row[];more:boolean;desktop?:boolean;fallback?:boolean;capabilities?:Capabilities}){
  capabilities.value=result.capabilities
  if(!canChooseProject.value&&panel.value==='projects')closePanel()
  list.value=result.rows
  more.value=result.more
  desktop.value=!!result.desktop
  fallback.value=!!result.fallback
  if((props.name==='deepseek'||agyDesktop)&&current.value&&!more.value&&!list.value.some(row=>row.id===current.value?.id)){
    clearCurrent()
  }
}
async function connect(next=false,quiet=false,initial=false){
  if(acting.value||connecting.value||history.value.loading)return
  remember()
  connecting.value=true
  stopped.value=false
  const n=++serial
  let restoreId=''
  const recheck=reconnecting.value
  const keepDrawer=!!epoch.value&&small.value&&drawer.value
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    const result=await read(base,{action:next?'more':'connect',epoch:epoch.value,
      ...(initial?{reuse:true}:{}),...(quiet?{recover:true}:{}),...(!next&&requested?{target:requested}:{})})
    if(gone||n!==serial)return
    if(result.paused){
      closePanel()
      clearCurrent()
      stopped.value=true
      reconnecting.value=false
      list.value=[];epoch.value='';error.value='';syncing.value=''
      return
    }
    const changed=result.epoch!==epoch.value
    if(changed){
      closePanel()
      clearCurrent()
      collapsed.value.clear()
      expanded.value.clear()
    }
    epoch.value=result.epoch
    applyList(result)
    syncing.value=''
    failures=0
    reconnecting.value=false
    nextList=Date.now()+5000
    if(!quiet&&!current.value&&!requested)error.value=''
    if(changed||(!next&&!current.value)){
      const last=requested || localGet(prefix+'last')
      if(list.value.some(row=>row.id===last))restoreId=last
      else if(requested)error.value='该会话不在当前列表，请刷新或加载更多。'
      requested=''
    }else if(recheck&&current.value)restoreId=current.value.id
    else if(current.value)await checkDetail(current.value)
  }catch(e){
    if(!gone&&n===serial){
      syncing.value=e instanceof Error?e.message:'暂时无法连接，请重试。'
      failures++
    }
  }finally{
    connecting.value=false
    if(n===serial)schedule()
  }
  if(startNew&&!gone&&epoch.value&&!unavailable.value){
    startNew=false
    await enterOpened()
  }else if(restoreId&&!gone){
    await enter(restoreId,keepDrawer,false,undefined,takeVisitTarget(props.name,props.scope,restoreId))
  }
}
function agree(message:Message,text:string){
  const choice=suggestion.value
  if(choice?.message!==message||!choice.actions.some(a=>a.text===text))return
  void act('send',text)
}
async function decidePermission(allow:boolean){
  const view=current.value
  const connection=epoch.value
  if(!view?.permission||!view.runId||unavailable.value||props.remote||syncing.value||pendingStop.value)return
  const requestId=view.permission.id
  acting.value=true
  try{
    await reading?.catch(()=>{})
    if(gone||connection!==epoch.value||current.value?.id!==view.id||
       current.value?.permission?.id!==requestId||current.value.runId!==view.runId)return
    const result=await props.api(base+'/'+view.id,{action:'permission',epoch:connection,runId:view.runId,requestId,allow})
    if(gone||connection!==epoch.value||current.value?.id!==view.id)return
    if(result?.id!==view.id||!Array.isArray(result.messages))throw new Error('审批结果待核对，请刷新会话。')
    error.value=''
    accept(result)
  }catch(e){
    if(!gone)showError(e)
  }finally{
    acting.value=false
    forceRefresh=true
    schedule()
  }
}
async function act(action:'send'|'cancel'|Setting,value?:string){
  let view=current.value
  if(!view||!writable.value||view.channel||unavailable.value||error.value||syncing.value||pendingCheck.value)return
  const reply=action==='send'?value:undefined
  const fromDraft=action==='send'&&reply===undefined
  const modelId=action==='send'&&desktopModels.value?sendModel.value:''
  if(action==='send'&&(view.running||view.stop==='unknown'||desktopModelPending.value||
    (agyDesktop&&view.live===false)||(fromDraft&&!canSend.value)))return
  if(action==='cancel'&&(!view.running||!view.runId||pendingStop.value))return
  const setting=action==='model'||action==='effort'
  if(setting&&(!value||!settings.choose(view,action,value)))return
  acting.value=true
  quickReply.value=reply
  sending.value=action==='send'
  switchingModel.value=setting
  modelFeedback.value=''
  const connection=epoch.value
  try{
    const restoring=loadingSettings.value
    const restored=await reading?.catch(()=>{})
    if(gone)return
    let target=current.value
    if(agyDesktop&&action==='send'&&(!writable.value||desktopModelPending.value||modelId!==sendModel.value)){
      requireCheck(view.id,'桌面连接或模型已变化，消息未发送。请重新核对。')
      return
    }
    if(agyDesktop&&fromDraft&&target?.id===view.id&&target.revision!==view.revision&&!pendingCheck.value){
      requireCheck(view.id,'桌面会话已更新，消息未发送。请核对最新内容，草稿已保留。')
      return
    }
    if(restoring&&target&&restored===target&&target.id===view.id&&target.revision===view.revision&&
       !target.running&&target.stop!=='unknown')view=target
    if((restoring&&target!==view)||reconnecting.value||syncing.value||forceRefresh||pendingCheck.value||connection!==epoch.value||
       target?.id!==view.id||target.running!==view.running||target.runId!==view.runId||
       (reply!==undefined&&target!==view)||(fromDraft&&!canSend.value)||(action!=='cancel'&&target.stop==='unknown')||
       ((setting||action==='send')&&(target.modelValue!==view.modelValue||target.effortValue!==view.effortValue))){
      forceRefresh=true
      if(!pendingCheck.value)syncing.value='已暂停本次操作，正在核对会话。'
      return
    }
    if(setting||(action==='send'&&pendingSettings.value)){
      switchingModel.value=true
      const selected=setting?{[action]:value}:pendingSettings.value!
      const updated=await settings.apply(target,selected)
      if(!updated){
        modelFeedback.value='已取消切换，草稿已保留。'
        return
      }
      if(setting)return
      target=updated
      switchingModel.value=false
      if(gone||pendingCheck.value||syncing.value||forceRefresh||(fromDraft&&!canSend.value))return
    }
    if(sending.value)void nextTick(follow)
    else if(action==='cancel')pendingStop.value=view.runId!
    const submitted=fromDraft&&canAttach.value?files.value:[]
    const text=sendingText.value
    const result=await props.api(base+'/'+view.id,{epoch:connection,action,revision:target.revision,
      runId:view.runId,text:action==='send'?text:undefined,
      ...(modelId?{modelId}:{}),
      ...(submitted.length?{files:submitted}:{})})
    if(gone)return
    if(result?.state==='rejected'){
      if(action==='cancel')pendingStop.value=''
      error.value=result.message||'未发送，草稿已保留。'
      return
    }
    if(result?.id!==view.id||!Array.isArray(result.messages)||result.state==='unknown')throw new Error('未收到完整的会话状态。')
    accept(result)
    if(action==='send'&&result.stop!=='unknown'){
      manualSendModel.value=undefined
      if(fromDraft){
        if(submitted.length)sentDiffs.remember(connection,target,result,text,submitted)
        updateDraft('')
        attached.value.clear()
      }
      await nextTick(follow)
    }
  }catch(e){
    if(!gone){
      showError(e)
      if(action==='cancel')requireCheck(view.id,error.value+' 停止结果待核对。')
      else if(switchingModel.value)requireCheck(view.id,error.value+' 草稿已保留。')
      else if(!error.value.includes('未发送'))requireCheck(view.id,error.value+' 发送结果待核对，草稿已保留。')
      forceRefresh=true
    }
  }finally{
    sending.value=false
    switchingModel.value=false
    quickReply.value=undefined
    acting.value=false
    queueRead()
    schedule()
  }
}
async function disconnect(){
  if(unavailable.value)return
  remember();++serial;acting.value=true
  try{
    await reading?.catch(()=>{})
    if(gone)return
    await props.api(base,{action:'disconnect',epoch:epoch.value})
    if(gone)return
    clearCurrent()
    capabilities.value=undefined
    list.value=[];epoch.value='';error.value='';syncing.value='';stopped.value=true
    localSet('tailagent:active:'+props.scope,'codex')
  }catch(e){if(!gone)showError(e)}
  finally{acting.value=false;schedule()}
}
function openList(){remember();chrome.reveal();drawer.value=true;void refresh(true)}
async function back(){drawer.value=false;await restore();void refresh(true)}
function resume(){void refresh(true)}
function visibleAgain(){
  if(document.hidden)remember()
  else resume()
}
onMounted(()=>{
  if(startNew)emit('agent-started')
  fitViewport()
  window.visualViewport?.addEventListener('resize',fitViewport)
  narrow.addEventListener('change',resize)
  window.addEventListener('pagehide',remember)
  document.addEventListener('visibilitychange',visibleAgain)
  void connect(false,false,true).then(()=>{if(!gone&&resumed?.drawer&&small.value)drawer.value=true})
    .finally(()=>{startNew=false;openingInitial.value=false})
  window.addEventListener('online',resume)
})
onBeforeUnmount(()=>{
  remember();gone=true;serial++;clearTimeout(timer);cancelAnimationFrame(frame)
  window.removeEventListener('online',resume)
  window.visualViewport?.removeEventListener('resize',fitViewport)
  narrow.removeEventListener('change',resize)
  window.removeEventListener('pagehide',remember)
  document.removeEventListener('visibilitychange',visibleAgain)
})
</script>

<template>
  <FilePreview v-if="previewKey" :key="previewKey" ref="filePreview" :request="requestPreview" />
  <ConnectionView v-if="!epoch && !current && !stopped && (connecting || error)"
    :title="(connecting ? '正在连接 ' : '无法连接 ') + names[name]" :failed="!connecting"
    :message="connecting ? '' : error" @retry="connect()">
    <template #navigation><PlatformMenu/></template>
    <template #help>请在电脑上检查 {{ names[name] }} 的服务状态和账号配置。</template>
  </ConnectionView>
  <div v-else class="external" :style="height ? {height:height+'px'} : undefined" :class="{ reading: immersive, sending }" @pointerdown.capture="chrome.onPointerDown"
    @focusin="chrome.onFocus" @focusout="chrome.onBlur" @compositionstart="chrome.onCompositionStart"
    @compositionend="chrome.onCompositionEnd">
    <aside v-show="!small || (drawer && !openingInitial)" :inert="openingInitial" class="external-side" aria-label="会话导航">
      <div class="workspace-nav-title">
        <h2>会话</h2>
        <button v-if="!combined" class="phone-icon" aria-label="刷新会话" :disabled="connecting||acting" @click="connect()"><RefreshCw :size="17"/></button>
        <button v-if="small && current" class="phone-icon" type="button" aria-label="返回会话" @click="back"><X :size="19"/></button>
      </div>
      <div v-if="devices?.autoShared.value" class="phone-switches">
        <DeviceList :disabled="acting"/><PlatformMenu compact :disabled="acting"/>
      </div>
      <PlatformMenu v-else :disabled="acting" />
      <CurrentThread v-if="currentPin" :title="currentPin.title || '未命名会话'" :disabled="acting||connecting" @open="back">
        <PinButton :thread="currentPin" :busy="acting||connecting" :waiting="false"
          @toggle="row=>setPin(scope,name,row.id,!row.pinned)" />
      </CurrentThread>
      <CombinedThreads v-if="combined" :scope="scope" :selected="current?.id" :disabled="acting||connecting"
        :pin-error="pinError" @open="r=>enterOpened(r.id)" />
      <template v-else>
      <div v-if="canCreate" class="ext-actions">
        <button class="ext-new phone-new-action" :disabled="unavailable" @click="enterOpened()"><SquarePen :size="17"/>新建会话</button>
        <button v-if="canChooseProject" class="ext-new phone-new-action" :disabled="unavailable" aria-haspopup="dialog"
          @click="panel='projects'"><Folder :size="17"/>选择项目</button>
      </div>
      <div class="ext-section navigation-heading">
        <span>{{ desktop?'桌面会话 · '+list.length:'最近会话' }}</span>
        <span v-if="runningCount" class="live-count">{{ runningCount }} 条执行中</span>
      </div>
      <p v-if="name==='antigravity'" class="ext-help">这里只显示 CLI 会话。在电脑上运行 agy，输入 /resume，在 Other 中确认导入桌面会话后刷新。续聊只更新副本。</p>
      <p v-else-if="agyDesktop" class="ext-help">这里显示桌面原会话。请在电脑上新建会话、审批或停止任务。</p>
      <p v-else-if="!desktop" class="ext-help">{{ name==='deepseek'?'仅列出可恢复的会话。':fallback?'桌面网关暂不可用，目前只显示 ACP 会话。断开再连接可重新检测。':'这里显示当前配置下的 ACP 会话。' }}</p>
      <nav class="phone-thread-list" aria-label="平台会话">
        <p v-if="connecting" role="status"><LoaderCircle class="spinning" :size="16"/> 正在连接 {{ names[name] }}</p>
        <p v-else-if="error" role="alert">{{ error }}</p>
        <p v-else-if="syncing" role="status">{{ syncing }} 正在重新核对…</p>
        <p v-else-if="switchingModel" role="status">正在更新会话设置…</p>
        <p v-else-if="modelFeedback" role="status">{{ modelFeedback }}</p>
        <p v-else-if="stopped">已断开，刷新列表可重新连接。</p>
        <p v-else-if="!list.length">{{ canCreate?'暂无可恢复会话，可新建会话。':'暂无可恢复会话。' }}</p>
        <p v-if="pinError" role="status">{{ pinError }}</p>
        <PlatformThreadList :groups="groups" :collapsed="collapsed" :selected="current?.id" :disabled="unavailable"
          @unpin="setPin(scope,name,$event,false)"
          @toggle="toggle(collapsed,$event)" @expand="expanded.add($event)" @select="enterOpened" />
        <button class="phone-more" v-if="more && epoch" :disabled="unavailable" @click="connect(true)">更多会话</button>
      </nav>
      </template>
      <div v-if="epoch" class="external-bar">
        <button class="ext-disconnect phone-more" :disabled="unavailable || (!desktop&&list.some(row=>row.running))" @click="disconnect"><Unplug :size="15"/>断开平台连接</button>
      </div>
      <button v-if="epoch" class="ext-account phone-new-action" aria-haspopup="dialog" :disabled="unavailable"
        @click="panel='account'"><CircleUserRound :size="18"/>账号与用量</button>
    </aside>
    <PlatformPanels v-if="epoch" :key="epoch" :panel="panel" :platform="names[name]" :source="source"
      :request-quota="!remote&&(agyDesktop||name==='antigravity')&&capabilities?.quota===true ? requestQuota : undefined"
      :account="capabilities?.account" :session="current" :disabled="unavailable" :request="projectRequest"
      @close="closePanel" @start="key=>enterOpened(undefined,key)" />
    <main v-show="openingInitial || !small || !drawer" class="external-main" :aria-label="names[name]">
      <header ref="header" :inert="immersive" class="phone-header">
        <button v-if="small" :disabled="openingInitial" class="phone-icon" aria-label="会话列表" @click="openList"><Menu :size="20"/></button>
        <WorkspaceHeading v-if="!history.reset" :title="current ? current.title || '未命名会话' : names[name]" :context="current?.project">
          <template #source><span>{{ epoch ? source : names[name] }}</span></template>
        </WorkspaceHeading>
        <div v-else class="ext-reset" role="status">
          历史已更新
          <button v-if="history.cursor" class="phone-more" type="button" :disabled="unavailable || history.loading" @click="loadOlder">
            {{ history.loading ? '正在加载…' : '重新加载早期消息' }}
          </button>
        </div>
        <RemoteWorkspace v-if="!remote" @before-desktop="remember" />
        <button class="phone-icon" aria-label="刷新正文" :disabled="unavailable" @click="refresh(true)"><RefreshCw :size="16"/></button>
      </header>
      <div ref="timeline" class="ext-timeline" @scroll.passive="onScroll"
        @touchstart.passive="chrome.onTouchStart" @touchmove.passive="chrome.onTouchMove"
        @touchend.passive="chrome.onTouchEnd" @touchcancel.passive="chrome.onTouchCancel"
        @wheel.passive="chrome.onWheel" @click="chrome.onTimelineClick">
        <div class="ext-transcript shared-chat phone-turn">
          <p v-if="openingInitial && !current" role="status"><LoaderCircle class="spinning" :size="18"/> 正在打开会话…</p>
          <p v-else-if="!current">{{ canCreate?'请选择或新建会话。':'请选择会话。' }}</p>
          <template v-else>
            <p v-if="current.partial || history.partial" class="ext-help">部分历史消息缺失或已截断。</p>
            <div v-if="name==='hermes' && history.cursor" class="ext-history">
              <button type="button" class="ext-older phone-more" :disabled="unavailable || history.loading" @click="loadOlder">
                {{ history.loading ? '正在加载…' : '加载更早消息' }}
              </button>
              <p v-if="history.error" role="alert">{{ history.error }}</p>
            </div>
            <p v-if="!transcript.length && !current.partial && !history.cursor && !sending">可以发送第一条消息了。</p>
            <article v-for="m in transcript" :key="current.id+':'+m.index" class="phone-message" :data-index="m.index"
              :class="'phone-message--'+(m.notice?'notice':m.role)" :aria-label="m.notice || (m.role==='user'?'你':names[name])">
              <PlatformSteps v-if="m.role==='tool'" :history="m.tools" />
              <HermesReport v-else-if="m.notice" :text="m.text" :label="m.notice" v-slot="{body}">
                <MessageBody :text="body" />
              </HermesReport>
              <MessageBody v-else :text="artifactText(m)" :compact="m.role==='user' && name!=='hermes'" :class="{'phone-user-bubble':m.role==='user'}"
                :open-file="m.role==='answer' ? openFile : undefined"
                :actions="suggestion?.message===m?suggestion.actions:undefined" @agree="agree(m,$event)" />
              <PlatformSentDiff v-for="(file,i) in sentDiffs.lookup(current.id,m.index,m.text)" :key="i" :file="file" />
              <PictureGallery v-if="sentDiffs.images(current.id,m.index,m.text)?.length">
                <div class="chat-pictures picture-grid">
                  <PictureTile v-for="(file,i) in sentDiffs.images(current.id,m.index,m.text)" :key="i" :image="file" :name="file.name"/>
                </div>
              </PictureGallery>
              <template v-if="name==='dshphone' && !remote && generation && m.role==='answer'">
                <ArtifactCard v-for="file in m.artifacts" :key="epoch+file.id" :file="file"
                  :generation="generation" :session="current.id" :epoch="epoch" />
              </template>
              <AnswerActions v-if="m.role==='answer' && m.text" :text="m.text" />
              <p v-if="name==='dshphone' && m.role==='answer' && /https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(m.text)" class="ext-help">这个本地预览地址需要在运行 DSH 的手机上打开。</p>
            </article>
            <article v-if="sending" class="phone-message phone-message--user phone-local" aria-label="你">
              <span class="phone-byline" role="status">正在发送…</span>
              <MessageBody v-if="sendingText.trim()" :text="sendingText" :compact="name!=='hermes'" class="phone-user-bubble" />
              <p v-for="(file,i) in quickReply===undefined?files:[]" :key="i" class="sending-file">{{ file.name }}</p>
            </article>
            <PlatformSteps v-if="current.running" :key="current.id" :run="current" />
            <p v-else-if="current.stop==='cancelled'">已停止</p>
            <p v-if="current.notice" role="status">{{ current.notice }}</p>
          </template>
        </div>
        <JumpToLatest :key="current?.id" :composer-visible="small && !immersive && !!current && !current.channel && writable"
          :message="transcript.at(-1)?.index" @follow="follow" />
      </div>
      <footer class="phone-composer-wrap" ref="footer" :inert="immersive">
        <ToolPermission v-if="!agyDesktop && current?.permission" :key="current.permission.id" :request="current.permission"
          :agent="names[name]" :remote="remote" :disabled="unavailable || !!syncing || !!pendingStop" @decide="decidePermission" />
        <p v-if="error" role="alert">{{ error }}<button class="phone-more" v-if="current" type="button" :disabled="unavailable" @click="enter(current.id)">重新核对</button><button class="phone-more" v-else @click="openList"><ChevronLeft :size="16"/>返回列表</button></p>
        <p v-else-if="pendingCheck && current" role="alert">{{ pendingCheck }}<button class="phone-more" type="button" :disabled="unavailable" @click="enter(current.id,false,true)">重新核对</button></p>
        <p v-else-if="syncing" role="status">{{ syncing }} 正在重新核对…</p>
        <p v-if="missingFiles" role="alert">未发送的附件已丢失，请重新选择。<button class="phone-more" type="button" :disabled="acting" @click="clearMissingFiles">仅保留正文</button></p>
        <p v-if="current?.running&&!current.runId&&!pendingStop&&current.phase!=='正在停止'" role="status">仅跟踪，请在原端停止</p>
        <p v-if="current?.channel" role="status">{{ current.channel }} 会话仅供查看，请在原渠道回复。</p>
        <p v-if="current && !current.channel && pendingSettings" role="status">
          下轮使用 {{ settingsCaption }}
          <button type="button" class="phone-more" :disabled="acting" @click="settings.cancel(current.id)">取消预选</button>
        </p>
        <p v-if="modelMismatch" role="status">请求模型 {{ modelMismatch.requested }}，实际生成模型 {{ modelMismatch.actual }}。</p>
        <p v-if="current && !writable" role="status">当前连接仅供查看，请直连原设备续聊。</p>
        <form v-if="current && !current.channel && writable" class="phone-composer workspace-composer" @submit.prevent="act('send')">
          <OwnerAttachments :key="epoch+':'+current.id" :draft="attached" :thread-id="current.id" :direct="canAttach" :disabled="acting">
            <textarea ref="textarea" :value="draft" v-on="sendKeys" @input="updateDraft(($event.target as HTMLTextAreaElement).value)" :readonly="acting"
              :placeholder="'给 '+names[name]+' 发消息…'" aria-label="平台消息" rows="1" maxlength="60000"></textarea>
          </OwnerAttachments>
          <PlatformComposerTools :key="current.id" :info="current.info" :model="agyDesktop ? source : model || source" :running="current.running" :can-stop="!agyDesktop && !!current.runId"
            :model-options="agyDesktop ? undefined : current.modelOptions" :model-value="pendingSettings?.model??current.modelValue"
            :loading-settings="loadingSettings" :can-load-settings="settingsFailed" @load-settings="retrySettings"
            :effort-options="agyDesktop ? undefined : current.effortOptions" :effort-value="pendingSettings?.effort??current.effortValue"
            :model-disabled="unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck||current.stop==='unknown'"
            :stopping="!!pendingStop || current.phase==='正在停止'" :pending-stop="!!pendingStop" :sending="sending"
            :stop-disabled="unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck"
            :send-disabled="unavailable||!!error||!!syncing||!!pendingCheck||!canSend||current.stop==='unknown'"
            @stop="act('cancel')" @model="act('model', $event)" @effort="act('effort', $event)">
              <template v-if="desktopModels" #send-model="{disabled}">
                <AgySendModel :key="epoch+':'+current.id" :selected="sendModel" :options="desktopModelOptions"
                  :fallback="manualSendModel===''||(!automaticSendModel&&!desktopModelPending)"
                  :loading="loadingDesktopModels" :disabled="disabled" @select="manualSendModel=$event" @retry="loadDesktopModels" />
              </template>
              <QuickSwitch v-if="!small || !drawer" :items="orderedRows" :current="current.id"
                :ready="!!epoch" :disabled="unavailable" @select="enterOpened" />
          </PlatformComposerTools>
        </form>
        <div v-if="current?.channel && model && !small" class="composer-caption">{{ model }}</div>
      </footer>
      <FloatingLinkPreview v-if="current" :key="current.id" :source="timeline" :hidden="small && drawer" />
    </main>
  </div>
</template>

<style scoped src="./platformChrome.css"></style>
<style scoped>
.ext-timeline { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.sending-file { overflow-wrap:anywhere; }
.external .ext-older { color:var(--green); font-size:13px; }
.ext-history { text-align:center; margin-bottom:12px; }
.external p { color: var(--muted); font-size: 13px; line-height: 1.6; }
.external .ext-help { font-size: 12px; margin: 0 4px 14px; }
.ext-transcript { max-width: 780px; margin: auto; padding: 20px 17px; }
.ext-timeline { overflow-anchor: none; }
@media (width > 700px) {
  .ext-transcript { padding-block:16px 9px; }
  .ext-transcript > :is(.ext-history,p) { margin-block:0; }
  .ext-transcript > * + :is(.progress,p) { margin-top:8px; }
  .ext-transcript :deep(.markdown > :first-child) { margin-top:0; }
  .ext-transcript :deep(.markdown > :last-child) { margin-bottom:0; }
  .ext-history p { margin-block:0 6px; }
}
@media(max-width:700px){
  .ext-transcript { padding-block: calc(18px + var(--conversation-top-inset,0px)) calc(18px + var(--conversation-bottom-inset,0px)); }
}
</style>
