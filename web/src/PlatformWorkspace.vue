<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Menu, ArrowUp, ArrowDown, Square, SquarePen, RefreshCw, ChevronLeft, ChevronDown, X, LoaderCircle, Unplug, Folder, CircleUserRound, Box } from 'lucide-vue-next'
import PlatformMenu from './PlatformMenu.vue'
import DeviceList from './DeviceList.vue'
import CombinedThreads from './CombinedThreads.vue'
import { deviceKey } from './devices'
const devices=inject(deviceKey)
const combined=computed(()=>devices?.autoShared.value&&(devices.all.value||devices.filter.value==='all'))
const emit=defineEmits<{'agent-started':[]}>()
import OwnerAttachments from './OwnerAttachments.vue'
import PlatformSentDiff from './PlatformSentDiff.vue'
import { useSentDiffs } from './useSentDiffs'
import { useOwnerAttachments } from './useOwnerAttachments'
import { composerKeys } from './composer'
import QuickSwitch from './QuickSwitch.vue'
import { activate, takeVisitTarget, visit } from './recent'
import { beforeWebUpdate, type WorkspaceResume } from './updates'
import { type External, names, localGet, localSet } from './platform'
import MessageBody from './MessageBody.vue'
import CopyAnswer from './CopyAnswer.vue'
import HermesReport, { hermesNotice } from './HermesReport.vue'
import { useImmersiveConversation } from './immersive'
import PlatformPanels, { type Capabilities, type SessionInfo, type ProjectRequest } from './PlatformPanels.vue'

type Row = {channel?:string; id:string; title:string; project:string; projectKey?:string; updatedAt?:number; running:boolean; pinned?:boolean; unreadReply?:string}
type Message = {role:'user'|'answer'|'tool';text:string}
type Page = {id:string; messages:Message[]; partial:boolean; historyCursor?:string}
type Detail = Row & Page & {revision:number; info?:SessionInfo
  tools:number; phase:string; notice:string; stop?:string; runId?:string; desktop?:boolean; attachments?:boolean
  activity?: {name:string;state:string}[] }
const props = defineProps<{startNew?:boolean;name:External;scope:string;remote?:boolean;resume?:WorkspaceResume;api:(path:string,body?:Record<string,unknown>)=>Promise<any>}>()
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
const canChooseProject = computed(()=>capabilities.value?.projects===true)
const panel = ref<'projects'|'account'>()
const source = computed(()=>names[props.name]+' · '+(capabilities.value?.transport==='gateway' ||
  (!capabilities.value?.transport&&desktop.value) ? '桌面网关' : 'ACP'))
const current = ref<Detail>()
const model = computed(()=>[current.value?.info?.model,current.value?.info?.provider]
  .filter(value=>typeof value==='string'&&value.trim()).join(' · '))
