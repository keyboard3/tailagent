<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, provide } from 'vue'
import { activate, aim, navigate, receive } from './recent'
import { ArrowUpRight, ChevronRight, RefreshCw, Terminal, Feather, Waves, Orbit, ShieldCheck } from 'lucide-vue-next'
import PlatformWorkspace from './PlatformWorkspace.vue'
import { platformKey, names, localGet, localSet, type Platform, type External } from './platform'

const installed=ref<External[]>([])
const ready=ref(false)
const error=ref('')
const scope=ref('')
const current=ref<Platform>('codex')
const home=ref(true)
const refreshing=ref(false)
const options=[
  {name:'codex',icon:Terminal,hint:'继续电脑上的会话',accent:'jade'},
  {name:'hermes',icon:Feather,hint:'查看桌面会话与实时进度',accent:'amber'},
  {name:'deepseek',icon:Waves,hint:'恢复上下文，继续对话',accent:'blue'},
  {name:'antigravity',icon:Orbit,hint:'连接 ACP 会话',accent:'violet'},
] as const
async function api(path:string,body?:Record<string,unknown>){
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
  if(!response.ok)throw new Error(result.message||'未能确认平台状态。')
  return result
}
function overview(){
  home.value=true
  current.value='codex'
  if(scope.value)localSet('tailagent:active:'+scope.value,'')
  history.replaceState(null,'',location.pathname)
}
function choose(name:Platform, alias=''){
  if(name==='codex'){void navigate(name,alias);return}
  if(!installed.value.includes(name)||!scope.value)return
  aim(alias)
  localSet('tailagent:active:'+scope.value,name)
  current.value=name
  home.value=false
  history.replaceState(null,'',location.pathname+'#'+name)
}
async function scan(initial=false){
  if(refreshing.value)return
  refreshing.value=true;error.value=''
  try{
    const result=await api('/platforms')
    if(scope.value&&scope.value!==result.scope)overview()
    scope.value=result.scope
    for(const platform of ['hermes','deepseek','antigravity'] as const) activate(platform, result.scope, false)
    installed.value=(['hermes','deepseek','antigravity'] as External[]).filter(name=>result.installed.includes(name))
    ready.value=true
    if(initial){
      const last=location.hash.slice(1)||localGet('tailagent:active:'+scope.value)
      if(last==='hermes'||last==='deepseek'||last==='antigravity'){
        if(installed.value.includes(last)){ current.value=last;home.value=false;localSet('tailagent:active:'+scope.value,last) }
        else { overview();error.value=names[last]+' 暂不可用，请重新检测。' }
      }
    }
    if(result.autoConnect===true){
      const identity=scope.value
      for(const name of installed.value){
        if(!home.value&&name===current.value)continue
        void api('/platforms/'+name,{action:'ensure'}).catch(()=>{
          if(scope.value===identity)error.value=names[name]+' 暂未连接，选择平台可重试。'
        })
      }
    }
  }catch(e){
    if(!scope.value)ready.value=false
    error.value=e instanceof Error?e.message:'请检查 Tailscale 连接。'
  }finally{refreshing.value=false}
}
provide(platformKey,{current,installed,ready,error,choose,rescan:()=>void scan()})
function resume(e:PageTransitionEvent){if(e.persisted)void scan(true)}
onMounted(async()=>{window.addEventListener('pageshow',resume);await receive();void scan(true)})
onBeforeUnmount(()=>window.removeEventListener('pageshow',resume))
</script>

<template>
  <PlatformWorkspace v-if="!home && current!=='codex'" :key="current+scope" :name="current" :scope="scope" :api="api" @home="overview" />
  <main v-else class="platform-home">
    <div class="chooser">
      <header><img src="/mark.svg" alt="" width="34" height="34"/>TailAgent
        <button aria-label="重新检测平台" :disabled="refreshing" @click="scan()"><RefreshCw :size="17" :class="{spinning:refreshing}"/></button>
      </header>
      <h1>选择平台</h1>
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
</template>
<style scoped>
.platform-home { min-height:100dvh; padding: max(20px,env(safe-area-inset-top)) 21px max(26px,env(safe-area-inset-bottom)); color:var(--ink); background:var(--base); }
.chooser { max-width:460px; margin:auto; }
header, footer, .choice, .icon, header button {display:flex;align-items:center}
header {gap:10px;font-size:18px;font-weight:650;letter-spacing:-.4px}
header img {border-radius:10px}
header button {margin-left:auto; justify-content:center;width:42px;height:42px;background:var(--surface);border-radius:50%;color:var(--muted);border:0}
h1 {font-size:27px;letter-spacing:-.6px;line-height:1.35;margin:clamp(38px,8dvh,92px) 0 6px}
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
