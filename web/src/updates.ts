import { computed, inject, onBeforeUnmount, onMounted, provide, ref, type InjectionKey } from 'vue'

// Compare the entry files actually loaded in this tab with the no-store shell.
// A CSS-only update counts, even if the script name stays the same.
function versionOf(html: string) {
  const js = /<script\b[^>]*\bsrc="\/assets\/index-([\w-]{8,32})\.js"/.exec(html)?.[1]
  const css = /<link\b[^>]*\bhref="\/assets\/index-([\w-]{8,32})\.css"/.exec(html)?.[1]
  return js && css ? js + '.' + css : ''
}
export const currentBuild = versionOf(document.head.innerHTML)
const available = ref('')
const dismissed = ref('')
const checking = ref(false)
const result = ref('')
let lastCheck = 0
let inflight: Promise<boolean> | undefined

function checkBuild() {
  if (inflight) return inflight
  checking.value = true
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  inflight = (async () => {
    try {
      const response = await fetch('/', {
        cache: 'no-store', redirect: 'error', signal: controller.signal,
      })
      const build = response.ok && versionOf(await response.text())
      if (!build || !currentBuild) throw new Error()
      available.value = build === currentBuild ? '' : build
      result.value = available.value ? '发现新版本' : '已是最新版本'
      return true
    } catch {
      result.value = '暂时无法检查，请稍后重试'
      return false
    } finally {
      clearTimeout(timeout)
      checking.value = false
      lastCheck = Date.now()
      inflight = undefined
    }
  })()
  return inflight
}

export type Bookmark = { anchor: string; offset: number }
export type Resume = { id: string; project?: string; bookmark?: Bookmark }
const key = 'tailagent:pending-ui-update'

// One tab, one destination build. No transcript, form text or device capability is copied.
export type WorkspaceResume = {
  view:'codex'|'hermes'|'deepseek'|'antigravity'|'antigravitydesktop'|'dshphone'|'read'|'desktop'
  scope:string; id?:string; drawer?:boolean; offset?:number; creating?:boolean; immersive?:boolean
  reading?:string
}
type Prepare = () => WorkspaceResume | string
const updateGuard:InjectionKey<(guard:Prepare)=>()=>void> = Symbol('workspace-update')
const marker='tailagent:workspace-update'
export function beforeWebUpdate(guard:Prepare){
  const register=inject(updateGuard,undefined)
  if(register)onBeforeUnmount(register(guard))
}
export function takeWorkspaceResume(device:string){
  try{
    const raw=sessionStorage.getItem(marker)
    if(!raw)return
    sessionStorage.removeItem(marker)
    const data=JSON.parse(raw)
    if(!currentBuild||data.build!==currentBuild||data.device!==device||!(data.expires>Date.now()))return
    const r=data.resume
    if(!r||!['codex','hermes','deepseek','antigravity','antigravitydesktop','dshphone','read','desktop'].includes(r.view)||typeof r.scope!=='string'||
      (r.id!==undefined&&(typeof r.id!=='string'||!/^[-\w]{1,150}$/.test(r.id))))return
    return r as WorkspaceResume
  }catch{return}
}

export function useWorkspaceUpdates(device:string,enabled:()=>boolean,canSwitch:()=>boolean,landing:()=>boolean){
  let prepare:Prepare|undefined
  provide(updateGuard,guard=>{
    prepare=guard
    return ()=>{if(prepare===guard)prepare=undefined}
  })
  const message=ref('')
  let active=false,running=false,composing=false,interacted=0,timer=0
  let candidate='',since=0
  const events=new AbortController()
  function schedule(ms:number){
    clearTimeout(timer)
    if(active&&!document.hidden)timer=window.setTimeout(probe,ms)
  }
  function quiet(){
    return !composing&&Date.now()-interacted>1500&&!document.hidden&&navigator.onLine&&
      !document.activeElement?.matches('textarea,input,select,[contenteditable=true]')&&
      !document.querySelector('dialog[open],.attachment-toggle[aria-expanded=true],.platform-current[aria-expanded=true],input[data-picking]')&&
      !window.getSelection()?.toString()&&canSwitch()
  }
  async function probe(){
    if(!active||running||document.hidden)return
    if(!enabled()||!navigator.onLine){message.value='';schedule(15000);return}
    running=true
    let delay=10000
    try{
      if(candidate&&!quiet()){message.value='';delay=2000;return}
      if(!await checkBuild()){delay=6000;return}
      if(!active||!enabled()||document.hidden)return
      const build=available.value
      if(!build){candidate='';message.value='';return}
      // A trial version can still roll back. Confirm it on a separate no-store read.
      if(candidate!==build){candidate=build;since=Date.now();delay=2500;return}
      delay=2500
      if(Date.now()-since<2000||!quiet())return
      const last=JSON.parse(sessionStorage.getItem('tailagent:last-web-reload')||'null')
      if(last?.from===currentBuild&&last.to===build&&last.at>Date.now()-120000){
        message.value='新版尚未加载，已暂停重复刷新'
        delay=30000
        return
      }
      // Capture synchronously after the final network read, including any late input.
      const resume=prepare?prepare():landing()?{view:'desktop',scope:''}:undefined
      if(!resume)return
      if(typeof resume==='string'){message.value=resume;delay=5000;return}
      sessionStorage.setItem(marker,JSON.stringify({device,build,resume,expires:Date.now()+300000}))
      sessionStorage.setItem('tailagent:last-web-reload',JSON.stringify({from:currentBuild,to:build,at:Date.now()}))
      message.value='正在加载新版…'
      delay=30000
      location.reload()
    }catch{message.value='无法保存页面状态，已暂停自动更新';delay=30000}
    finally{running=false;schedule(delay)}
  }
  function wake(){schedule(300)}
  onMounted(()=>{
    if(!currentBuild)return
    active=true
    const options={capture:true,passive:true,signal:events.signal}
    for(const event of ['pointerdown','keydown','input','scroll','compositionstart','compositionend','focusout']){
      document.addEventListener(event,()=>{
        interacted=Date.now()
        if(event==='compositionstart')composing=true
        if(event==='compositionend'||event==='focusout')composing=false
      },options)
    }
    document.addEventListener('visibilitychange',wake,options)
    for(const event of ['online','pageshow','focus'])window.addEventListener(event,wake,options)
    schedule(3500)
  })
  onBeforeUnmount(()=>{active=false;clearTimeout(timer);events.abort()})
  return {wake,message}
}

