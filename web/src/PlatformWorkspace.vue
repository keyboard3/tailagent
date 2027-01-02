<script setup lang="ts">
import JumpToLatest from './JumpToLatest.vue'
import RemoteWorkspace from './RemoteWorkspace.vue'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Menu, SquarePen, RefreshCw, ChevronLeft, X, LoaderCircle, Unplug, Folder, PanelLeft, ArrowLeft } from 'lucide-vue-next'
import WorkspaceHeading from './WorkspaceHeading.vue'
import PlatformThreadList from './PlatformThreadList.vue'
import HermesSessionSearch, { matchingSessions } from './HermesSessionSearch.vue'
import { hermesNoticeKey } from './notificationLink'
import HermesNotifications from './HermesNotifications.vue'
import HermesChildren from './HermesChildren.vue'
import WorkspaceSettings from './WorkspaceSettings.vue'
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
import { dismissKeyboard, composerKeys } from './composer'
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
import HermesQuestion, { type Question } from './HermesQuestion.vue'
import { hermesPathHint, type HermesStatus, type FallbackReason } from './hermesStatus'
import { historyMark, parseHistoryMark, restoreHistory } from './hermesHistory'
import { useImmersiveConversation } from './immersive'
import HermesReceipt from './HermesReceipt.vue'
import HermesImageArchive from './HermesImageArchive.vue'
import { useHermesReceipts, type AttachmentReceipt } from './hermesReceipts'
import { useHermesSteer } from './hermesSteer'
import { useHermesSettings, type HermesSettings } from './hermesSettings'
import PlatformPanels, { type Capabilities, type SessionInfo, type ProjectRequest } from './PlatformPanels.vue'

type Row = {channel?:string; id:string; title:string; project:string; projectKey?:string; updatedAt?:number; running:boolean; pinned?:boolean; unreadReply?:string}
type Message = {attachmentReceipt?:AttachmentReceipt;role:'user'|'answer'|'tool';text:string;artifacts?:Artifact[]}
type Page = {id:string; messages:Message[]; partial:boolean; historyCursor?:string}
type Detail = {steerId?:string} & HermesSettings & PlatformSettings & HermesStatus & Row & Page & {revision:number; info?:SessionInfo
  question?: Question
  permission?: {id:string;title:string;allowLabel:string}
  hermesTarget?: 'session'|'app'; hermesTicket?:string
  tools:number; phase:string; notice:string; stop?:string; runId?:string; desktop?:boolean; attachments?:boolean
  live?:boolean; activity?: {name:string;state:string}[] }
const props = defineProps<{
  handoffReturn?:{id:string;epoch:string;message:boolean;go:(result?:string)=>void}
  startNew?:boolean;name:External;scope:string;remote?:boolean;generation?:string;resume?:WorkspaceResume
  api:(path:string,body?:Record<string,unknown>)=>Promise<any>
}>()
const base = '/platforms/' + props.name
const resumed=props.resume?.scope===props.scope&&props.resume.view===props.name?props.resume:undefined
let startNew=props.startNew===true
let requested = activate(props.name, props.scope)||resumed?.id||''
let noticeTarget=props.name==='hermes'&&!props.remote ? inject(hermesNoticeKey,undefined)?.() : undefined
if(noticeTarget){requested=noticeTarget.id;startNew=false}
const openingInitial = ref(!!requested)
const prefix = 'tailagent:external:' + props.scope + ':' + props.name + ':'
const drawer = ref(true)
const list = ref<Row[]>([])
const more = ref(false)
const notificationKey=ref('')
const desktop = ref(false)
const fallback = ref(false)
const fallbackReason = ref<FallbackReason>()
const hermes = props.name==='hermes'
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
const inspectSession=computed(()=>props.name==='hermes'&&desktop.value&&!props.remote&&epoch.value&&
  current.value&&!current.value.channel ? current.value.id : '')
function inspect(action:'accountUsage'|'subagents'){
  const id=inspectSession.value
  if(!id||unavailable.value)throw Error('会话连接已变化')
  return props.api(base+'/'+id,{action,epoch:epoch.value})
}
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
const workspaceSettings=ref<InstanceType<typeof WorkspaceSettings>>()
const composerTools=ref<InstanceType<typeof PlatformComposerTools>>()
const canSwitchModel=computed(()=>!!current.value&&!current.value.channel&&!current.value.running&&
  !unavailable.value&&!hermesWaiting.value&&!pendingStop.value&&!error.value&&!syncing.value&&!pendingCheck.value&&
  current.value.stop!=='unknown'&&!loadingSettings.value&&!settingsFailed.value&&
  (current.value.modelOptions?.length??0)>(current.value.modelValue?1:0)&&writable.value&&!agyDesktop)
