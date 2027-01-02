<script setup lang="ts">
import JumpToLatest from '../../../web/src/JumpToLatest.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Menu, SquarePen, RefreshCw, ChevronLeft, X, LoaderCircle, Unplug, Folder, PanelLeft } from 'lucide-vue-next'
import WorkspaceHeading from '../../../web/src/WorkspaceHeading.vue'
import PlatformThreadList from '../../../web/src/PlatformThreadList.vue'
import HermesSessionSearch, { matchingSessions } from '../../../web/src/HermesSessionSearch.vue'
import HermesChildren from '../../../web/src/HermesChildren.vue'
import WorkspaceSettings from '../../../web/src/WorkspaceSettings.vue'
import PinButton from '../../../web/src/PinButton.vue'
import { usePlatformPins } from '../../../web/src/platformPins'
import PlatformComposerTools from '../../../web/src/PlatformComposerTools.vue'
import { usePlatformSettings, usePreviewSettings, type Setting, type PlatformSettings } from '../../../web/src/platformSettings'
import ConnectionView from './ConnectionView.vue'
import PlatformMenu from './PlatformMenu.vue'
import OwnerAttachments from './OwnerAttachments.vue'
import AnswerActions from '../../../web/src/AnswerActions.vue'
import PlatformSentDiff from '../../../web/src/PlatformSentDiff.vue'
import PictureGallery from '../../../web/src/PictureGallery.vue'
import PictureTile from '../../../web/src/PictureTile.vue'
import '../../../web/src/pictureGrid.css'
import { useSentDiffs } from '../../../web/src/useSentDiffs'
import { useOwnerAttachments } from './useOwnerAttachments'
import { composerKeys } from './composer'
import { dismissKeyboard } from '../../../web/src/composer'
import QuickSwitch from './QuickSwitch.vue'
import { activate } from './recent'
import { type External, names, localGet, localSet } from './platform'
import MessageBody from './MessageBody.vue'
import FilePreview from '../../../web/src/FilePreview.vue'
import { useFilePreview } from '../../../web/src/useFilePreview'
import FloatingLinkPreview from '../../../web/src/FloatingLinkPreview.vue'
import { parseMessage } from './markdown'
import { platformSuggestion } from '../../../web/src/platformSuggestion'
import PlatformSteps from '../../../web/src/PlatformSteps.vue'
import ToolPermission from '../../../web/src/ToolPermission.vue'
import HermesReport, { hermesNotice } from '../../../web/src/HermesReport.vue'
import HermesQuestion, { type Question } from '../../../web/src/HermesQuestion.vue'
import { hermesPathHint, type HermesStatus, type FallbackReason } from '../../../web/src/hermesStatus'
import { historyMark, parseHistoryMark, restoreHistory } from '../../../web/src/hermesHistory'
import { useImmersiveConversation } from './immersive'
import HermesReceipt from '../../../web/src/HermesReceipt.vue'
import HermesImageArchive from '../../../web/src/HermesImageArchive.vue'
import { useHermesReceipts, type AttachmentReceipt } from '../../../web/src/hermesReceipts'
import { useHermesSteer } from '../../../web/src/hermesSteer'
import { useHermesSettings, type HermesSettings } from '../../../web/src/hermesSettings'
import PlatformPanels, { type Capabilities, type SessionInfo, type ProjectRequest } from '../../../web/src/PlatformPanels.vue'

type Row = {channel?:string; id:string; title:string; project:string; projectKey?:string; updatedAt?:number; running:boolean; pinned?:boolean; unreadReply?:string}
type Message = {attachmentReceipt?:AttachmentReceipt;role:'user'|'answer'|'tool';text:string}
type Page = {id:string; messages:Message[]; partial:boolean; historyCursor?:string}
type Detail = {steerId?:string} & HermesSettings & PlatformSettings & HermesStatus & Row & Page & {revision:number; info?:SessionInfo
  question?: Question
  permission?: {id:string;title:string;allowLabel:string}
  tools:number; phase:string; notice:string; stop?:string; runId?:string; desktop?:boolean; attachments?:boolean
  activity?: {name:string;state:string}[] }
