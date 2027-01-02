<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Bell, ArrowLeft, Boxes, ChevronRight, CircleUserRound, Cpu, KeyRound, Laptop, LockKeyhole, Settings, Settings2, Sun, X } from 'lucide-vue-next'
import AgentIcon from './AgentIcon.vue'
import { names, localGet, localSet, type Platform } from './platform'

type Section = 'notifications' | 'providers' | 'advanced' | 'appearance'
type Provider = { id:string; name:string; kind:'key'|'external'|'login'; configured:boolean|null; writable:boolean }
const props = defineProps<{
  name:Platform; epoch?:string; api?:(path:string,body?:Record<string,unknown>)=>Promise<any>
  remote?:boolean; desktop?:boolean; model?:string; source?:string; modelHint?:string; disabled?:boolean; canSwitch?:boolean
}>()
const emit = defineEmits<{ account:[]; model:[] }>()
const host = ['127.0.0.1','localhost','[::1]'].includes(location.hostname) ? '本机' : location.hostname
const dialog = ref<HTMLDialogElement>()
const input = ref<HTMLInputElement>()
const section = ref<Section>()
const labels = { notifications:'通知', providers:'模型与供应商', advanced:'高级设置', appearance:'外观' }
const profile = ref('')
const rows = ref<Provider[]>([])
const selected = ref<Provider>()
const notice = ref('')
const saving = ref(false)
const loading = ref(false)
const confirmed = ref(false)
const listStale = ref(false)
const keyError = ref('')
const theme = ref(localGet('codex-mobile:theme') || 'system')
const direct = computed(()=>props.name==='hermes' && props.desktop && !props.remote && props.epoch &&
  !props.disabled && props.api && window.isSecureContext)
const title = computed(()=>selected.value ? !selected.value.writable || listStale.value ? '配置方式' :
  selected.value.configured===false ? '添加 API Key' : '替换 API Key' : section.value ? labels[section.value] : '设置与账号')
