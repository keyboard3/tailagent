<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Menu, ArrowUp, ArrowDown, Square, SquarePen, RefreshCw, ChevronLeft, X, LoaderCircle, Unplug } from 'lucide-vue-next'
import PlatformMenu from './PlatformMenu.vue'
import { composerKeys } from './composer'
import QuickSwitch from './QuickSwitch.vue'
import { activate } from './recent'
import { type External, names, localGet, localSet } from './platform'
import MessageBody from './MessageBody.vue'
import HermesReport, { hermesNotice } from '../../../web/src/HermesReport.vue'
import { useImmersiveConversation } from './immersive'

type Row = {id:string; title:string; project:string; running:boolean; pinned?:boolean}
type Detail = Row & {revision:number; messages:{role:'user'|'answer';text:string}[]; partial:boolean
  tools:number; phase:string; notice:string; stop?:string; runId?:string; desktop?:boolean
  activity?: {name:string;state:string}[] }
const props = defineProps<{name:External;scope:string;api:(path:string,body?:Record<string,unknown>)=>Promise<any>}>()
const emit = defineEmits<{ home: [] }>()
const base = '/platforms/' + props.name
let requested = activate(props.name, props.scope)
const prefix = 'mobidesk:external:' + props.scope + ':' + props.name + ':'
const drawer = ref(true)
const list = ref<Row[]>([])
const more = ref(false)
const desktop = ref(false)
const fallback = ref(false)
const runningCount = computed(()=>list.value.filter(r=>r.running).length)
const current = ref<Detail>()
const transcript = computed(() => current.value?.messages.map(m => ({
  ...m, notice:props.name === 'hermes' ? hermesNotice(m.text) : ''
})))
const connecting = ref(false)
const acting = ref(false)
const sending = ref(false)
const sendKeys = composerKeys()
let reading: Promise<unknown> | undefined
const stopped = ref(false)
const error = ref('')
const epoch = ref('')
const draft = ref('')
const latest = ref(true)
const narrow = matchMedia('(max-width: 700px)')
const small = ref(narrow.matches)
const timeline = ref<HTMLElement>()
const header = ref<HTMLElement>()
const footer = ref<HTMLElement>()
const chrome = useImmersiveConversation({active:computed(()=>small.value && !drawer.value && !!current.value),
  blocked:computed(()=>drawer.value),timeline,header,footer})