const props = defineProps<{name:External;scope:string;remote?:boolean;api:(path:string,body?:Record<string,unknown>)=>Promise<any>}>()
const emit = defineEmits<{ home: [] }>()
const base = '/platforms/' + props.name
let requested = activate(props.name, props.scope)
const prefix = 'tailagent:external:' + props.scope + ':' + props.name + ':'
const drawer = ref(true)
const list = ref<Row[]>([])
const more = ref(false)
const desktop = ref(false)
const fallback = ref(false)
const fallbackReason = ref<FallbackReason>()
const hermes = props.name==='hermes'
const capabilities = ref<Capabilities>()
const canChooseProject = computed(()=>capabilities.value?.projects===true)
function requestQuota(){
  return props.api(base,{action:'quota',epoch:epoch.value})
}
const panel = ref<'projects'|'account'>()
const source = computed(()=>names[props.name]+' · '+(capabilities.value?.transport==='gateway' ||
  (!capabilities.value?.transport&&desktop.value) ? '桌面网关' : 'ACP'))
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
  if (current.value?.channel || !epoch.value) return
  return { threadId: current.value?.id, platform: props.name, epoch: epoch.value, base: '/api' }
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
  (current.value.modelOptions?.length??0)>(current.value.modelValue?1:0))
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
  if(sessionQuery.value.trim()){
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
  if(!hermes||props.remote||!desktop.value||view?.channel||view?.waitKind!=='clarify')return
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
const canAttach = computed(()=>!!current.value?.attachments&&!props.remote)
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
const canSend = computed(()=>!missingFiles.value&&!attached.value.state.preparing && (!files.value.length||canAttach.value)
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
  if(hermesWaiting.value||unavailable.value||error.value||syncing.value||pendingCheck.value||pendingStop.value)return
  return platformSuggestion(current.value,transcript.value.at(-1),parseMessage)
})
let gone = false, serial = 0, timer = 0, frame = 0
let nextList = 0, nextRead = 0, failures = 0, forceRefresh = false
const polling=ref(false)
const {loading:loadingSettings,failed:settingsFailed,retry:retrySettings}=usePreviewSettings<Detail>(current,epoch,
  ()=>!hermesWaiting.value&&!gone&&!polling.value&&!unavailable.value&&!error.value&&!syncing.value&&!pendingCheck.value&&
    !current.value?.channel&&!(small.value&&drawer.value),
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
  direct:()=>hermes&&!props.remote&&desktop.value,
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
const marks = new Map<string,Promise<void>>()
let lastMark:{view:Detail; messages:Message[]; index:number; dy:number}|undefined
let markTimer=0
function remember(){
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
  const runningDelay=props.name==='antigravity'&&capabilities.value?.liveUpdates===true ? 16 : 240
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
async function enter(id?:string,keepDrawer=false,rechecking=false,projectKey?:string){
  if(unavailable.value||(projectKey&&!canChooseProject.value))return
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
function applyList(result:{rows:Row[];more:boolean;desktop?:boolean;fallback?:boolean;fallbackReason?:FallbackReason;capabilities?:Capabilities;imageArchive?:boolean}){
  imageArchive.value=result.imageArchive===true
  capabilities.value=result.capabilities
  if(!canChooseProject.value&&panel.value==='projects')closePanel()
  list.value=result.rows
  more.value=result.more
  desktop.value=!!result.desktop
  fallback.value=!!result.fallback
  fallbackReason.value=result.fallbackReason
  if(props.name==='deepseek'&&current.value&&!more.value&&!list.value.some(row=>row.id===current.value?.id)){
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
  const target=requested || (hermes ? current.value?.id || localGet(prefix+'last') : '')
  // A manual refresh must still fetch the latest catalog from the gateway.
  const lookup=hermes ? (initial||quiet||!epoch.value) && /^[A-Za-z0-9_-]{43}$/.test(target) : !!target
  const keepDrawer=!!epoch.value&&small.value&&drawer.value
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    const result=await read(base,{action:next?'more':'connect',epoch:epoch.value,
      ...(initial?{reuse:true}:{}),...(quiet?{recover:true}:{}),...(!next&&lookup?{target}:{})})
    if(gone||n!==serial||(hermes&&navigator.onLine===false))return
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
    if(!gone&&n===serial){
      syncing.value=e instanceof Error?e.message:'暂时无法连接，请重试。'
      failures++
    }
  }finally{
    connecting.value=false
    schedule()
  }
  if(restoreId&&!gone&&n===serial)await enter(restoreId,!next&&keepDrawer)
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
  if(!view||view.channel||unavailable.value||error.value||syncing.value||pendingCheck.value)return
  if(hermesWaiting.value&&action!=='cancel')return
  const reply=action==='send'?value:undefined
  const fromDraft=action==='send'&&reply===undefined
  if(action==='send'&&(steer.warning.value||view.running||view.stop==='unknown'||(fromDraft&&!canSend.value)))return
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
    if(gone)return
    let target=current.value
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
      if(gone||hermesWaiting.value||pendingCheck.value||syncing.value||forceRefresh||(fromDraft&&!canSend.value))return
    }
    if(sending.value)void nextTick(follow)
    else if(action==='cancel')pendingStop.value=view.runId!
    const submitted=fromDraft&&canAttach.value?files.value:[]
    const text=sendingText.value
    const result=await props.api(base+'/'+view.id,{epoch:connection,action,revision:target.revision,
      runId:view.runId,text:action==='send'?text:undefined,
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
  fitViewport()
  window.visualViewport?.addEventListener('resize',fitViewport)
  narrow.addEventListener('change',resize)
  window.addEventListener('pagehide',remember)
  document.addEventListener('visibilitychange',visibleAgain)
  void connect(false,false,true)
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
  <ConnectionView v-if="!epoch && !current && !stopped && (connecting || error)"
    :title="(connecting ? '正在连接 ' : '无法连接 ') + names[name]" :failed="!connecting"
    :message="connecting ? '' : error" @retry="connect()">
    <template #navigation><PlatformMenu @home="emit('home')"/></template>
    <template #help>请在电脑上检查 {{ names[name] }} 的服务状态和账号配置。</template>
  </ConnectionView>
  <div v-else class="external" :class="{collapsedSidebar:sidebarHidden&&!small,reading:immersive,sending}" :style="height ? {height:height+'px'} : undefined" @pointerdown.capture="chrome.onPointerDown"
    @focusin="chrome.onFocus" @focusout="chrome.onBlur" @compositionstart="chrome.onCompositionStart"
    @compositionend="chrome.onCompositionEnd">
    <aside v-show="!small && !sidebarHidden || small && drawer" class="external-side" aria-label="会话导航">
      <div class="workspace-nav-title">
        <PlatformMenu :disabled="acting" @home="emit('home')" />
        <button class="phone-icon" aria-label="刷新会话" :disabled="connecting||acting" @click="connect()"><RefreshCw :size="17"/></button>
        <button v-if="!small" class="phone-icon" aria-label="收起侧栏" @click="sidebarHidden=true"><PanelLeft :size="17"/></button>
        <button v-if="small && current" class="phone-icon" type="button" aria-label="返回会话" @click="back"><X :size="19"/></button>
      </div>
      <div class="ext-actions">
        <button class="ext-new phone-new-action" :disabled="unavailable" @click="enter()"><SquarePen :size="17"/>新建会话</button>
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
        <p v-else-if="!list.length">暂无可恢复会话，可新建会话。</p>
        <p v-else-if="sessionQuery.trim() && !groups[0]?.rows.length" role="status">已加载的会话中没有匹配结果。</p>
        <p v-if="pinError" role="status">{{ pinError }}</p>
        <template v-for="(group,index) in groups" :key="group.key || (index===0?'priority':'recent')">
          <div v-if="index && (!group.key || !groups[index-1].key)" class="ext-section navigation-heading">
            {{ group.key?'项目':'最近会话' }}
          </div>
          <PlatformThreadList :groups="[group]" :collapsed="collapsed" :selected="current?.id" :disabled="unavailable"
            :narrow="small" @pin="setPin(scope,name,$event,true)" @unpin="setPin(scope,name,$event,false)"
            @toggle="toggle(collapsed,$event)" @expand="expanded.add($event)" @select="enter" />
        </template>
        <button class="phone-more" v-if="more && epoch" :disabled="unavailable" @click="connect(true)">更多会话</button>
      </nav>
      <WorkspaceSettings ref="workspaceSettings" :name="name" :epoch="epoch" :api="api"
        :remote="!!props.remote" :desktop="desktop" :model="model || current?.modelOptions?.find(o=>o.value===current?.modelValue)?.label" :source="source" :model-hint="modelHint"
        :disabled="unavailable" :can-switch="canSwitchModel" @account="panel='account'" @model="openModelPicker">
        <template #advanced>
          <p v-if="name==='antigravity'" class="ext-help">这里只显示 CLI 会话。在电脑上运行 agy，输入 /resume，在 Other 中确认导入桌面会话后刷新。续聊只更新副本。</p>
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
      :request-quota="!remote&&name==='antigravity'&&capabilities?.quota===true ? requestQuota : undefined"
      :transport="capabilities?.transport" :model-hint="modelHint"
      :account="capabilities?.account" :session="current" :disabled="unavailable" :request="projectRequest"
      @close="closePanel" @start="key=>enter(undefined,false,false,key)" />
    <main v-show="!small || !drawer" class="external-main" :aria-label="names[name]">
      <header ref="header" :inert="immersive" class="phone-header">
        <button v-if="small" class="phone-icon" aria-label="会话列表" @click="openList"><Menu :size="20"/></button>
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
        <HermesChildren v-if="inspectSession" :key="epoch+inspectSession" :disabled="unavailable" :request="()=>inspect('subagents')" />
        <PinButton v-if="currentPin" :thread="currentPin" :busy="acting||connecting" :waiting="false"
          @toggle="row=>setPin(scope,name,row.id,!row.pinned)" />
        <QuickSwitch v-if="current" :items="orderedRows" :current="current.id" :storage="prefix+'quick'"
          :ready="!!epoch" :disabled="unavailable" @select="enter" />
        <button v-if="small" class="phone-icon" aria-label="新建会话" :disabled="unavailable" @click="enter()"><SquarePen :size="17"/></button>
        <button class="phone-icon" aria-label="刷新正文" :disabled="unavailable" @click="refresh(true)"><RefreshCw :size="16"/></button>
      </header>
      <div ref="timeline" class="ext-timeline" @scroll.passive="onScroll"
        @touchstart.passive="chrome.onTouchStart" @touchmove.passive="chrome.onTouchMove"
        @touchend.passive="chrome.onTouchEnd" @touchcancel.passive="chrome.onTouchCancel"
        @wheel.passive="chrome.onWheel" @click="chrome.onTimelineClick">
        <div class="ext-transcript shared-chat phone-turn">
          <p v-if="!current">请选择或新建会话。</p>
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
              <MessageBody v-else :text="m.text" :compact="m.role==='user' && name!=='hermes'" :class="{'phone-user-bubble':m.role==='user'}"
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
              <AnswerActions v-if="m.role==='answer' && m.text" :text="m.text" />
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
          </template>
        </div>
        <JumpToLatest :key="current?.id" :composer-visible="small && !immersive && !!current && !current.channel"
          :message="transcript.at(-1)?.index" @follow="follow" />
      </div>
      <footer class="phone-composer-wrap" ref="footer" :inert="immersive">
        <p v-if="small && current && hermesPath && !desktop" role="status">{{ hermesPath }}</p>
        <p v-if="hermes && current?.notice && hermesPath && !question && !answerFeedback" role="status">{{ current.notice }}</p>
        <HermesQuestion v-if="current && question" :key="JSON.stringify([epoch,current.id,question.id])"
          :question="question" :prefix="prefix" :session="current.id" :epoch="epoch" :base="base" :api="submitAnswer"
          :disabled="unavailable || !!error || !!syncing || !!pendingCheck || !!pendingStop" :on-settled="answerSettled" />
        <p v-else-if="answerFeedback" role="status">{{ answerFeedback }}</p>
        <p v-if="steer.warning.value" role="alert">
          补充结果待核对，草稿已保留。请先在 Hermes 确认，避免重复发送。
          <button type="button" class="phone-more" @click="steer.acknowledge">已核对</button>
        </p>
        <p v-else-if="steer.notice.value || steer.hint.value" role="status">{{ steer.notice.value || steer.hint.value }}</p>
        <ToolPermission v-if="permission" :key="epoch+':'+current?.id+':'+current?.runId+':'+permission.id" :request="permission"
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
        <form v-if="current && !current.channel" class="phone-composer workspace-composer" @submit.prevent="act('send'); dismissKeyboard($event)">
          <OwnerAttachments :key="epoch+':'+current.id" :draft="attached" :thread-id="current.id" :direct="canAttach" :disabled="acting || hermesWaiting">
            <textarea ref="textarea" :value="draft" v-on="sendKeys" @input="updateDraft(($event.target as HTMLTextAreaElement).value)" :readonly="acting || hermesWaiting"
              :placeholder="question?'等待回答':hermesWaiting?'等待在 Hermes 中处理':'给 '+names[name]+' 发消息…'" aria-label="平台消息" rows="1" maxlength="60000"></textarea>
          </OwnerAttachments>
          <PlatformComposerTools ref="composerTools" :key="current.id" :info="current.info" :model="model || source" :running="current.running" :can-stop="!!current.runId"
            :model-options="current.modelOptions" :model-value="pendingSettings?.model??current.modelValue"
            :model-hint="modelHint" @explain-model="workspaceSettings?.open('providers')"
            :loading-settings="loadingSettings" :can-load-settings="settingsFailed" @load-settings="retrySettings"
            :effort-options="current.effortOptions" :effort-value="pendingSettings?.effort??current.effortValue"
            :model-disabled="hermesWaiting||unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck||current.stop==='unknown'"
            :stopping="!!pendingStop || current.phase==='正在停止'" :pending-stop="!!pendingStop" :sending="sending"
            :stop-disabled="unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck"
            :steer="!!steer.target.value && !hermesWaiting" :steer-disabled="steer.disabled.value"
            :steering="steer.submitting.value" @steer="steer.submit"
            :send-disabled="steer.warning.value||hermesWaiting||unavailable||!!error||!!syncing||!!pendingCheck||!canSend||current.stop==='unknown'"
            @stop="act('cancel')" @model="act('model', $event)" @effort="act('effort', $event)">
          </PlatformComposerTools>
        </form>
        <div v-if="current?.channel && model && !small" class="composer-caption">{{ model }}</div>
      </footer>
      <FloatingLinkPreview v-if="current" :key="current.id" :source="timeline" :hidden="small && drawer" />
    </main>
  </div>
</template>

<style scoped src="../../../web/src/platformChrome.css"></style>
<style scoped>
.setting-feedback { overflow:hidden; text-overflow:ellipsis; color:var(--ink); }
.external-main footer:has(.hermes-question) { max-height: calc(100% - 54px); overflow-y: auto; }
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

<style scoped>
/* The companion has its own global theme. Match Codex only inside the session controls. */
.external { --workspace-sidebar: clamp(244px, 22vw, 292px); }
.external :is(.external-side, .phone-header, .phone-composer-wrap) {
  --ink: #202020; --muted: #696969; --phone-muted: var(--muted); --subtle: #727272;
  --green: #252525; --line: #e9e9e9; --surface: #f8f8f8; --edge: #dedede;
  --control: #f1f1f1; --control-hover: #ededed; --control-active: #e8e8e8;
  --accent: #202020; --on-accent: #fff; --lift: 0 3px 12px #00000008, 0 1px 3px #00000006;
  color: var(--ink);
}
[data-theme="dark"] .external :is(.external-side, .phone-header, .phone-composer-wrap) {
  --ink: #efefef; --muted: #aeaeae; --subtle: #a0a0a0; --green: #e5e5e5;
  --line: #353535; --surface: #181818; --raised: #2b2b2b; --edge: #454545;
  --control: #303030; --control-hover: #363636; --control-active: #383838;
  --accent: #f0f0f0; --on-accent: #191919;
}
.workspace-nav-title { display: flex; align-items: center; min-height: 54px; padding: 5px 10px 5px 18px; gap: 2px; }
.workspace-nav-title h2 { margin: 0; flex: 1; font-size: 15px; font-weight: 600; }
.ext-section.navigation-heading { margin: 12px 10px 5px; padding: 0; font-size: 12px; font-weight: 550; color: var(--muted); }
.external-side .phone-new-action:not(:hover) { background: transparent; }
.external-side .phone-new-action { color: var(--ink); font-weight: 550; border-radius: 9px; }
.external-side :deep(.phone-row) { margin-block: 1px; }
.external-side :deep(.phone-thread) { min-height: 50px; padding: 7px 4px 7px 8px; border-color: transparent; }
.external-side :deep(.phone-thread-copy) { gap: 2px; }
.external-side :deep(.phone-thread strong), .external-side :deep(.phone-folder-toggle strong) { font-size: 14px; line-height: 20px; font-weight: 520; }
.external-side :deep(.phone-unread) { flex: none; width: 8px; height: 8px; margin-inline: 4px; border-radius: 50%; background: var(--green); }
.external-side :deep(.phone-thread time) { font-variant-numeric: tabular-nums; }
.external .workspace-composer { position: relative; border-radius: 22px; }
.external .workspace-composer:focus-within { border-color: var(--subtle); }
.workspace-composer :deep(.attachment-toggle), .workspace-composer :deep(.phone-send) {
  position: relative; width: 32px; height: 32px; min-height: 32px; padding: 0;
}
.workspace-composer :deep(.attachment-toggle) { color: var(--muted); border-radius: 8px; }
.workspace-composer :deep(:is(.attachment-toggle, .phone-send)::after) { content: ""; position: absolute; inset: -6px -4px; }
</style>
<style scoped src="../../../web/src/externalWorkspace.css"></style>