let revision = 0
let ticket = ''
let ticketStartedAt = 0
const providerTicketLifetime = 300_000
const ticketValid = ()=>!!ticket&&Date.now()-ticketStartedAt<providerTicketLifetime
function setTheme(value:string){
  theme.value=value
  localSet('codex-mobile:theme',value)
  document.documentElement.dataset.theme=value==='system' ? matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light' : value
}
function clearKey(){
  if(input.value)input.value.value=''
  selected.value=undefined
  confirmed.value=false
  keyError.value=''
}
function reset(){
  revision++
  clearKey()
  ticket=profile.value=notice.value=''
  ticketStartedAt=0
  rows.value=[]
  listStale.value=false
  saving.value=loading.value=false
  section.value=undefined
}
function close(){
  if(saving.value)return
  reset()
  dialog.value?.close()
}
function back(){
  if(saving.value)return
  if(selected.value)clearKey()
  else if(section.value && matchMedia('(max-width: 700px)').matches)reset()
  else close()
}
async function action(key:'account'|'model'){
  if(saving.value)return
  close()
  await nextTick()
  if(key==='account')emit('account')
  else emit('model')
}
async function show(page:Section){
  if(saving.value)return
  reset()
  section.value=page
  if(page!=='providers'||!direct.value)return
  const rev=revision
  const startedAt=Date.now()
  loading.value=true
  try{
    const result=await props.api!('/platforms/hermes',{action:'providerList',epoch:props.epoch})
    if(rev!==revision)return
    rows.value=result.providers||[]
    profile.value=result.profile||''
    ticket=result.ticket||''
    ticketStartedAt=startedAt
    listStale.value=!ticketValid()
    if(result.reason==='managed')notice.value='当前配置由管理员管理，请联系管理员。'
    else if(!rows.value.length)notice.value='此网关未提供可管理的供应商。请在电脑上运行 hermes model。'
  }catch{
    if(rev===revision)notice.value='无法读取供应商。请核对直连权限和网关版本，或在电脑上运行 hermes model。'
  }finally{ if(rev===revision)loading.value=false }
}
function editProvider(row:Provider){
  if(!row.writable){selected.value=row;return}
  if(listStale.value||!ticketValid()){
    ticket=''
    listStale.value=true
    void show('providers')
    return
  }
  selected.value=row
}
async function open(page?:Section){
  if(saving.value)return
  reset()
  if(page||!matchMedia('(max-width: 700px)').matches)void show(page||'providers')
  await nextTick()
  dialog.value?.showModal()
}
function openSettings(event:Event){
  if(props.name!=='codex'&&(event as CustomEvent).detail===props.name)void open('providers')
}
function summary(row:Provider){
  if(row.kind==='login')return row.configured?'已配置登录 · 未验证':'在 Hermes 中登录'
  if(row.kind==='external')return '在 Hermes 中管理'
  return row.configured===null?'配置状态未知':row.configured?'密钥已配置 · 未验证':'API Key · 未配置'
}
function validateKey(){
  const value=input.value?.value??''
  keyError.value=value&&!/^[A-Za-z0-9._~+/=:-]{4,2048}$/.test(value)
    ? '密钥格式无效。请输入 4–2048 个字符，仅支持字母、数字和 . _ ~ + / = : -' : ''
}
async function save(){
  const row=selected.value
  if(!direct.value||!row?.writable||saving.value||!input.value||
      (row.configured!==false&&!confirmed.value))return
  if(!ticketValid()){
    ticket=''
    listStale.value=true
    clearKey()
    notice.value='配置清单已过期，请刷新后再管理。'
    return
  }
  validateKey()
  if(keyError.value||!input.value.reportValidity())return
  const rev=revision
  saving.value=true
  let status='unknown'
  try{
    const pending=props.api!('/platforms/hermes',{action:'providerSave',epoch:props.epoch,id:row.id,ticket,secret:input.value.value})
    input.value.value=''
    ticket=''
    const result=await pending
    status=result.reason==='managed'?'managed':result.status
  }catch{ /* A lost reply does not establish whether Hermes saved the key. */ }
  if(rev!==revision)return
  clearKey()
  saving.value=false
  ticket=''
  ticketStartedAt=0
  listStale.value=true
  if(status==='saved')row.configured=true
  notice.value=row.name+' · '+(status==='saved'?'已保存到 Hermes，尚未验证。当前模型未切换。':
    status==='managed'?'未保存。当前配置由管理员管理，请联系管理员。':
    status==='rejected'||status==='unsupported'?'未保存，请刷新后核对配置和管理权限。':
    '保存结果未知，请先在 Hermes 中核对，避免重复提交。')
}
watch(()=>[props.name,props.epoch,props.remote,props.desktop,props.disabled],()=>{
  reset()
  dialog.value?.close()
})
onMounted(()=>window.addEventListener('tailagent:open-settings',openSettings))
onBeforeUnmount(()=>{reset();window.removeEventListener('tailagent:open-settings',openSettings)})
defineExpose({open})
</script>
<template>
  <button class="account-trigger ws-trigger" aria-label="设置与账号" @click="open()"><Settings :size="17"/>设置与账号<ChevronRight :size="15"/></button>
  <Teleport to="body">
    <dialog ref="dialog" class="ws-settings" :aria-label="title" @cancel.prevent="back" @click.self="close">
      <div class="ws-layout" :class="{detail:section}">
        <nav>
          <h2><button class="mobile" aria-label="返回" @click="close"><ArrowLeft :size="19"/></button>设置与账号</h2>
          <div class="general"><h3 class="mobile">应用</h3>
            <button :class="{active:section==='appearance'}" :disabled="saving" @click="show('appearance')"><Sun :size="17"/>外观<ChevronRight class="mobile" :size="16"/></button>
          </div>
          <h3>当前助手</h3>
          <div class="identity"><AgentIcon :name="name"/><div>{{ names[name] }}<small class="mobile">{{host}}</small></div></div>
          <button :class="{active:section==='providers'}" :disabled="saving" @click="show('providers')"><Boxes :size="17"/>模型与供应商<ChevronRight class="mobile" :size="16"/></button>
          <button :disabled="saving" @click="action('account')"><CircleUserRound :size="17"/>账号与用量<ChevronRight class="mobile" :size="16"/></button>
          <button v-if="$slots.notifications" :class="{active:section==='notifications'}" :disabled="saving" @click="show('notifications')"><Bell :size="17"/>通知<ChevronRight class="mobile" :size="16"/></button>
          <button v-if="$slots.advanced || source" :class="{active:section==='advanced'}" :disabled="saving" @click="show('advanced')"><Settings2 :size="17"/>高级设置<ChevronRight class="mobile" :size="16"/></button>
          <small class="machine"><Laptop :size="15"/>{{host}}</small>
        </nav>
        <section v-if="section">
          <h2><button :class="{mobile:!selected}" :disabled="saving" aria-label="返回" @click="back"><ArrowLeft :size="19"/></button>{{title}}
            <button class="dismiss" :disabled="saving" aria-label="关闭设置" @click="close"><X :size="18"/></button></h2>
          <div :key="selected?.id || section" class="content">
            <small v-if="section!=='appearance'" class="context"><AgentIcon :name="name"/>{{ names[name] }} · {{host}}{{ profile ? ' · '+(profile==='default'?'默认配置':profile) : '' }}</small>
            <template v-if="section==='appearance'">
              <h3>主题</h3>
              <div class="line"><button v-for="(label,value) in {system:'跟随系统',light:'浅色',dark:'深色'}" :key="value" :class="{primary:theme===value}" @click="setTheme(value)">{{label}}</button></div>
            </template>
            <template v-else-if="section==='advanced'"><h3>连接详情</h3><p>{{source}}</p><slot name="advanced"/></template>
            <template v-else-if="section==='notifications'"><slot name="notifications"/></template>
            <template v-else-if="selected">
              <h3>供应商</h3>
              <div class="line"><KeyRound :size="18"/><div>{{selected.name}}<small>{{summary(selected)}}</small></div></div>
              <template v-if="selected.writable && direct && !listStale">
                <label for="ws-secret">API Key</label>
                <input id="ws-secret" ref="input" type="password" required minlength="4" maxlength="2048" pattern="[A-Za-z0-9._~+\/=:\-]+" title="使用 4–2048 个字母、数字或 . _ ~ + / = : - 字符。" :aria-invalid="!!keyError" autocomplete="new-password" autocapitalize="off" spellcheck="false" :disabled="saving" @input="keyError=''" @keydown.stop />
                <p v-if="keyError" role="alert">{{keyError}}</p>
                <p><LockKeyhole :size="14"/> 密钥将保存到 {{host}} 的 Hermes，可能覆盖共用此密钥的配置。TailAgent 不另存密钥。</p>
                <label v-if="selected.configured!==false"><input v-model="confirmed" type="checkbox" :disabled="saving"/> 确认替换已有凭据</label>
                <footer><p>保存后，当前会话仍使用原模型。</p>
                  <button class="cancel" :disabled="saving" @click="back">取消</button>
                  <button class="primary" :disabled="saving||selected.configured!==false&&!confirmed" @click="save">{{saving?'正在保存…':'保存到 Hermes'}}</button>
                </footer>
              </template>
              <p v-else-if="!selected.writable">请在 {{host}} 的终端运行 <code>hermes model</code>，选择 {{selected.name}} 并按提示{{selected.kind==='login'?'登录':'配置'}}。这是 Hermes 原生操作。</p>
              <p v-else>请刷新供应商清单后再选择 {{selected.name}}。不会自动重试或重发密钥。</p>
            </template>
            <template v-else>
              <h3>当前会话</h3>
              <div class="line"><Cpu :size="18"/><div>{{model||'未选择模型'}}<small>{{source}}</small></div>
                <button v-if="canSwitch" @click="action('model')">切换模型</button></div>
              <p v-if="modelHint">{{modelHint}}</p>
              <h3>供应商</h3>
              <template v-if="name==='hermes'">
                <p v-if="!direct">请通过安全地址同账号直连 Hermes 桌面网关，或在运行 Hermes 的电脑上执行 <code>hermes model</code>。</p>
                <p v-else-if="loading">正在读取供应商…</p>
                <p v-if="notice" role="status">{{notice}} <button @click="show('providers')">刷新</button></p>
                <div v-for="row in rows" :key="row.id" class="line">
                  <component :is="row.kind==='login'?CircleUserRound:KeyRound" :size="18"/>
                  <div>{{row.name}}<small>{{summary(row)}}</small></div>
                  <button @click="editProvider(row)">{{row.writable ? listStale||!ticketValid()?'刷新后管理':row.configured===false?'添加密钥':'管理' : '查看步骤'}}</button>
                </div>
                <p>“已配置”仅表示 Hermes 检测到凭据。请在供应商处核对有效性和 API 用量。订阅登录与 API Key 分开管理。</p>
              </template>
              <p v-else>请在 {{names[name]}} 原生客户端中管理登录与模型凭据。</p>
            </template>
          </div>
        </section>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.ws-trigger,.ws-settings button,.identity,.line,h2,.context,.machine{display:flex;align-items:center;gap:11px}