const runningCount = computed(()=>list.value.filter(r=>r.running).length)
const dates = new Intl.DateTimeFormat('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
function localDate(seconds?:number){
  const date = new Date((seconds ?? 0)*1000)
  return seconds && Number.isFinite(date.getTime()) ? dates.format(date) : ''
}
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
const orderedRows = computed(()=>[...list.value].sort((a,b)=>priority(b)-priority(a)))
const groups = computed(()=>{
  const rows = orderedRows.value
  const top = {key:'',label:'',suffix:'',rows,hidden:0}
  if(props.name!=='deepseek'&&!rows.some(row=>row.projectKey))return [top]
  top.rows=rows.filter(row=>priority(row)>0)
  const projects = new Map<string,Row[]>()
  for(const row of rows){
    if(priority(row)>0)continue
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
const epoch = ref('')
const sentDiffs = useSentDiffs(epoch)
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
const chrome = useImmersiveConversation({active:computed(()=>small.value && !drawer.value && !!current.value),
  blocked:computed(()=>drawer.value),timeline,header,footer})
const { immersive } = chrome
const reconnecting = ref(false)
const unavailable = computed(()=>acting.value || connecting.value || reconnecting.value || history.value.loading || !epoch.value)
let gone = false, serial = 0, timer = 0, frame = 0
let nextList = 0, nextRead = 0, failures = 0, forceRefresh = false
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
  const delay=failures ? Math.min(10000,500*2**failures) : current.value?.running ? 240 : 2700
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
  const reconnect=await request
  reading=undefined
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
  if(unavailable.value||(projectKey&&!canChooseProject.value))return
  remember()
  const n=++serial
  acting.value=true
  error.value=''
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
async function act(action:'send'|'cancel'){
  const view=current.value
  if(!view||view.channel||unavailable.value||error.value||syncing.value||pendingCheck.value)return
  if(action==='send'&&(!canSend.value||view.running||view.stop==='unknown'))return
  if(action==='cancel'&&(!view.running||!view.runId||pendingStop.value))return
  acting.value=true
  sending.value=action==='send'
  const connection=epoch.value
  try{
    await reading?.catch(()=>{})
    if(gone)return
    const target=current.value
    if(reconnecting.value||syncing.value||forceRefresh||pendingCheck.value||connection!==epoch.value||
       target?.id!==view.id||target.running!==view.running||target.runId!==view.runId||
       (action==='send'&&(!canSend.value||target.stop==='unknown'))){
      forceRefresh=true
      if(!pendingCheck.value)syncing.value='已暂停本次操作，正在核对会话。'
      return
    }
    if(sending.value)void nextTick(follow)
    else pendingStop.value=view.runId!
    const submitted=action==='send'&&canAttach.value?files.value:[]
    const text=draft.value
    const result=await props.api(base+'/'+view.id,{epoch:connection,action,revision:target.revision,
      runId:view.runId,text:action==='send'?text:undefined,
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
      if(submitted.length)sentDiffs.remember(connection,target,result,text,submitted)
      updateDraft('')
      attached.value.clear()
      await nextTick(follow)
    }
  }catch(e){
    if(!gone){
      showError(e)
      if(action==='cancel')requireCheck(view.id,error.value+' 停止结果待核对。')
      else if(!error.value.includes('未发送'))requireCheck(view.id,error.value+' 发送结果待核对，草稿已保留。')
      forceRefresh=true
    }
  }finally{
    sending.value=false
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
  <div class="external" :style="height ? {height:height+'px'} : undefined" :class="{ reading: immersive, sending }" @pointerdown.capture="chrome.onPointerDown"
    @focusin="chrome.onFocus" @focusout="chrome.onBlur" @compositionstart="chrome.onCompositionStart"
    @compositionend="chrome.onCompositionEnd">
    <aside v-show="!small || (drawer && !openingInitial)" :inert="openingInitial" class="external-side">
      <div v-if="devices?.autoShared.value" class="external-bar">
        <strong>会话</strong><button v-if="small && current" type="button" aria-label="返回会话" @click="back"><X :size="19"/></button>
      </div>
      <div v-if="devices?.autoShared.value" class="phone-switches">
        <DeviceList :disabled="acting"/><PlatformMenu compact :disabled="acting"/>
      </div>
      <div v-else class="external-bar"><PlatformMenu :disabled="acting" />
        <button v-if="small && current" type="button" aria-label="返回会话" @click="back"><X :size="19"/></button>
      </div>
      <CombinedThreads v-if="combined" :scope="scope" :selected="current?.id" :disabled="acting||connecting" @open="r=>enterOpened(r.id)" />
      <template v-else>
      <div class="ext-actions">
        <button class="ext-new" :disabled="unavailable" @click="enterOpened()"><SquarePen :size="17"/>新建会话</button>
        <button v-if="canChooseProject" class="ext-new" :disabled="unavailable" aria-haspopup="dialog"
          @click="panel='projects'"><Folder :size="17"/>选择项目</button>
      </div>
      <div class="external-bar"><strong>{{ desktop?'桌面会话 · '+list.length:'会话' }}</strong>
        <small v-if="runningCount" class="live-count">{{ runningCount }} 条执行中</small>
        <button aria-label="刷新会话" :disabled="connecting||acting" @click="connect()"><RefreshCw :size="16"/></button>
      </div>
      <p v-if="!desktop" class="ext-help">{{ name==='deepseek'?'仅列出可恢复的会话。':fallback?'桌面网关暂不可用，目前只显示 ACP 会话。断开再连接可重新检测。':'这里显示当前配置下的 ACP 会话。' }}</p>
      <nav aria-label="平台会话">
        <p v-if="connecting" role="status"><LoaderCircle class="spinning" :size="16"/> 正在连接 {{ names[name] }}</p>
        <p v-else-if="error" role="alert">{{ error }}</p>
        <p v-else-if="syncing" role="status">{{ syncing }} 正在重新核对…</p>
        <p v-else-if="stopped">已断开，刷新列表可重新连接。</p>
        <p v-else-if="!list.length">暂无可恢复会话，可新建会话。</p>
        <section v-for="group in groups" :key="group.key">
          <button v-if="group.key" type="button" class="ext-project" :aria-expanded="!collapsed.has(group.key)"
            @click="toggle(collapsed,group.key)">
            <ChevronDown :size="15"/><strong :title="group.label">{{ group.label }}</strong>
            <small v-if="group.suffix">{{ group.suffix }}</small><small>{{ group.rows.length+group.hidden }}</small>
          </button>
          <button v-for="row in group.rows" :key="row.id" :aria-current="current?.id===row.id?'true':undefined"
            :disabled="unavailable" class="ext-row" @click="enterOpened(row.id)">
            <strong :title="row.title">
              <LoaderCircle v-if="row.running" class="spinning" :size="15" aria-hidden="true"/>
              <span v-else-if="row.unreadReply" class="unread-dot" role="img" aria-label="未读回复"></span>
              {{ row.title || '未命名会话' }}
            </strong>
            <small v-if="row.running || row.pinned || row.updatedAt || (!group.key && row.project)">
              <span v-if="row.running" class="running-dot">执行中</span>
              <span v-if="row.pinned">已置顶</span>
              <span v-if="!group.key && row.project" class="ext-row-project" :title="row.project">{{ row.project }}</span>
              <time v-if="row.updatedAt">{{ localDate(row.updatedAt) }}</time>
            </small>
          </button>
          <button v-if="group.hidden && !collapsed.has(group.key)" type="button" class="ext-more"
            @click="expanded.add(group.key)">展开更多（{{ group.hidden }}）</button>
        </section>
        <button v-if="more && epoch" :disabled="unavailable" @click="connect(true)">更多会话</button>
      </nav>
      </template>
      <div class="external-bar">
        <QuickSwitch v-if="!small || drawer" :items="orderedRows" :current="current?.id||''"
          :ready="!!epoch" :disabled="acting" @select="enterOpened" />
        <button v-if="epoch" class="ext-disconnect" :disabled="unavailable || (!desktop&&list.some(row=>row.running))" @click="disconnect"><Unplug :size="15"/>断开平台连接</button>
      </div>
      <button v-if="epoch" class="ext-account" aria-haspopup="dialog" :disabled="unavailable"
        @click="panel='account'"><CircleUserRound :size="18"/>账号与用量</button>
    </aside>
    <PlatformPanels v-if="epoch" :key="epoch" :panel="panel" :platform="names[name]" :source="source"
      :account="capabilities?.account" :session="current" :disabled="unavailable" :request="projectRequest"
      @close="closePanel" @start="key=>enterOpened(undefined,key)" />
    <main v-show="openingInitial || !small || !drawer" class="external-main" :aria-label="names[name]">
      <header ref="header" :inert="immersive" class="external-bar">
        <button v-if="small" :disabled="openingInitial" aria-label="会话列表" @click="openList"><Menu :size="20"/></button>
        <strong v-if="!history.reset">{{ names[name] }}</strong>
        <div v-else class="ext-reset" role="status">
          历史已更新
          <button v-if="history.cursor" type="button" :disabled="unavailable || history.loading" @click="loadOlder">
            {{ history.loading ? '正在加载…' : '重新加载早期消息' }}
          </button>
        </div>
        <button v-if="!latest" aria-label="最新消息" @click="follow"><ArrowDown :size="17"/></button>
        <button aria-label="刷新正文" :disabled="unavailable" @click="refresh(true)"><RefreshCw :size="16"/></button>
      </header>
      <div ref="timeline" class="ext-timeline" @scroll.passive="onScroll"
        @touchstart.passive="chrome.onTouchStart" @touchmove.passive="chrome.onTouchMove"
        @touchend.passive="chrome.onTouchEnd" @touchcancel.passive="chrome.onTouchCancel"
        @wheel.passive="chrome.onWheel" @click="chrome.onTimelineClick">
        <div class="ext-transcript">
          <p v-if="openingInitial && !current" role="status"><LoaderCircle class="spinning" :size="18"/> 正在打开会话…</p>
          <p v-else-if="!current">请选择或新建会话。</p>
          <template v-else>
            <p v-if="current.partial || history.partial" class="ext-help">部分历史消息缺失或已截断。</p>
            <div v-if="name==='hermes' && history.cursor" class="ext-history">
              <button type="button" class="ext-older" :disabled="unavailable || history.loading" @click="loadOlder">
                {{ history.loading ? '正在加载…' : '加载更早消息' }}
              </button>
              <p v-if="history.error" role="alert">{{ history.error }}</p>
            </div>
            <p v-if="!transcript.length && !current.partial && !history.cursor && !sending">可以发送第一条消息了。</p>
            <article v-for="m in transcript" :key="current.id+':'+m.index" class="phone-message" :data-index="m.index"
              :class="'phone-message--'+(m.notice?'notice':m.role)" :aria-label="m.notice || (m.role==='user'?'你':names[name])">
              <details v-if="m.role==='tool'" class="ext-tools">
                <summary>工具调用 · {{ m.tools.length }} 次</summary>
                <p v-for="(text,i) in m.tools" :key="i">{{ text }}</p>
              </details>
              <HermesReport v-else-if="m.notice" :text="m.text" :label="m.notice" v-slot="{body}">
                <MessageBody :text="body" />
              </HermesReport>
              <MessageBody v-else :text="m.text" :compact="m.role==='user' && name!=='hermes'" :class="{'phone-user-bubble':m.role==='user'}" />
              <PlatformSentDiff v-for="(file,i) in sentDiffs.lookup(current.id,m.index,m.text)" :key="i" :file="file" />
              <CopyAnswer v-if="m.role==='answer' && m.text" :text="m.text" />
            </article>
            <article v-if="sending" class="phone-message phone-message--user" aria-label="你">
              <MessageBody v-if="draft.trim()" :text="draft" :compact="name!=='hermes'" class="phone-user-bubble" />
              <p v-for="(file,i) in files" :key="i" class="sending-file">{{ file.name }}</p>
            </article>
            <div v-if="current.running" class="progress" role="status">
              <div class="phase"><LoaderCircle class="spinning" :size="15"/>{{ current.phase || '执行中' }}<span v-if="current.tools">工具调用 {{ current.tools }} 次</span></div>
              <div v-for="(tool,i) in current.activity?.slice(-4)" :key="i" class="tool">
                {{ tool.name }}<span>{{ tool.state==='running'?'执行中':tool.state==='failed'?'未成功':'已完成' }}</span>
              </div>
            </div>
            <p v-else-if="current.stop==='cancelled'">已停止</p>
            <p v-if="current.notice" role="status">{{ current.notice }}</p>
          </template>
        </div>
      </div>
      <footer ref="footer" :inert="immersive">
        <p v-if="error" role="alert">{{ error }}<button v-if="current" type="button" :disabled="unavailable" @click="enter(current.id)">重新核对</button><button v-else @click="openList"><ChevronLeft :size="16"/>返回列表</button></p>
        <p v-else-if="pendingCheck && current" role="alert">{{ pendingCheck }}<button type="button" :disabled="unavailable" @click="enter(current.id,false,true)">重新核对</button></p>
        <p v-else-if="syncing" role="status">{{ syncing }} 正在重新核对…</p>
        <p v-if="missingFiles" role="alert">未发送的附件已丢失，请重新选择。<button type="button" :disabled="acting" @click="clearMissingFiles">仅保留正文</button></p>
        <p v-if="current?.running&&!current.runId&&!pendingStop&&current.phase!=='正在停止'" role="status">仅跟踪，请在原端停止</p>
        <p v-if="current?.channel" role="status">{{ current.channel }} 会话仅供查看，请在原渠道回复。</p>
        <form v-else-if="current" :class="small?'phone-composer':'composer workspace-composer'" @submit.prevent="act('send')">
          <OwnerAttachments :key="epoch+':'+current.id" :draft="attached" :thread-id="current.id" :direct="canAttach" :disabled="acting">
            <textarea ref="textarea" :value="draft" v-on="sendKeys" @input="updateDraft(($event.target as HTMLTextAreaElement).value)" :readonly="acting"
              :placeholder="'给 '+names[name]+' 发消息…'" aria-label="平台消息" rows="1" maxlength="60000"></textarea>
            <div class="ext-input-tools">
              <QuickSwitch v-if="small && !drawer" :items="orderedRows" :current="current.id"
                :ready="!!epoch" :disabled="unavailable" @select="enterOpened" />
              <span v-if="small" class="model-summary"><span>{{ model || source }}</span></span>
              <button v-if="current.running&&current.runId" class="send-button" type="button" :disabled="unavailable||!!pendingStop||!!error||!!syncing||!!pendingCheck"
                :aria-label="pendingStop?'正在停止':'停止当前轮次'" @click="act('cancel')">
                <LoaderCircle v-if="pendingStop" class="spinning" :size="16"/><Square v-else :size="16"/>
              </button>
              <span v-else-if="current.running" class="watching">{{ pendingStop||current.phase==='正在停止'?'正在停止':'仅跟踪' }}</span>
              <button v-else class="send-button" type="submit" :disabled="unavailable||!!error||!!syncing||!!pendingCheck||!canSend||current.stop==='unknown'"
                aria-label="发送"><LoaderCircle v-if="sending" class="spinning" :size="19"/><ArrowUp v-else :size="17"/></button>
            </div>
          </OwnerAttachments>
        </form>
        <div v-if="current && !small" class="composer-caption">
          <span v-if="model" class="model-summary"><Box :size="15" aria-hidden="true"/><span>{{ model }}</span></span>
          <span class="composer-state">{{ source }}</span>
        </div>
      </footer>
    </main>
  </div>
</template>

<style scoped>
.external { height: 100dvh; display: grid; grid-template-columns: clamp(260px,26vw,330px) minmax(0,1fr); color: var(--ink); background: var(--base); }
.external-side, .external-main { min-height: 0; min-width: 0; display: flex; flex-direction: column; }
.external-side .phone-switches { flex:none; }
.external-side { padding: max(10px,env(safe-area-inset-top)) 12px max(12px,env(safe-area-inset-bottom)); background: var(--surface); border-right: 1px solid var(--line); }
.external-bar { display: flex; align-items: center; gap: 8px; min-height: 48px; font-size: 14px; }
.external-bar strong,.external-bar :deep(.platform-menu) { flex: 1; min-width: 0; margin-inline: 0; }
.external button:not(:where(form button)) { border: 0; background: transparent; min-height: 42px; padding: 7px 11px; border-radius: 12px; color: inherit; display: inline-flex; align-items: center; justify-content: center; gap: 7px; font-size: 14px; }
.external button:disabled { opacity: .5; }
.external.sending button:disabled:not([type=submit]) { opacity: 1; }
.ext-actions { display:flex; gap:6px; }
.external .ext-new { flex:1; padding-inline:5px; border: 1px solid var(--line); background: var(--raised); }
.external .ext-account { justify-content:flex-start; color:var(--green); }
.external nav, .ext-timeline { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.external .ext-row { width: 100%; align-items: flex-start; gap: 4px; flex-direction: column; text-align: left; padding-block: 11px; }
.ext-row > * { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ext-row strong svg,.unread-dot { display:inline-block; vertical-align:middle; margin-right:5px; color:var(--green); }
.unread-dot { width:8px; height:8px; border-radius:50%; background:var(--green); }
.sending-file { overflow-wrap:anywhere; }
.ext-row small { display:flex; align-items:center; gap:6px; font-size:12px; }
.ext-row small > * { flex-shrink:0; }
.ext-row .ext-row-project { flex-shrink:1; overflow:hidden; text-overflow:ellipsis; }
.ext-row[aria-current] { background: var(--control-active); }
.external .ext-project { width:100%; justify-content:flex-start; text-align:left; }
.ext-project strong { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ext-project[aria-expanded="false"] svg { transform:rotate(-90deg); }
.external .ext-more,.external .ext-older { color:var(--green); font-size:13px; }
.ext-history { text-align:center; margin-bottom:12px; }
.ext-reset { display:flex; flex:1; align-items:center; gap:4px; font-size:12px; color:var(--muted); }
.ext-reset button { font-size:12px; padding-inline:4px; color:var(--green); }
.ext-tools { border:1px solid var(--line); border-radius:13px; padding-inline:12px; font-size:13px; }
.ext-tools summary { cursor:pointer; color:var(--muted); padding-block:12px; }
.ext-tools p { white-space:pre-wrap; overflow-wrap:anywhere; }
.external .live-count,.running-dot,.phase { color:var(--green); font-weight:600; }
.progress { padding:10px 13px; background:var(--surface); border-radius:14px; font-size:13px; }
.phase,.tool { display:flex; align-items:center; gap:8px; line-height:1.9; }
.phase span,.tool span { margin-left:auto; }
.tool,.watching { color:var(--muted); font-size:12px; }
@media (width > 700px) {
  .progress { font-size:15px; }
  .progress .tool { font-size:14px; }
}
.watching { white-space:nowrap; padding:10px 8px; }
.external p, .external small, .external .ext-disconnect { color: var(--muted); font-size: 13px; line-height: 1.6; }
.external .ext-help { font-size: 12px; margin: 0 4px 14px; }
.external-main { position: relative; }
.external-main header,.external-main footer { padding: 5px 12px; background: var(--base); z-index: 1; }
.external-main header { border-bottom: 1px solid var(--line); padding-top: calc(5px + env(safe-area-inset-top)); }
.external-main footer { padding-bottom: max(12px,env(safe-area-inset-bottom)); }
.ext-transcript { max-width: 780px; margin: auto; padding: 20px 17px; }
.ext-timeline { overflow-anchor: none; }
.external form, .external .composer-caption { max-width:760px; margin-inline:auto; }
.external form :deep(.owner-input) { align-items:center; gap:5px; }
.external form :deep(.attachment-toggle), .external form .send-button {
  position:relative; width:32px; height:32px; padding:0; margin:0; border-radius:9px; flex:0 0 32px;
}
.external form .send-button:disabled { opacity:1; }
.external form .send-button::after { content:""; position:absolute; inset:-6px -4px; }
.external form textarea {
  flex:1 1 0; min-width:0; min-height:44px; max-height:136px; padding:11px 6px;
  font-size:16px; line-height:22px; field-sizing:content; overflow-y:auto; outline:none;
}
.ext-input-tools { display:contents; }
.external .model-summary { min-width:0; }
.external .model-summary span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.external .composer-caption { margin-top:8px; }
@media (width > 700px) {
  .ext-transcript { padding-block:16px 9px; }
  .ext-transcript > :is(.phone-message,.ext-history,p) { margin-block:0; }
  .ext-transcript > * + .phone-message { margin-top:12px; }
  .ext-transcript > * + .phone-message--user { margin-top:16px; }
  .ext-transcript > * + :is(.phone-message--tool,.progress,p) { margin-top:8px; }
  .ext-transcript :deep(.markdown > :first-child) { margin-top:0; }
  .ext-transcript :deep(.markdown > :last-child) { margin-bottom:0; }
  .ext-tools p, .ext-history p, .external-main footer > p { margin-block:0 6px; }
}
@media(max-width:700px){
  .external form :deep(.owner-input) { flex-wrap:wrap; row-gap:0; }
  .external form textarea { min-height:46px; max-height:max(46px,21dvh); padding-block:12px; }
  .ext-input-tools { display:flex; align-items:center; flex:0 0 100%; gap:4px; min-width:0; }
  .ext-input-tools .model-summary { flex:1; }
  .ext-input-tools .send-button { margin-inline-start:auto; }

  .external { grid-template-columns: minmax(0,1fr); }
  .external-side,.external-main { grid-area: 1 / 1; }
  .external-main header,.external-main footer { position: absolute; inset-inline: 0; transition: opacity 150ms, transform 170ms; }
  .external-main header { top: 0; }
  .external-main footer { bottom: 0; }
  .ext-transcript { padding-block: calc(18px + var(--conversation-top-inset,0px)) calc(18px + var(--conversation-bottom-inset,0px)); }
  .reading header, .reading footer { opacity: 0; pointer-events: none; }
  .reading header { transform: translateY(-100%); }
  .reading footer { transform: translateY(100%); }
}
</style>