// Only the account-validated App can consume a single-use update marker.
// Never persist the transcript, project name, or a copy of the user's draft.
export function takeResume(scope: string): Resume | undefined {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    sessionStorage.removeItem(key)
    const data = JSON.parse(raw)
    if (data.scope !== scope || data.build !== currentBuild || !(data.expires > Date.now()) ||
        typeof data.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.id)) return
    const project = typeof data.project === 'string' && /^[\w-]{22}$/.test(data.project) ? data.project : undefined
    const mark = data.bookmark
    const bookmark = typeof mark?.anchor === 'string' && mark.anchor.length <= 2048 && Number.isFinite(mark.offset)
      ? { anchor: mark.anchor, offset: mark.offset } : undefined
    return { id: data.id, project, bookmark }
  } catch { return }
}

export function useUpdates(scope: string | undefined, capture: () => Resume | string | undefined) {
  beforeWebUpdate(()=>{
    const state=capture()
    if(typeof state==='string')return state
    if(state&&!scope)return '返回会话列表后将自动更新'
    if(state)sessionStorage.setItem(key,JSON.stringify({...state,scope,build:available.value,expires:Date.now()+300000}))
    return {view:'desktop',scope:scope||''}
  })
  const updating = ref(false)
  const warning = ref('')
  const showUpdate = computed(() => !!available.value && available.value !== dismissed.value)
  let active = false
  let timer: ReturnType<typeof setInterval>
  let initial: ReturnType<typeof setTimeout>
  function background() {
    if (active && !document.hidden && navigator.onLine && Date.now() - lastCheck > 15_000) void checkBuild()
  }
  onMounted(() => {
    if (!scope || !currentBuild) return
    active = true
    // Keep the version probe off the initial list request's critical path.
    initial = setTimeout(background, 3500)
    timer = setInterval(background, 20_000)
    document.addEventListener('visibilitychange', background)
    window.addEventListener('pageshow', background)
    window.addEventListener('online', background)
    window.addEventListener('focus', background)
  })
  onBeforeUnmount(() => {
    active = false
    clearTimeout(initial)
    clearInterval(timer)
    document.removeEventListener('visibilitychange', background)
    window.removeEventListener('pageshow', background)
    window.removeEventListener('online', background)
    window.removeEventListener('focus', background)
  })
  async function update() {
    if (!scope || updating.value || !available.value) return
    warning.value = ''
    dismissed.value = ''
    updating.value = true
    try {
      if (!await checkBuild()) { warning.value = result.value; return }
      if (!active || document.hidden || !available.value) return
      // Capture after the async check so late keystrokes and sends aren't lost.
      const state = capture()
      if (typeof state === 'string') { warning.value = state; return }
      if (state) {
        sessionStorage.setItem(key, JSON.stringify({
          ...state, scope, build: available.value, expires: Date.now() + 300_000,
        }))
      } else sessionStorage.removeItem(key)
      location.reload()
    } catch {
      warning.value = '无法保存阅读位置，已暂停更新'
    } finally { updating.value = false }
  }
  function dismiss() { dismissed.value = available.value; warning.value = '' }
  return { available, checking, result, checkBuild, showUpdate, warning, updating, update, dismiss }
}