.ws-trigger,.ws-settings button{background:transparent;color:var(--ink);font:inherit;font-size:14px;border:0;border-radius:9px;cursor:pointer;padding:10px 12px;text-align:left}
.ws-trigger{width:100%;min-height:44px;flex:none;margin-top:auto}
.ws-trigger svg:last-child,nav button svg:last-child,.dismiss{margin-left:auto;color:var(--muted)}
.ws-trigger:hover,.ws-settings button:hover{background:var(--control-hover)}
.ws-settings{padding:0;margin:auto;width:min(850px,94vw);max-width:none;height:min(612px,92dvh);max-height:none;border:0;border-radius:22px;background:var(--base);color:var(--ink);box-shadow:0 18px 70px #0002;font-size:15px;overflow:hidden}
.ws-settings::backdrop{background:#0004}
.ws-layout{display:grid;grid-template-columns:225px minmax(0,1fr);height:100%;overflow:hidden}
nav,section,.content{display:flex;flex-direction:column;min-height:0}
nav{background:var(--surface);padding:22px 12px;overflow:auto;border-right:1px solid var(--line)}
section{padding:22px 0 26px}
.content{flex:1;padding:10px 34px 2px;overflow:auto;overflow-wrap:anywhere}
.content>*{flex:none}
h2,h3,p{margin:0;font-weight:600}
h2{font-size:17px;min-height:34px;margin:0 12px 10px}
section h2{margin:0 34px}
h3,label{font-size:14px;font-weight:560;margin:25px 0 8px}
nav h3{margin:30px 12px 10px;font-size:12px;color:var(--muted)}
.general{order:-1}
nav h2{order:-2}
nav button:not(h2 button){width:100%}
.identity{padding:11px 12px;background:var(--base);border:1px solid var(--line);border-radius:9px;margin-bottom:10px;font-weight:550}
.ws-settings button.active{background:var(--control-active);font-weight:560}
.ws-settings button:disabled{opacity:.5;cursor:default}
.ws-settings h2 button{padding:6px}
small,p{color:var(--muted);font-weight:400;font-size:13px;line-height:1.65}
.machine{margin: auto 12px 0;padding-top:22px;overflow-wrap:anywhere}
.line{min-height:74px;border-bottom:1px solid var(--line);gap:13px;padding:12px 0}
.line>svg{box-sizing:content-box;padding:8px;background:var(--surface);border:1px solid var(--line);color:var(--muted);border-radius:10px;flex:none}
.line div{flex:1;min-width:0}
.line small{display:block;margin-top:3px}
.content button{font-size:13px;border:1px solid var(--edge);border-radius:24px;padding:8px 14px;white-space:nowrap}
.content button.primary{background:var(--ink);color:var(--base);border-color:transparent}
p{margin-top:16px}
p svg{vertical-align:-2px}
input[type=password]{width:100%;border:1px solid var(--edge);background:var(--base);color:var(--ink);border-radius:11px;padding:13px;font-size:16px}
footer{margin-top:auto;text-align:right}
.content footer button{display:inline-flex;margin:14px 0 0 10px;padding:12px 20px}
.ws-settings .mobile{display:none}
@media(max-width:700px){
.ws-settings{width:100vw;height:100dvh;border-radius:0}
.ws-layout{display:block}
nav,section{height:100%;padding:env(safe-area-inset-top) 0 max(22px,env(safe-area-inset-bottom));background:var(--base)}
nav{padding-inline:21px;border:0}
.ws-settings .mobile{display:flex}
.ws-settings .dismiss,.content footer button.cancel,.machine,.detail nav{display:none}
.ws-settings h2{min-height:60px;border-bottom:1px solid var(--line);margin:0;padding:0 15px;font-size:16px}
nav h2{margin:0 -21px!important}
.general{order:1}
.ws-settings nav button:not(h2 button),.identity{min-height:55px;border:0;border-bottom:1px solid var(--line);padding:12px 0;border-radius:0;font-size:15px;margin:0}
nav h3{margin:22px 0 10px;color:var(--ink);font-size:14px}
.content{padding:19px 21px 3px}
footer{text-align:center}
.content footer button.primary{width:100%;margin-left:0;justify-content:center;font-size:16px}
}
</style>