const { immersive } = chrome
const unavailable = computed(()=>acting.value || connecting.value || !epoch.value)
let gone = false, serial = 0, timer = 0, listTimer = 0
const height = ref<number>()
function fitViewport(){height.value=window.visualViewport?.height}
function resize(){small.value=narrow.matches}
function showError(e:unknown){error.value=e instanceof Error?e.message:'暂时无法连接，请重试。'}
function updateDraft(value:string){
  draft.value=value
  if(current.value)localSet(prefix+'draft:'+current.value.id,value)
}
function remember(){
  const el=timeline.value
  if(!el?.clientHeight||!current.value||drawer.value&&small.value)return
  const top=el.getBoundingClientRect().top+(small.value&&!immersive.value?(header.value?.offsetHeight||0):0)
  const nodes=Array.from(el.querySelectorAll<HTMLElement>('[data-index]'))
  const first=nodes.find(n=>n.getBoundingClientRect().bottom>top)
  if(first)localSet(prefix+'pos:'+current.value.id,latest.value?'':JSON.stringify([first.dataset.index,first.getBoundingClientRect().top-top]))
}
function onScroll(){
  const el=timeline.value
  if(el)latest.value=el.scrollHeight-el.scrollTop-el.clientHeight<6
}
function follow(){
  const el=timeline.value
  if(el)el.scrollTop=el.scrollHeight
  latest.value=true
}
async function restore(){
  const id=current.value?.id
  await nextTick()
  if(gone||!timeline.value||current.value?.id!==id)return
  const el=timeline.value
  try{
    const [index,dy]=JSON.parse(localGet(prefix+'pos:'+id))
    const node=el.querySelector<HTMLElement>('[data-index="'+Number(index)+'"]')
    if(node&&Number.isFinite(dy)){
      el.scrollTop+=node.getBoundingClientRect().top-el.getBoundingClientRect().top-(small.value?(header.value?.offsetHeight||0):0)-dy
      onScroll()
      return
    }
  }catch{ /* New thread or stale bookmark. */ }
  follow()
}
function accept(view:Detail){
  current.value=view
  const {id,title,project,running,pinned}=view
  const i=list.value.findIndex(row=>row.id===id)
  if(i<0)list.value.unshift({id,title,project,running,pinned})
  else list.value[i]={id,title,project,running,pinned}
}
function schedule(){
  clearTimeout(timer)
  if(gone||error.value||document.hidden)return
  if(desktop.value&&drawer.value&&small.value)return
  if(current.value?.running||current.value?.desktop)timer=window.setTimeout(refresh,current.value.running?240:2700)
}
async function refresh(){
  if(!current.value||gone||document.hidden||unavailable.value)return
  const n=++serial
  const {id,revision}=current.value
  try{
    if(reading)return
    const request=props.api(base+'/'+id+'/'+revision)
    reading=request
    const view=await request.finally(()=>{ if(reading===request)reading=undefined })
    if(gone||n!==serial)return
    error.value=''
    if(!view.unchanged){
      const end=latest.value
      accept(view)
      if(end)await nextTick(follow)
    }
  }catch(e){if(!gone&&n===serial)showError(e)}
  finally{if(n===serial)schedule()}
}
async function enter(id?:string){
  if(unavailable.value)return
  remember()
  const n=++serial
  acting.value=true;error.value=''
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    const view=await props.api(id?base+'/'+id:base,{action:id?'open':'new',epoch:epoch.value})
    if(gone||n!==serial)return
    accept(view)
    localSet(prefix+'last',view.id)
    draft.value=localGet(prefix+'draft:'+view.id)
    drawer.value=false
    chrome.reset()
    await restore()
  }catch(e){if(!gone)showError(e)}
  finally{acting.value=false;schedule()}
}
async function connect(next=false,quiet=false){
  if(acting.value||connecting.value)return
  remember()
  connecting.value=!quiet;error.value='';stopped.value=false
  const n=++serial
  let restoreId=''
  try{
    if(reading&&quiet)return
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    const request=props.api(base,{action:next?'more':'connect',epoch:epoch.value})
    reading=request
    const result=await request.finally(()=>{ if(reading===request)reading=undefined })
    if(gone||n!==serial)return
    list.value=result.rows;more.value=result.more
    desktop.value=!!result.desktop;fallback.value=!!result.fallback
    if(!next&&(!current.value||result.epoch!==epoch.value)){
      current.value=undefined
      const last=requested || localGet(prefix+'last')
      if(!quiet&&list.value.some(row=>row.id===last))restoreId=last
      else if(requested){ drawer.value=true;error.value='该会话不在当前列表，请刷新或加载更多。' }
      requested=''
    }
    epoch.value=result.epoch
  }catch(e){if(!gone)showError(e)}
  finally{connecting.value=false;schedule()}
  if(restoreId&&!gone)await enter(restoreId)
}
async function act(action:'send'|'cancel'){
  const view=current.value
  if(!view||unavailable.value||error.value)return
  if(action==='send'&&(!draft.value.trim()||view.running||view.stop==='unknown'))return
  acting.value=true;sending.value=action==='send'
  if(sending.value)void nextTick(follow)
  const n=++serial
  try{
    await reading?.catch(()=>{})
    if(gone||n!==serial)return
    const result=await props.api(base+'/'+view.id,{epoch:epoch.value,action,revision:view.revision,
      runId:view.runId,text:action==='send'?draft.value:undefined})
    if(gone||n!==serial)return
    accept(result)
    if(action==='send'){updateDraft('');await nextTick(follow)}
  }catch(e){if(!gone)showError(e)}
  finally{sending.value=false;acting.value=false;schedule()}
}
async function disconnect(){
  if(unavailable.value)return
  remember();++serial;acting.value=true
  try{
    await props.api(base,{action:'disconnect',epoch:epoch.value})
    list.value=[];epoch.value='';current.value=undefined;error.value='';stopped.value=true;drawer.value=true
    localSet('mobidesk:active:'+props.scope,'codex')
  }catch(e){showError(e)}
  finally{acting.value=false;schedule()}
}
function pollList(){
  if(desktop.value&&drawer.value&&!document.hidden&&!error.value&&epoch.value&&!gone&&!more.value)void connect(false,true)
}
function openList(){remember();chrome.reveal();drawer.value=true;pollList()}
function back(){drawer.value=false;void restore();void refresh()}
function visibleAgain(){if(document.hidden)remember();else if(drawer.value&&desktop.value)pollList();else void refresh()}
onMounted(()=>{
  fitViewport()
  window.visualViewport?.addEventListener('resize',fitViewport)
  narrow.addEventListener('change',resize)
  window.addEventListener('pagehide',remember)
  document.addEventListener('visibilitychange',visibleAgain)
  void connect()
  listTimer=window.setInterval(pollList,5000)
})
onBeforeUnmount(()=>{
  remember();gone=true;serial++;clearTimeout(timer);clearInterval(listTimer)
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
    <aside v-show="!small || drawer" class="external-side">
      <div class="external-bar"><PlatformMenu :disabled="acting" @home="emit('home')" />
        <button v-if="small && current" type="button" aria-label="返回会话" @click="back"><X :size="19"/></button>
      </div>
      <button class="ext-new" :disabled="unavailable" @click="enter()"><SquarePen :size="17"/>新建会话</button>
      <div class="external-bar"><strong>{{ desktop?'桌面会话 · '+list.length:'会话' }}</strong>
        <small v-if="runningCount" class="live-count">{{ runningCount }} 条执行中</small>
        <button aria-label="刷新会话" :disabled="connecting||acting" @click="connect()"><RefreshCw :size="16"/></button>
      </div>
      <p v-if="!desktop" class="ext-help">{{ name==='deepseek'?'仅列出可恢复的会话。继续后保留上下文，原平台不回放此前正文。':fallback?'桌面网关暂不可用，目前只显示 ACP 会话。断开再连接可重新检测。':'这里显示当前配置下的 ACP 会话。' }}</p>
      <nav aria-label="平台会话">
        <p v-if="connecting" role="status"><LoaderCircle class="spinning" :size="16"/> 正在连接 {{ names[name] }}</p>
        <p v-else-if="error" role="alert">{{ error }}</p>
        <p v-else-if="stopped">已断开，刷新列表可重新连接。</p>
        <p v-else-if="!list.length">暂无可恢复会话，可新建会话。</p>
        <button v-for="row in list" :key="row.id" :aria-current="current?.id===row.id?'true':undefined"
          :disabled="unavailable" class="ext-row" @click="enter(row.id)">
          <strong>{{ row.title }}</strong><small><span v-if="row.running" class="running-dot">执行中 · </span>{{ row.pinned?'已置顶 · ':'' }}{{ row.project }}</small>
        </button>
        <button v-if="more && epoch" :disabled="unavailable" @click="connect(true)">更多会话</button>
      </nav>
      <button v-if="epoch" class="ext-disconnect" :disabled="unavailable || (!desktop&&list.some(row=>row.running))" @click="disconnect"><Unplug :size="15"/>断开平台连接</button>
    </aside>
    <main v-show="!small || !drawer" class="external-main" :aria-label="names[name]">
      <header ref="header" :inert="immersive" class="external-bar">
        <button v-if="small" aria-label="会话列表" @click="openList"><Menu :size="20"/></button>
        <strong>{{ names[name] }}</strong>
        <button v-if="!latest" aria-label="最新消息" @click="follow"><ArrowDown :size="17"/></button>
        <button aria-label="刷新正文" :disabled="unavailable" @click="refresh"><RefreshCw :size="16"/></button>
      </header>
      <div ref="timeline" class="ext-timeline" @scroll.passive="onScroll"
        @touchstart.passive="chrome.onTouchStart" @touchmove.passive="chrome.onTouchMove"
        @touchend.passive="chrome.onTouchEnd" @touchcancel.passive="chrome.onTouchCancel"
        @wheel.passive="chrome.onWheel" @click="chrome.onTimelineClick">
        <div class="ext-transcript">
          <p v-if="!current">请选择或新建会话。</p>
          <template v-else>
            <p v-if="current.partial" class="ext-help">仅显示当前连接可见的内容，之前的记录请在原平台查看。</p>
            <p v-if="!current.messages.length && !current.partial && !sending">可以发送第一条消息了。</p>
            <article v-for="(m,i) in transcript" :key="current.id+':'+i" class="phone-message" :data-index="i"
              :class="'phone-message--'+(m.notice?'notice':m.role)" :aria-label="m.notice || (m.role==='user'?'你':names[name])">
              <HermesReport v-if="m.notice" :text="m.text" :label="m.notice" v-slot="{body}">
                <MessageBody :text="body" />
              </HermesReport>
              <MessageBody v-else :text="m.text" :compact="m.role==='user' && name!=='hermes'" :class="{'phone-user-bubble':m.role==='user'}" />
            </article>
            <article v-if="sending" class="phone-message phone-message--user" aria-label="你">
              <MessageBody :text="draft" :compact="name!=='hermes'" class="phone-user-bubble" />
            </article>
            <div v-if="current.running" class="progress" role="status">
              <div class="phase"><LoaderCircle class="spinning" :size="15"/>{{ current.phase }}<span v-if="current.tools">工具调用 {{ current.tools }} 次</span></div>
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
        <p v-else-if="current?.stop==='unknown'" role="status">发送结果待核对，草稿已保留。<button type="button" :disabled="unavailable" @click="enter(current.id)">重新核对</button></p>
        <form v-if="current" @submit.prevent="act('send')">
          <QuickSwitch v-if="small" :items="list" :current="current.id" :storage="prefix+'quick'"
            :ready="!!epoch" :disabled="unavailable" @select="enter" />
          <textarea :value="draft" v-on="sendKeys" @input="updateDraft(($event.target as HTMLTextAreaElement).value)" :readonly="acting"
            :placeholder="'给 '+names[name]+' 发消息…'" aria-label="平台消息" rows="2" maxlength="60000"></textarea>
          <button v-if="current.running&&current.runId" type="button" :disabled="unavailable" aria-label="停止当前轮次" @click="act('cancel')"><Square :size="16"/></button>
          <span v-else-if="current.running" class="watching">同步中</span>
          <button v-else type="submit" :disabled="unavailable||!!error||!draft.trim()||current.stop==='unknown'" aria-label="发送"><LoaderCircle v-if="sending" class="spinning" :size="19"/><ArrowUp v-else :size="17"/></button>
        </form>
      </footer>
    </main>
  </div>
</template>

<style scoped>
.external { height: 100dvh; display: grid; grid-template-columns: clamp(260px,26vw,330px) minmax(0,1fr); color: var(--ink); background: var(--base); }
.external-side, .external-main { min-height: 0; min-width: 0; display: flex; flex-direction: column; }
.external-side { padding: max(10px,env(safe-area-inset-top)) 12px max(12px,env(safe-area-inset-bottom)); background: var(--surface); border-right: 1px solid var(--line); }
.external-bar { display: flex; align-items: center; gap: 8px; min-height: 48px; font-size: 14px; }
.external-bar strong,.external-bar :deep(.platform-menu) { flex: 1; min-width: 0; margin-inline: 0; }
.external button { border: 0; background: transparent; min-height: 42px; padding: 7px 11px; border-radius: 12px; color: inherit; display: inline-flex; align-items: center; justify-content: center; gap: 7px; font-size: 14px; }
.external button:disabled { opacity: .5; }
.external.sending button:disabled:not([type=submit]) { opacity: 1; }
.external .ext-new { border: 1px solid var(--line); background: var(--raised); }
.external nav, .ext-timeline { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.external .ext-row { width: 100%; align-items: flex-start; gap: 4px; flex-direction: column; text-align: left; padding-block: 11px; }
.ext-row > * { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ext-row[aria-current] { background: var(--control-active); }
.external .live-count,.running-dot,.phase { color:var(--green); font-weight:600; }
.progress { padding:10px 13px; background:var(--surface); border-radius:14px; font-size:13px; }
.phase,.tool { display:flex; align-items:center; gap:8px; line-height:1.9; }
.phase span,.tool span { margin-left:auto; }
.tool,.watching { color:var(--muted); font-size:12px; }
.watching { white-space:nowrap; padding:10px 8px; }
.external p, .external small, .external .ext-disconnect { color: var(--muted); font-size: 13px; line-height: 1.6; }
.external .ext-help { font-size: 12px; margin: 0 4px 14px; }
.external-main { position: relative; }
.external-main header,.external-main footer { padding: 5px 12px; background: var(--base); z-index: 1; }
.external-main header { border-bottom: 1px solid var(--line); padding-top: calc(5px + env(safe-area-inset-top)); }
.external-main footer { padding-bottom: max(12px,env(safe-area-inset-bottom)); }
.ext-transcript { max-width: 780px; margin: auto; padding: 20px 17px; }
.ext-timeline { overflow-anchor: none; }
.external form { max-width: 760px; margin: 0 auto; display: flex; align-items: end; gap: 6px; border: 1px solid var(--edge); border-radius: 24px; padding: 7px; }
.external textarea { min-width: 0; flex: 1; color: inherit; resize: none; background: transparent; border: none; outline: none; padding: 6px 9px; font: inherit; font-size: 16px; line-height: 1.45; }
.external form button:not(.quick-trigger) { position: relative; border-radius: 9px; background: var(--green); color: var(--base); width: 32px; min-height: 32px; padding: 0; margin-block: 5px; }
.external form button:not(.quick-trigger)::after { content: ""; position: absolute; inset: -6px -4px; }
.external form :deep(.quick-trigger) { flex: 0 0 40px; padding: 0; color: var(--green); }
@media(max-width:700px){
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