const sidebarHidden=ref(false)
const currentPin = computed(()=>{
  const view = current.value
  if(!view)return
  const {id,title,project,updatedAt,pinned} = orderedRows.value.find(row=>row.id===view.id)
    ?? withPin(props.scope,props.name,view)
  return {id,title,project,updatedAt:updatedAt??0,pinned,canPin:true}
})
const sessionQuery = ref('')
const groups = computed(()=>{
  const rows = orderedRows.value
  const top = {key:'',label:'',suffix:'',rows,hidden:0}
  if(!combined.value&&sessionQuery.value.trim()){
    return [{...top,rows:matchingSessions(rows,sessionQuery.value)}]
  }
  if(!rows.some(row=>row.projectKey||row.project))return [top]
  const urgent={...top,rows:rows.filter(row=>priority(row)>0)}
  top.rows=[]
  const projects = new Map<string,Row[]>()
  for(const row of rows){
    if(priority(row)>0)continue
    const key = row.projectKey || (row.project?'project:'+row.project:'')
    if(!key){top.rows.push(row);continue}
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
  return [...(urgent.rows.length?[urgent]:[]),...rest,...(top.rows.length?[top]:[])]
})

function newHistory(cursor?:string){
  return {cursor, messages:[] as Message[], visited:new Set<string>(), loading:false, restoring:false, status:'', error:'', partial:false, reset:false}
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
const configuration=useHermesSettings(hermes,current,epoch)
const {hint:modelHint,feedback:settingFeedback}=configuration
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
const hermesPath = computed(()=>hermes&&epoch.value&&!syncing.value&&!reconnecting.value&&!connecting.value
  ? hermesPathHint(desktop.value,fallback.value,fallbackReason.value) : '')
const hermesWaiting = computed(()=>hermes&&!!(current.value?.waitKind||current.value?.waiting))
const question = computed(()=>{
  const view=current.value
  if(!hermes||props.remote||!desktop.value||view?.channel||view?.waitKind!=='clarify'||!writable.value)return
  return view.question
})
const answerFeedback = ref('')
let lastQuestionId: string | undefined
watch([epoch,()=>current.value?.id,()=>question.value?.id,()=>current.value?.waitKind],([connection,id,next,kind],[previous,session,,previousKind])=>{
  if(connection!==previous||id!==session||next||(kind&&kind!==previousKind)){
    answerFeedback.value=''
    lastQuestionId=next
  }
})
async function submitAnswer(path:string,body:Record<string,unknown>){
  if(unavailable.value)return {answerStatus:'busy'}
  acting.value=true
  try{
    await reading?.catch(()=>{})
    if(gone||reconnecting.value||syncing.value||error.value||pendingCheck.value||pendingStop.value||
       epoch.value!==body.epoch||question.value?.id!==body.questionId||path!==base+'/'+current.value?.id)
      return {answerStatus:'busy'}
    return await props.api(path,body)
  }finally{acting.value=false}
}
function answerSettled(message:string,session:string,questionId:string,connection:string){
  if(gone||reconnecting.value||epoch.value!==connection||current.value?.id!==session||
     lastQuestionId!==questionId)return
  answerFeedback.value=message
  void refresh(true)
}
const permission = computed(()=>hermes ? undefined : current.value?.permission)
const workspace = ref<InstanceType<typeof RemoteWorkspace>>()
const workspaceEnabled = inject('remoteWorkspaceAvailable', ref(false))
const remoteWindows = inject('remoteWindows', ref(false))
const hermesTask = computed(()=>{
  const view=current.value
  if(!view||!hermesWaiting.value||!workspaceEnabled.value||remoteWindows.value||props.remote||!hermesPath.value||
     unavailable.value||error.value||pendingCheck.value||pendingStop.value)return
  return {id:view.id,epoch:epoch.value,target:view.hermesTarget,ticket:view.hermesTicket}
})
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
const settings=usePlatformSettings<Detail>(current,epoch,(id,body)=>{
  if(hermesWaiting.value)throw Error('请先在 Hermes 中处理待办。')
  return props.api(base+'/'+id,body)
},accept,()=>gone)
const {pending:pendingSettings,caption:settingsCaption}=settings
const sentDiffs = useSentDiffs(epoch)
const receipts=useHermesReceipts(()=>hermes&&!props.remote,epoch,current,transcript)
const {indexed:receiptRows,standalone:lastReceipt,imageWarning}=receipts
const imageArchive=ref(false)
const canManageImages=computed(()=>hermes&&!props.remote&&!!epoch.value&&desktop.value&&imageArchive.value&&!current.value?.channel)
const readImage=computed(()=>{
  const session=current.value
  if(!hermes||props.remote||!session?.desktop||session.channel||!epoch.value)return
  const connection=epoch.value
  return (token:string)=>props.api(base+'/'+session.id,{action:'imageRead',epoch:connection,token})
})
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
const chrome = useImmersiveConversation({active:computed(()=>small.value && !drawer.value && !!current.value && !permission.value),
  blocked:computed(()=>drawer.value||hermesWaiting.value),timeline,header,footer})
const { immersive } = chrome
watch(hermesWaiting,waiting=>{if(waiting)chrome.reveal()})
const reconnecting = ref(false)
const unavailable = computed(()=>acting.value || connecting.value || reconnecting.value || history.value.loading || !epoch.value)
const suggestion = computed(()=>{
  if(hermesWaiting.value||!writable.value||unavailable.value||error.value||syncing.value||pendingCheck.value||pendingStop.value)return
  return platformSuggestion(current.value,transcript.value.at(-1),parseMessage)
})
let gone = false, serial = 0, timer = 0, frame = 0
let nextList = 0, nextRead = 0, failures = 0, forceRefresh = false
const polling=ref(false)
const {loading:loadingSettings,failed:settingsFailed,retry:retrySettings}=usePreviewSettings<Detail>(current,epoch,
  ()=>!hermesWaiting.value&&!gone&&!polling.value&&!unavailable.value&&!error.value&&!syncing.value&&!pendingCheck.value&&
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
const steer=useHermesSteer({
  current,epoch,draft,acting,prefix,base,api:props.api,
  direct:()=>hermes&&!props.remote&&desktop.value&&writable.value,
  blocked:()=>connecting.value||reconnecting.value||history.value.loading||stopped.value||hermesWaiting.value||
    !!error.value||!!syncing.value||!!pendingCheck.value||!!pendingStop.value,
  hasFiles:()=>!!files.value.length||missingFiles.value||attached.value.state.preparing,
  reading:()=>reading,gone:()=>gone,refresh:()=>{void refresh(true)}
})
const canRestoreAttempt=computed(()=>lastReceipt.value&&!lastReceipt.value.desktop&&canAttach.value&&
  !current.value?.running&&['not_sent','unknown'].includes(current.value?.stop??'')&&
  !unavailable.value&&!draft.value&&!files.value.length&&!missingFiles.value&&!attached.value.state.preparing)
function restoreAttempt(){
  const attempt=lastReceipt.value
  if(!attempt||!canRestoreAttempt.value)return
  updateDraft(attempt.text)
  void attached.value.add(attempt.files,false)
  receipts.clear()
}
const draftWrite=ref(0)
function updateDraft(value:string){
  draft.value=value
  if(current.value)localSet(prefix+'draft:'+current.value.id,value)
  draftWrite.value++
}
function readingPosition(){
  const el=timeline.value
  if(!el?.clientHeight||!current.value||drawer.value&&small.value)return
  const top=el.getBoundingClientRect().top+(small.value&&!immersive.value?(header.value?.offsetHeight||0):0)
  const nodes=Array.from(el.querySelectorAll<HTMLElement>('[data-index]'))
  const first=nodes.find(n=>n.getBoundingClientRect().bottom>top)
  if(first)return [Number(first.dataset.index),first.getBoundingClientRect().top-top] as const
}
const marks = new Map<string,Promise<void>>()
let lastMark:{view:Detail; messages:Message[]; index:number; dy:number}|undefined
let markTimer=0
function remember(){
  // Keep the bookmark captured just before leaving for the remote desktop.
  if(window.history.state?.returnToWorkspace)return
  const view=current.value
  if(!view||history.value.restoring)return
  const position=readingPosition()
  if(!position)return
  const key=prefix+'pos:'+view.id
  if(lastMark?.view===view&&lastMark.messages===history.value.messages&&
     lastMark.index===position[0]&&lastMark.dy===position[1]&&!latest.value)return
  marks.delete(key)
  lastMark=undefined
  if(!hermes||!view.desktop||latest.value){
    localSet(key,latest.value?'':JSON.stringify(position))
    return
  }
  // A pending digest must never leave a stale index behind on pagehide.
  lastMark={view,messages:history.value.messages,index:position[0],dy:position[1]}
  localSet(key,'unavailable')
  const saving=historyMark(key,view,history.value,position).then(mark=>{
    if(marks.get(key)===saving)localSet(key,mark)
  }).catch(()=>{}).finally(()=>{
    if(marks.get(key)===saving)marks.delete(key)
  })
  marks.set(key,saving)
}
const returnTarget=computed(()=>{
  const target=props.handoffReturn
  if(target && inspectSession.value && target.id===inspectSession.value && target.epoch===epoch.value &&
    capabilities.value?.transport!=='acp' && !fallback.value) return target
})
function returnBlocked(){
  if(missingFiles.value)return '请重新选择附件或仅保留正文'
  if(attached.value.state.preparing)return '请等待附件准备完成'
  if(files.value.length)return '请先发送或移除本会话的附件'
  if(drafts.hasFiles())return '其他会话有未发送的附件，请先发送或移除'
  if(localGet(prefix+'draft:'+current.value?.id)!==draft.value)return '草稿未保存，请重新编辑后再试'
  if(unavailable.value||steer.submitting.value||hermesWaiting.value||pendingChecks.value.size||
    pendingStop.value||current.value?.stop==='unknown'||syncing.value||panel.value)return '请先完成当前操作'
}
const returnHint=computed(()=>{
  // Retry a failed local write even when the next input has the same text.
  void draftWrite.value
  return returnTarget.value&&returnBlocked()
})
function returnToCodex(result?:string){
  if(!gone&&returnTarget.value&&!returnBlocked())returnTarget.value.go(result)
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
    const key=prefix+'pos:'+id
    if(hermes&&current.value?.desktop&&!latest.value){
      remember()
      if(!parseHistoryMark(localGet(key)))return '正在核对阅读位置，暂缓更新'
    }else{
      const mark=latest.value?'':JSON.stringify(position)
      localSet(key,mark)
      if(localGet(key)!==mark)return '无法保存阅读位置，暂缓更新'
    }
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
  if(hermes&&current.value?.desktop&&!history.value.restoring){
    clearTimeout(markTimer)
    markTimer=window.setTimeout(remember,120)
  }
  queueRead()
}
function follow(){
  const el=timeline.value
  if(el)el.scrollTop=el.scrollHeight
  latest.value=true
  queueRead()
}
async function restore(){
  const view=current.value
  await nextTick()
  if(gone||!view||!timeline.value||current.value!==view)return
  // Reopening in the same frame can skip a ResizeObserver notification.
  if(hermes&&small.value)chrome.updateInsets()
  const key=prefix+'pos:'+view.id
  const page=history.value
  const connection=epoch.value
  const active=()=>!gone&&history.value===page&&current.value===view&&epoch.value===connection&&
    !reconnecting.value&&!stopped.value&&!document.hidden&&!(small.value&&drawer.value)
  if(page.restoring)return
  page.restoring=true
  try{
    await marks.get(key)
    if(!active())return
    const saved=localGet(key)
    const mark=hermes&&view.desktop&&desktop.value&&connection&&list.value.some(row=>row.id===view.id)
      ? parseHistoryMark(saved) : undefined
    if(mark){
      page.loading=true
      page.status=''
      const result=await restoreHistory(key,mark,view,page,active,()=>fetchOlder(view,page,connection))
      if(!active())return
      if(typeof result==='string')page.status=result
      else if(page.error)page.status='未能恢复阅读位置，请在会话顶部重试。'
      else if(result&&scrollToPosition(...result))return
    }else if(saved==='partial'){
      page.status='历史记录不完整，无法恢复上次阅读位置。'
    }else if(saved==='unavailable'||saved.startsWith('{')){
      page.status='无法核对上次阅读位置，请手动查找。'
    }else if(saved){
      const [index,dy]=JSON.parse(saved)
      if(hermes&&(view.desktop||index<0))page.status='无法核对上次阅读位置，请手动查找。'
      else if(scrollToPosition(Number(index),dy))return
    }
    await nextTick()
    if(active())follow()
  }catch{
    if(active()){
      page.status='无法核对上次阅读位置，请手动查找。'
      await nextTick()
      if(active())follow()
    }
  }finally{
    page.restoring=false
    page.loading=false
    queueRead()
    schedule()
  }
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
async function fetchOlder(view:Detail,page:ReturnType<typeof newHistory>,connection:string){
  const {cursor} = page
  const active=()=>!gone&&history.value===page&&current.value===view&&epoch.value===connection&&!reconnecting.value
  if(!cursor||!active())return false
  page.error=''
  try{
    while(reading)await reading.catch(()=>{})
    if(!active())return false
    const result:Page=await read(base+'/'+view.id,{action:'older',epoch:connection,cursor})
    if(!active())return false
    if(result.id!==view.id||!Array.isArray(result.messages)||result.historyCursor===cursor||
       (result.historyCursor && page.visited.has(result.historyCursor))){
      throw new Error('历史记录已变化，请刷新正文。')
    }
    const position=page.restoring?undefined:readingPosition()
    page.reset=false
    page.visited.add(cursor)
    page.messages=[...result.messages,...page.messages]
    page.cursor=result.historyCursor
    page.partial ||= result.partial
    await nextTick()
    if(position && active())scrollToPosition(...position)
    return active()
  }catch(e){
    if(active())page.error=e instanceof Error ? e.message : '加载失败，请重试。'
    return false
  }
}
async function loadOlder(){
  const page=history.value
  const view=current.value
  if(!view||!page.cursor||unavailable.value)return
  page.loading=true
  page.status=''
  serial++
  try{
    await fetchOlder(view,page,epoch.value)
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
  const anchor=hermes&&view.desktop&&position?transcript.value.find(item=>item.index===position[0]):undefined
  accept(view)
  await nextTick()
  if(gone||small.value&&drawer.value)return
  if(anchor){
    const updated=transcript.value.find(item=>item.index===anchor.index)
    if(!updated||updated.role!==anchor.role||!updated.text.startsWith(anchor.text)||
       anchor.tools.some((text,i)=>text!==updated.tools[i])){
      history.value.status='历史记录已变化，无法恢复上次阅读位置。'
      await nextTick()
      if(!gone&&current.value?.id===view.id)follow()
      return
    }
  }
  if(end)follow()
  else if(position)scrollToPosition(...position)
}
async function checkDetail(view:Detail,n=serial,force=false){
  const revision=force&&hermes&&desktop.value&&hermesWaiting.value?0:view.revision
  const fresh=await props.api(base+'/'+view.id+'/'+revision)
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
        if(result.epoch!==epoch.value||(hermes&&!!result.desktop!==desktop.value))return true
        applyList(result)
      }
      nextList=Date.now()+5000
    }catch(e){failed(e)}
  }
  if(gone||n!==serial||document.hidden)return false
  const view=current.value
  if(view&&!reconnect){
    try{
      await checkDetail(view,n,force)
    }catch(e){failed(e)}
  }
  if(gone||n!==serial)return false
  syncing.value=issue
  failures=issue?failures+1:0
  return reconnect
}
async function refresh(force=false){
  if(gone||document.hidden||stopped.value||(hermes&&navigator.onLine===false))return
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
  if(gone)return
  if(serial!==n){
    schedule()
    return
  }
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
    if(gone||n!==serial||reconnecting.value)return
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
    requested=''
    if(!id&&projectKey)configuration.created(view)
    localSet(prefix+'last',view.id)
    draft.value=localGet(prefix+'draft:'+view.id)
    drawer.value=keepDrawer
    chrome.reset()
    if(!keepDrawer)await restore()
  }catch(e){
    if(!gone&&n===serial){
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
watch(()=>props.generation,()=>{
  if(!hermes)return
  serial++
  startNew=false
  requested=''
  openingInitial.value=false
  closePanel()
  clearCurrent()
  list.value=[]
  epoch.value=''
  capabilities.value=undefined
  error.value=''
  syncing.value=''
  void refresh(true)
},{flush:'sync'})
function applyList(result:{rows:Row[];more:boolean;desktop?:boolean;fallback?:boolean;fallbackReason?:FallbackReason;capabilities?:Capabilities;imageArchive?:boolean;hermesNotifications?:string}){
  notificationKey.value=result.hermesNotifications||''
  imageArchive.value=result.imageArchive===true
  capabilities.value=result.capabilities
  if(!canChooseProject.value&&panel.value==='projects')closePanel()
  list.value=result.rows
  more.value=result.more
  desktop.value=!!result.desktop
  fallback.value=!!result.fallback
  fallbackReason.value=result.fallbackReason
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
  const target=startNew?'':requested || (hermes ? current.value?.id || localGet(prefix+'last') : '')
  // A manual refresh must still fetch the latest catalog from the gateway.
  const lookup=hermes ? (initial||quiet||!epoch.value) && /^[A-Za-z0-9_-]{43}$/.test(target) : !!target
  const keepDrawer=!!epoch.value&&small.value&&drawer.value
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    if(noticeTarget){
      const active=await read(base+'/activity')
      if(gone||n!==serial)return
      if(active.epoch!==noticeTarget.epoch||!active.desktop||!active.hermesNotifications){
        noticeTarget=undefined
        requested=''
        stopped.value=true
        error.value='通知对应的连接已失效。请重新连接并核对会话。'
        return
      }
    }
    const result=await read(base,{action:next?'more':'connect',epoch:epoch.value,
      ...(initial?{reuse:true}:{}),...(quiet?{recover:true}:{}),...(!next&&lookup?{target}:{})})
    if(gone||n!==serial||(hermes&&navigator.onLine===false))return
    if(noticeTarget){
      const expected=noticeTarget
      noticeTarget=undefined
      if(result.epoch!==expected.epoch||!result.desktop||!result.hermesNotifications||
          !result.rows?.some((row:Row)=>row.id===expected.id&&!row.channel)){
        requested=''
        stopped.value=true
        error.value='通知对应的会话已不可用。请刷新后核对。'
        return
      }
    }
    if(result.paused){
      closePanel()
      clearCurrent()
      stopped.value=true
      reconnecting.value=false
      list.value=[];epoch.value='';error.value='';syncing.value=''
      return
    }
    const changed=result.epoch!==epoch.value || (hermes&&!!result.desktop!==desktop.value)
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
    if(hermes && (changed || recheck || (!current.value && (!next || requested)))){
      if(current.value)clearCurrent()
      requested=''
      if(target && list.value.some(row=>row.id===target)){
        restoreId=target
        error.value=''
      }else if(target){
        if(more.value)requested=target
        error.value=more.value?'已加载的会话中未找到目标，请点「更多会话」继续查找。'
          :'当前连接未列出目标会话，请核对 Hermes 连接方式和账号。'
      }
    }else if(changed||(!next&&!current.value)){
      const last=requested || localGet(prefix+'last')
      if(list.value.some(row=>row.id===last))restoreId=last
      else if(requested)error.value='该会话不在当前列表，请刷新或加载更多。'
      requested=''
    }else if(recheck&&current.value){
      restoreId=current.value.id
    }
    else if(current.value)await checkDetail(current.value)
  }catch(e){
    if(noticeTarget){
      noticeTarget=undefined
      requested=''
      stopped.value=true
      error.value='无法核对通知来源，请重新连接。'
      return
    }
    if(!gone&&n===serial){
      syncing.value=e instanceof Error?e.message:'暂时无法连接，请重试。'
      failures++
    }
  }finally{
    connecting.value=false
    schedule()
  }
  if(n!==serial)return
  if(startNew&&!gone&&epoch.value&&!unavailable.value){
    startNew=false
    await enterOpened()
  }else if(restoreId&&!gone){
    await enter(restoreId,!next&&keepDrawer,false,undefined,takeVisitTarget(props.name,props.scope,restoreId))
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
  if(!permission.value||!view?.permission||!view.runId||unavailable.value||props.remote||syncing.value||pendingStop.value)return
  const requestId=view.permission.id
  acting.value=true
  try{
    await reading?.catch(()=>{})
    if(gone||connection!==epoch.value||current.value?.id!==view.id||
       permission.value?.id!==requestId||current.value?.runId!==view.runId)return
    const result=await props.api(base+'/'+view.id,{action:'permission',epoch:connection,runId:view.runId,requestId,allow})
    if(gone||connection!==epoch.value||current.value?.id!==view.id)return
    if(result?.id!==view.id||!Array.isArray(result.messages))throw new Error('审批结果待核对，请刷新会话。')
    error.value=''
    accept(result)
  }catch(e){
    if(!gone&&connection===epoch.value)showError(e)
  }finally{
    acting.value=false
    forceRefresh=true
    schedule()
  }
}
async function act(action:'send'|'cancel'|Setting,value?:string){
  let view=current.value
  if(!view||!writable.value||view.channel||unavailable.value||error.value||syncing.value||pendingCheck.value)return
  if(hermesWaiting.value&&action!=='cancel')return
  const reply=action==='send'?value:undefined
  const fromDraft=action==='send'&&reply===undefined
  const modelId=action==='send'&&desktopModels.value?sendModel.value:''
  if(action==='send'&&(steer.warning.value||view.running||view.stop==='unknown'||desktopModelPending.value||
    (agyDesktop&&view.live===false)||(fromDraft&&!canSend.value)))return
  if(action==='cancel'&&(!view.running||!view.runId||pendingStop.value))return
  const setting=action==='model'||action==='effort'
  if(setting)configuration.clear()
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
    if(gone||connection!==epoch.value)return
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
    if(hermesWaiting.value&&action!=='cancel')return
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
      if(gone||connection!==epoch.value)return
      if(!updated){
        if(hermes)configuration.show('已取消切换，草稿已保留。')
        else modelFeedback.value='已取消切换，草稿已保留。'
        return
      }
      if(hermes)configuration.applied(target,updated)
      if(setting)return
      target=updated
      switchingModel.value=false
      if(hermesWaiting.value||pendingCheck.value||syncing.value||forceRefresh||(fromDraft&&!canSend.value))return
    }
    if(sending.value)void nextTick(follow)
    else if(action==='cancel')pendingStop.value=view.runId!
    const submitted=fromDraft&&canAttach.value?files.value:[]
    const text=sendingText.value
    const result=await props.api(base+'/'+view.id,{epoch:connection,action,revision:target.revision,
      runId:view.runId,text:action==='send'?text:undefined,
      ...(modelId?{modelId}:{}),
      ...(submitted.length?{files:submitted}:{})})
    if(gone||connection!==epoch.value)return
    if(result?.state==='rejected'){
      if(action==='cancel')pendingStop.value=''
      error.value=result.message||'未发送，草稿已保留。'
      return
    }
    if(result?.id!==view.id||!Array.isArray(result.messages)||result.state==='unknown')throw new Error('未收到完整的会话状态。')
    accept(result)
    if(action==='send'&&result.stop!=='unknown'&&(!hermes||result.stop!=='not_sent')){
      if(hermes)receipts.clear()
      manualSendModel.value=undefined
      if(fromDraft){
        if(submitted.length){
          if(hermes)receipts.remember(result,submitted,text)
          else sentDiffs.remember(connection,target,result,text,submitted)
        }
        updateDraft('')
        attached.value.clear()
      }
      await nextTick(follow)
    }
  }catch(e){
    if(!gone&&connection===epoch.value){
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
  const n=++serial
  remember()
  acting.value=true
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    await props.api(base,{action:'disconnect',epoch:epoch.value})
    if(gone||n!==serial)return
    clearCurrent()
    capabilities.value=undefined
    list.value=[];epoch.value='';error.value='';syncing.value='';stopped.value=true
    localSet('tailagent:active:'+props.scope,'codex')
  }catch(e){if(!gone&&n===serial)showError(e)}
  finally{acting.value=false;schedule()}
}
function openList(){remember();chrome.reveal();drawer.value=true;void refresh(true)}
async function openModelPicker(){
  if(!canSwitchModel.value)return
  if(small.value&&drawer.value)await back()
  await nextTick()
  if(canSwitchModel.value)composerTools.value?.openModel()
}
async function back(){drawer.value=false;await restore();void refresh(true)}
function resume(){void refresh(true)}
function offline(){
  if(!hermes||stopped.value)return
  reconnecting.value=true
  syncing.value='连接已中断。'
}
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
  window.addEventListener('offline',offline)
})
onBeforeUnmount(()=>{
  clearTimeout(markTimer);remember();gone=true;serial++;clearTimeout(timer);cancelAnimationFrame(frame)
  window.removeEventListener('online',resume)
  window.removeEventListener('offline',offline)
  window.visualViewport?.removeEventListener('resize',fitViewport)
  narrow.removeEventListener('change',resize)
  window.removeEventListener('pagehide',remember)
  document.removeEventListener('visibilitychange',visibleAgain)
})
</script>

<template>
  <FilePreview v-if="previewKey" :key="previewKey" ref="filePreview" :request="requestPreview" />
  <ConnectionView v-if="!epoch && !current && (connecting || error)"
    :title="(connecting ? '正在连接 ' : '无法连接 ') + names[name]" :failed="!connecting"
    :message="connecting ? '' : error" @retry="connect()">
    <template #navigation><PlatformMenu/></template>
    <template #help>请在电脑上检查 {{ names[name] }} 的服务状态和账号配置。</template>
  </ConnectionView>
  <div v-else class="external" :class="{collapsedSidebar:sidebarHidden&&!small,reading:immersive,sending}" :style="height ? {height:height+'px'} : undefined" @pointerdown.capture="chrome.onPointerDown"
    @focusin="chrome.onFocus" @focusout="chrome.onBlur" @compositionstart="chrome.onCompositionStart"
    @compositionend="chrome.onCompositionEnd">
    <aside v-show="!small && !sidebarHidden || small && (drawer && !openingInitial)" :inert="openingInitial" class="external-side" aria-label="会话导航">
      <div class="workspace-nav-title">
        <div v-if="devices?.autoShared.value" class="phone-switches">
          <DeviceList :disabled="acting"/><PlatformMenu compact :disabled="acting"/>
        </div>
        <PlatformMenu v-else :disabled="acting" />
        <button v-if="!combined" class="phone-icon" aria-label="刷新会话" :disabled="connecting||acting" @click="connect()"><RefreshCw :size="17"/></button>
        <button v-if="!small" class="phone-icon" aria-label="收起侧栏" @click="sidebarHidden=true"><PanelLeft :size="17"/></button>
        <button v-if="small && current" class="phone-icon" type="button" aria-label="返回会话" @click="back"><X :size="19"/></button>
      </div>
      <CombinedThreads v-if="combined" :narrow="small" :scope="scope" :selected="current?.id" :disabled="acting||connecting"
        :pin-error="pinError" @open="r=>enterOpened(r.id)" />
      <template v-else>
      <div v-if="canCreate" class="ext-actions">
        <button class="ext-new phone-new-action" :disabled="unavailable" @click="enterOpened()"><SquarePen :size="17"/>新建会话</button>
        <button v-if="canChooseProject" class="ext-new phone-new-action" :disabled="unavailable" aria-haspopup="dialog"
          @click="panel='projects'"><Folder :size="17"/>{{ hermes?'选择工作目录':'选择项目' }}</button>
      </div>
      <HermesSessionSearch v-if="epoch" :key="epoch" v-model="sessionQuery" />
      <div class="ext-section navigation-heading">
        <span>{{ sessionQuery.trim()?'搜索结果':groups[0]?.key?'项目':groups.some(group=>group.key)?'优先会话':'最近会话' }}</span>
        <span v-if="runningCount" class="live-count">{{ runningCount }} 条执行中</span>
      </div>
      <nav class="phone-thread-list" aria-label="平台会话">
        <p v-if="connecting" role="status"><LoaderCircle class="spinning" :size="16"/> 正在连接 {{ names[name] }}</p>
        <p v-else-if="error" role="alert">{{ error }}</p>
        <p v-else-if="syncing" role="status">{{ syncing }} 正在重新核对…</p>
        <p v-else-if="switchingModel && !hermes" role="status">正在更新会话设置…</p>
        <p v-else-if="modelFeedback" role="status">{{ modelFeedback }}</p>
        <p v-else-if="stopped">已断开，刷新列表可重新连接。</p>
        <p v-else-if="!list.length">{{ canCreate?'暂无可恢复会话，可新建会话。':'暂无可恢复会话。' }}</p>
        <p v-else-if="sessionQuery.trim() && !groups[0]?.rows.length" role="status">已加载的会话中没有匹配结果。</p>
        <p v-if="pinError" role="status">{{ pinError }}</p>
        <template v-for="(group,index) in groups" :key="group.key || (index===0?'priority':'recent')">
          <div v-if="index && (!group.key || !groups[index-1].key)" class="ext-section navigation-heading">
            {{ group.key?'项目':'最近会话' }}
          </div>
          <PlatformThreadList :groups="[group]" :collapsed="collapsed" :selected="current?.id" :disabled="unavailable"
            :narrow="small" @pin="setPin(scope,name,$event,true)" @unpin="setPin(scope,name,$event,false)"
            @toggle="toggle(collapsed,$event)" @expand="expanded.add($event)" @select="enterOpened" />
        </template>
        <button class="phone-more" v-if="more && epoch" :disabled="unavailable" @click="connect(true)">更多会话</button>
      </nav>
      </template>
      <WorkspaceSettings ref="workspaceSettings" :name="name" :epoch="epoch" :api="api"
        :remote="!!props.remote" :desktop="desktop" :model="model || current?.modelOptions?.find(o=>o.value===current?.modelValue)?.label" :source="source" :model-hint="modelHint"
        :disabled="unavailable" :can-switch="canSwitchModel" @account="panel='account'" @model="openModelPicker">
        <template v-if="hermes && epoch && !remote && desktop && notificationKey" #notifications>
          <HermesNotifications :key="epoch" :public-key="notificationKey" :epoch="epoch" :api="api"/>
        </template>
        <template #advanced>
          <p v-if="name==='antigravity'" class="ext-help">这里只显示 CLI 会话。在电脑上运行 agy，输入 /resume，在 Other 中确认导入桌面会话后刷新。续聊只更新副本。</p>
          <p v-else-if="agyDesktop" class="ext-help">这里显示桌面原会话。请在电脑上新建会话、审批或停止任务。</p>
          <p v-else-if="hermesPath && hermesPath!==source" class="ext-help">{{ hermesPath }}</p>
          <p v-else-if="name==='deepseek' && !desktop" class="ext-help">仅列出可恢复的会话。</p>
          <HermesImageArchive v-if="canManageImages" :key="epoch" :base="base" :api="api" :epoch="epoch"
            :disabled="unavailable" @removed="receipts.removeCopies" />
          <div v-if="epoch" class="external-bar">
            <button class="ext-disconnect phone-more" :disabled="unavailable || (!desktop&&list.some(row=>row.running))" @click="disconnect"><Unplug :size="15"/>断开平台连接</button>
          </div>
        </template>
      </WorkspaceSettings>
    </aside>
    <PlatformPanels :usage-key="inspectSession+':'+model" :request-usage="inspectSession ? ()=>inspect('accountUsage') : undefined"
      v-if="epoch" :key="epoch" :panel="panel" :platform="names[name]" :source="source"
      :request-quota="!remote&&(agyDesktop||name==='antigravity')&&capabilities?.quota===true ? requestQuota : undefined"
      :transport="capabilities?.transport" :model-hint="modelHint"
      :account="capabilities?.account" :session="current" :disabled="unavailable" :request="projectRequest"
      @close="closePanel" @start="key=>enterOpened(undefined,key)" />
    <main v-show="openingInitial || !small || !drawer" class="external-main" :aria-label="names[name]">
      <header ref="header" :inert="immersive" class="phone-header">
        <button v-if="small" :disabled="openingInitial" class="phone-icon" aria-label="会话列表" @click="openList"><Menu :size="20"/></button>
        <button v-if="!small && sidebarHidden" class="phone-icon" aria-label="展开侧栏" @click="sidebarHidden=false"><PanelLeft :size="17"/></button>
        <WorkspaceHeading v-if="!history.reset" :title="current ? current.title || '未命名会话' : names[name]" :context="settingFeedback ? undefined : current?.project">
          <template #source>
            <span v-if="settingFeedback && !error && !syncing" role="status" class="setting-feedback" :title="settingFeedback">{{ settingFeedback }}</span>
            <span v-else-if="!current">{{ names[name] }}</span>
          </template>
        </WorkspaceHeading>
        <div v-else class="ext-reset" role="status">
          历史已更新
          <button v-if="history.cursor" class="phone-more" type="button" :disabled="unavailable || history.loading" @click="loadOlder">
            {{ history.loading ? '正在加载…' : '重新加载早期消息' }}
          </button>
        </div>
        <RemoteWorkspace v-if="!remote" @before-desktop="remember" ref="workspace" :hermes-task="hermesTask" @return-from-hermes="resume" />
        <HermesChildren v-if="inspectSession" :key="epoch+inspectSession" :disabled="unavailable" :request="()=>inspect('subagents')" />
        <PinButton v-if="currentPin" :thread="currentPin" :busy="acting||connecting" :waiting="false"
          @toggle="row=>setPin(scope,name,row.id,!row.pinned)" />
        <QuickSwitch v-if="current" :items="orderedRows" :current="current.id"
          :ready="!!epoch" :disabled="unavailable" @select="enterOpened" />
        <button v-if="small && canCreate" class="phone-icon" aria-label="新建会话" :disabled="unavailable" @click="enterOpened()"><SquarePen :size="17"/></button>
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
            <div v-if="name==='hermes' && (history.cursor || history.error)" class="ext-history">
              <button v-if="history.cursor" type="button" class="ext-older phone-more" :disabled="unavailable || history.loading" @click="loadOlder">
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
              <HermesReceipt v-if="m.role==='user' && m.attachmentReceipt && receiptRows.has(m.attachmentReceipt.key)"
                :key="epoch+':'+current.id+':'+m.attachmentReceipt.key" :entry="receiptRows.get(m.attachmentReceipt.key)!"
                :read-image="readImage" />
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
              <AnswerActions v-if="m.role==='answer' && m.text" :text="m.text">
                <button v-if="returnTarget && writable && !current.channel && !current.running && m.text.trim()"
                  type="button" class="handoff-return" :disabled="!!returnHint"
                  :aria-describedby="returnHint ? 'handoff-return-hint' : undefined"
                  title="带回 Codex 原会话，编辑后手动发送" @click="returnToCodex(m.text)">回传结果</button>
              </AnswerActions>
              <p v-if="name==='dshphone' && m.role==='answer' && /https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(m.text)" class="ext-help">这个本地预览地址需要在运行 DSH 的手机上打开。</p>
            </article>
            <HermesReceipt v-if="lastReceipt" :key="lastReceipt.receipt.key" :entry="lastReceipt" standalone>
              <button v-if="canRestoreAttempt" type="button" class="phone-more" @click="restoreAttempt">恢复到草稿</button>
            </HermesReceipt>
            <p v-if="imageWarning" class="ext-help" role="alert">{{ imageWarning }}</p>
            <article v-if="sending" class="phone-message phone-message--user phone-local" aria-label="你">
              <span class="phone-byline" role="status">正在发送…</span>
              <MessageBody v-if="sendingText.trim()" :text="sendingText" :compact="name!=='hermes'" class="phone-user-bubble" />
              <p v-for="(file,i) in quickReply===undefined?files:[]" :key="i" class="sending-file">{{ file.name }}</p>
            </article>
            <PlatformSteps v-if="current.running" :key="current.id" :run="current" />
            <p v-else-if="current.stop==='cancelled'">已停止</p>
            <p v-if="!hermes && current.notice" role="status">{{ current.notice }}</p>
            <div v-if="hermes && history.status" class="ext-history">
              <p role="status">{{ history.status }}</p>
            </div>
            <div v-if="returnTarget" class="handoff-actions">
              <button type="button" class="handoff-return" :disabled="!!returnHint"
                :aria-describedby="returnHint ? 'handoff-return-hint' : undefined" @click="returnToCodex()">
                <ArrowLeft :size="15" aria-hidden="true"/>
                {{ returnTarget.message ? '返回 Codex 原消息' : '返回 Codex 原会话' }}
              </button>
              <span v-if="returnHint" id="handoff-return-hint">{{ returnHint }}</span>
            </div>
          </template>
        </div>
        <JumpToLatest :key="current?.id" :composer-visible="small && !immersive && !!current && !current.channel && writable"
          :message="transcript.at(-1)?.index" @follow="follow" />
      </div>
      <footer class="phone-composer-wrap" ref="footer" :inert="immersive">
        <p v-if="small && current && hermesPath && !desktop" role="status">{{ hermesPath }}</p>
        <div v-if="hermes && hermesPath && (hermesTask || (current?.notice && !question && !answerFeedback))" class="hermes-task">
          <p v-if="current?.notice && !question && !answerFeedback" role="status">{{ current.notice }}</p>
          <button v-if="hermesTask" type="button" class="phone-more" aria-haspopup="dialog" @click="workspace?.openHermes()">
            {{ hermesTask.target==='session' ? '前往 Hermes 处理' : hermesTask.target==='app' ? '打开 Hermes' : '打开远程工作区' }}
          </button>
        </div>
        <HermesQuestion v-if="current && question" :key="JSON.stringify([epoch,current.id,question.id])"
          :question="question" :prefix="prefix" :session="current.id" :epoch="epoch" :base="base" :api="submitAnswer"
          :disabled="unavailable || !!error || !!syncing || !!pendingCheck || !!pendingStop" :on-settled="answerSettled" />
        <p v-else-if="answerFeedback" role="status">{{ answerFeedback }}</p>
        <p v-if="steer.warning.value" role="alert">
          补充结果待核对，草稿已保留。请先在 Hermes 确认，避免重复发送。
          <button type="button" class="phone-more" @click="steer.acknowledge">已核对</button>
        </p>
        <p v-else-if="steer.notice.value || steer.hint.value" role="status">{{ steer.notice.value || steer.hint.value }}</p>
        <ToolPermission v-if="!agyDesktop && permission" :key="epoch+':'+current?.id+':'+current?.runId+':'+permission.id" :request="permission"
          :agent="names[name]" :remote="remote" :disabled="unavailable || !!syncing || !!pendingStop" @decide="decidePermission" />
        <p v-if="error" role="alert">{{ error }}<button class="phone-more" v-if="current" type="button" :disabled="unavailable" @click="enter(current.id)">重新核对</button><button class="phone-more" v-else @click="openList"><ChevronLeft :size="16"/>返回列表</button></p>
        <p v-else-if="pendingCheck && current" role="alert">{{ pendingCheck }}<button class="phone-more" type="button" :disabled="unavailable" @click="enter(current.id,false,true)">重新核对</button></p>
        <p v-else-if="syncing" role="status">{{ syncing }} 正在重新核对…</p>
        <p v-if="missingFiles" role="alert">未发送的附件已丢失，请重新选择。<button class="phone-more" type="button" :disabled="acting" @click="clearMissingFiles">仅保留正文</button></p>
        <p v-if="!hermesWaiting && current?.running&&!current.runId&&!pendingStop&&current.phase!=='正在停止'" role="status">仅跟踪，请在原端停止</p>
        <p v-if="current?.channel" role="status">{{ current.channel }} 会话仅供查看，请在原渠道回复。</p>
        <p v-if="current && !current.channel && pendingSettings" role="status">
          {{ hermes?'下轮预选':'下轮使用' }} {{ settingsCaption }}
          <button type="button" class="phone-more" :disabled="acting" @click="settings.cancel(current.id)">取消预选</button>
        </p>
        <p v-if="modelMismatch" role="status">请求模型 {{ modelMismatch.requested }}，实际生成模型 {{ modelMismatch.actual }}。</p>
        <p v-if="current && !writable" role="status">当前连接仅供查看，请直连原设备续聊。</p>
        <form v-if="current && !current.channel && writable" class="phone-composer workspace-composer" @submit.prevent="act('send'); dismissKeyboard($event)">
          <OwnerAttachments :key="epoch+':'+current.id" :draft="attached" :thread-id="current.id" :direct="canAttach" :disabled="acting || hermesWaiting">
            <textarea ref="textarea" :value="draft" v-on="sendKeys" @input="updateDraft(($event.target as HTMLTextAreaElement).value)" :readonly="acting || hermesWaiting"
              :placeholder="question?'等待回答':hermesWaiting?'等待在 Hermes 中处理':'给 '+names[name]+' 发消息…'" aria-label="平台消息" rows="1" maxlength="60000"></textarea>
          </OwnerAttachments>
          <PlatformComposerTools ref="composerTools" :key="current.id" :info="current.info" :model="agyDesktop ? source : model || source" :running="current.running" :can-stop="!agyDesktop && !!current.runId"
            :model-options="agyDesktop ? undefined : current.modelOptions" :model-value="pendingSettings?.model??current.modelValue"
            :model-hint="modelHint" @explain-model="workspaceSettings?.open('providers')"
            :loading-settings="loadingSettings" :can-load-settings="settingsFailed" @load-settings="retrySettings"
            :effort-options="agyDesktop ? undefined : current.effortOptions" :effort-value="pendingSettings?.effort??current.effortValue"
            :model-disabled="hermesWaiting||unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck||current.stop==='unknown'"
            :stopping="!!pendingStop || current.phase==='正在停止'" :pending-stop="!!pendingStop" :sending="sending"
            :stop-disabled="unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck"
            :steer="!!steer.target.value && !hermesWaiting" :steer-disabled="steer.disabled.value"
            :steering="steer.submitting.value" @steer="steer.submit"
            :send-disabled="steer.warning.value||hermesWaiting||unavailable||!!error||!!syncing||!!pendingCheck||!canSend||current.stop==='unknown'"
            @stop="act('cancel')" @model="act('model', $event)" @effort="act('effort', $event)">
              <template v-if="desktopModels" #send-model="{disabled}">
                <AgySendModel :key="epoch+':'+current.id" :selected="sendModel" :options="desktopModelOptions"
                  :fallback="manualSendModel===''||(!automaticSendModel&&!desktopModelPending)"
                  :loading="loadingDesktopModels" :disabled="disabled" @select="manualSendModel=$event" @retry="loadDesktopModels" />
              </template>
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
.setting-feedback { overflow:hidden; text-overflow:ellipsis; color:var(--ink); }
.external-main footer:has(.hermes-question) { max-height: calc(100% - 54px); overflow-y: auto; }
.ext-timeline { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.sending-file { overflow-wrap:anywhere; }
.external .ext-older { color:var(--green); font-size:13px; }
.ext-history { text-align:center; margin-bottom:12px; }
.external p { color: var(--muted); font-size: 13px; line-height: 1.6; }
.hermes-task { display: flex; align-items: center; flex-wrap: wrap; column-gap: 8px; }
.hermes-task p { flex: 1 1 180px; margin: 0; overflow-wrap: anywhere; }
.hermes-task button { color: var(--ink); background: var(--control); }
.hermes-task button:hover { background: var(--control-hover); }
.external .ext-help { font-size: 12px; margin: 0 4px 14px; }
.ext-transcript { max-width: 780px; margin: auto; padding: 20px 17px; }
.ext-timeline { overflow-anchor: none; }
.handoff-actions {
  display:flex; flex-wrap:wrap; align-items:center; gap:0 6px; margin-top:10px;
  color:var(--muted); font-size:13px;
}
.handoff-actions span { padding:0 9px; }
.handoff-return {
  display:flex; align-items:center; gap:6px; padding:0 9px;
  min-height:36px; border:0; border-radius:8px; background:transparent; color:var(--muted); font-size:13px;
}
.handoff-return:enabled:hover { color:var(--ink); background:var(--control-hover); }
.handoff-return:disabled { opacity:.55; }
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
<style scoped src="./externalWorkspace.css"></style>
