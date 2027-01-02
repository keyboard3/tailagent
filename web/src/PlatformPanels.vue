<script lang="ts">
export type Capabilities = {liveUpdates?:boolean; models?:boolean; quota?:boolean; create?:boolean; send?:boolean; projects:boolean; transport:'gateway'|'acp'; account:boolean}
export type SessionInfo = {model?:string; modelId?:string; modelPending?:boolean; requestedModelId?:string
  provider?:string; totalTokens?:number; contextUsed?:number; contextSize?:number}
export type ProjectRequest = {action:'browse'|'add'; key?:string}
</script>

<script setup lang="ts">
import HermesUsage from './HermesUsage.vue'
import AgyQuota from './AgyQuota.vue'
import ProjectSearch, { matchingProjects } from './ProjectSearch.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowLeft, Check, ChevronRight, Folder, FolderOpen, LoaderCircle, X } from 'lucide-vue-next'

type Project = {key:string; name:string}
type FolderChoice = Project & {root:boolean}
const props = defineProps<{
  panel?:'projects'|'account'; platform:string; source:string; account?:boolean
  transport?:Capabilities['transport']; modelHint?:string
  usageKey?:string; requestUsage?:()=>Promise<any>
  requestQuota?:()=>Promise<any>
  session?:{title:string; info?:SessionInfo}; disabled:boolean
  request:(body:ProjectRequest)=>Promise<{folders?:FolderChoice[]; limited?:boolean; project?:Project}>
}>()
const emit = defineEmits<{close:[]; start:[key:string]}>()
const dialog = ref<HTMLDialogElement>()
const busy = ref(false)
const error = ref('')
const mode = ref(false)
const trail = ref<FolderChoice[]>([])
const here = computed(()=>trail.value.at(-1))
const folders = ref<FolderChoice[]>([])
const limited = ref(false)
const search = ref('')
const visibleFolders = computed(() => matchingProjects(folders.value,search.value))
const recent = ref<(Project & {parent:string})[]>([])
const filtered = computed(() => matchingProjects(recent.value,search.value))
const selected = ref<Project>()
const hermes = computed(()=>props.platform==='Hermes')
const title = computed(()=>props.panel==='account' ? props.platform+' 账号与用量' :
  mode.value?'添加已有项目':hermes.value?'选择工作目录':'选择项目')

// Keep duplicate root labels stable across searches and repeated browsing in this connection.
const rootLabels = new Map<string,string>()
function labelRoots(roots:FolderChoice[]){
  for(const dir of roots){
    if(rootLabels.has(dir.key))continue
    const sameName=roots.filter(root=>root.name===dir.name)
    if(sameName.length<2)continue
    const number=1+sameName.filter(root=>rootLabels.has(root.key)).length
    rootLabels.set(dir.key,'同名根目录 '+number)
  }
}
function folderLabel(dir:FolderChoice){
  const label=rootLabels.get(dir.key)
  return label?dir.name+'（'+label+'）':dir.name
}

function reset(){
  mode.value = false
  trail.value=[]
  folders.value=[]
  search.value=error.value=''
}
watch(()=>props.panel,panel=>{
  if(!panel){dialog.value?.close();return}
  reset()
  selected.value=undefined
  dialog.value?.showModal()
},{flush:'post'})
onBeforeUnmount(()=>dialog.value?.close())
function dismissBackdrop(event:MouseEvent){
  const bounds=dialog.value?.getBoundingClientRect()
  if(!busy.value&&bounds&&(event.clientX<bounds.left||event.clientX>bounds.right||
    event.clientY<bounds.top||event.clientY>bounds.bottom))dialog.value?.close()
}
function validProject(p?:Project):p is Project {
  return !!p&&typeof p.key==='string'&&!!p.key&&typeof p.name==='string'&&!!p.name.trim()
}
async function browse(path:FolderChoice[]=[]){
  if(busy.value||props.disabled)return
  busy.value=true
  error.value=''
  try{
    const key=path.at(-1)?.key
    const result=await props.request({action:'browse',...(key?{key}:{})})
    if(!Array.isArray(result.folders)||!result.folders.every(dir=>validProject(dir)&&typeof dir.root==='boolean'))
      throw Error('未收到完整的目录列表，请重试。')
    if(hermes.value&&!path.length)labelRoots(result.folders)
    mode.value = true
    trail.value=path
    folders.value=result.folders
    limited.value=result.limited===true
    search.value=''
  }catch(e){error.value=e instanceof Error?e.message:'无法读取目录，请重试。'}
  finally{busy.value=false}
}
async function register(){
  const dir=here.value
  if(busy.value||props.disabled||!mode.value||!dir||dir.root||search.value.trim())return
  busy.value=true
  error.value=''
  try{
    const {project}=await props.request({action:'add',key:dir.key})
    if(!validProject(project)||(hermes.value&&project.name!==dir.name))
      throw Error('未能确认项目，请重新浏览目录。')
    const parents=trail.value.slice(0,-1)
    const parent=parents.map(folderLabel).join(' / ')
    selected.value=project
    recent.value=[{...project,parent},...recent.value.filter(p=>p.key!==project.key&&
      !(hermes.value&&p.name===project.name&&p.parent===parent))].slice(0,12)
    reset()
  }catch(e){
    error.value=e instanceof Error?e.message:'未能确认项目，请重新浏览目录。'
  }finally{busy.value=false}
}
function start(){
  if(!selected.value||busy.value||props.disabled)return
  dialog.value?.close()
  emit('start',selected.value.key)
}
function count(value?:number){
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value.toLocaleString('zh-CN'):''
}
function text(value?:string){
  return typeof value==='string'?value.trim():''
}
const info = computed(()=>{
  const data=props.session?.info
  return {model:text(data?.model),provider:text(data?.provider),total:count(data?.totalTokens),
    used:count(data?.contextUsed),size:count(data?.contextSize)}
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="platform-panel" :aria-label="title" @close="emit('close')"
      @cancel="busy && $event.preventDefault()" @click.self="dismissBackdrop">
      <header>
        <button v-if="mode" type="button" aria-label="上一级" :disabled="busy"
          @click="here ? browse(trail.slice(0,-1)) : reset()"><ArrowLeft :size="18"/></button>
        <h2>{{ title }}</h2>
        <LoaderCircle v-if="busy" class="spinning" :size="17" aria-label="正在处理"/>
        <button type="button" :aria-label="panel==='account'?'关闭账号与用量':'关闭项目面板'"
          :disabled="busy" autofocus @click="dialog?.close()"><X :size="19"/></button>
      </header>
      <ProjectSearch v-if="panel==='projects' && (mode || recent.length)" v-model="search"
        :disabled="busy||disabled" :folder="mode" @update:model-value="selected=undefined" />
      <div class="content">
        <template v-if="panel==='account'">
          <dl>
            <div><dt>来源</dt><dd>{{ source }}</dd></div>
          </dl>
          <AgyQuota v-if="requestQuota" :request="requestQuota" />
          <HermesUsage v-else-if="requestUsage" :key="usageKey" :request="requestUsage" :disabled="disabled" />
          <p v-else-if="!account">当前连接未提供账号身份和剩余额度，请在 {{ platform }} 中查看。</p>
          <h3>当前会话</h3>
          <p v-if="!session">打开会话后可查看平台提供的模型和用量。</p>
          <template v-else>
            <p dir="auto">{{ session.title || '未命名会话' }}</p>
            <dl v-if="Object.values(info).some(Boolean)">
              <div v-if="info.model"><dt>模型</dt><dd dir="auto">{{ info.model }}</dd></div>
              <div v-if="info.provider"><dt>供应商</dt><dd dir="auto">{{ info.provider }}</dd></div>
              <div v-if="info.total"><dt>会话总用量</dt><dd>{{ info.total }} tokens</dd></div>
              <div v-if="info.used"><dt>上下文已用</dt><dd>{{ info.used }} tokens</dd></div>
              <div v-if="info.size"><dt>上下文容量</dt><dd>{{ info.size }} tokens</dd></div>
            </dl>
            <p v-else>这段会话还没有可显示的模型或用量信息。</p>
          </template>
          <p v-if="modelHint">{{ modelHint }}</p>
        </template>
        <template v-else>
          <p v-if="error" role="alert">{{ error }}</p>
          <template v-if="hermes">
            <p>仅用于新会话。本次连接内可复用，30 分钟未使用后需重新选择。</p>
            <p v-if="transport==='acp'">ACP 会收到目录请求，实际工作目录需在 Hermes 中核对。</p>
          </template>
          <template v-if="mode">
            <p>{{ trail.map(folderLabel).join(' / ') || (hermes?'选择开发目录，再进入要使用的子目录。':'选择电脑上的目录') }}</p>
            <button v-if="here && !here.root && !search.trim()" type="button" class="confirm"
              :disabled="busy||disabled" @click="register">将此文件夹添加为项目</button>
            <button v-for="dir in visibleFolders" :key="dir.key" type="button" class="row" :disabled="busy||disabled"
              @click="browse([...trail,dir])">
              <Folder :size="18"/>
              <span dir="auto">{{ dir.name }}<small v-if="rootLabels.has(dir.key)">{{ rootLabels.get(dir.key) }}</small></span>
              <ChevronRight :size="16"/>
            </button>
            <p v-if="search.trim() && !visibleFolders.length" role="status">没有匹配的文件夹</p>
            <p v-else-if="!folders.length">{{ here?'没有更多子目录':'没有可浏览的开发目录，请在电脑上配置 TAILAGENT_PROJECT_ROOTS。' }}</p>
            <p v-if="limited">目录较多，仅显示部分结果。</p>
          </template>
          <template v-else>
            <button v-if="!search.trim()" type="button" class="row" :disabled="busy||disabled" @click="browse()">
              <FolderOpen :size="18"/><span>添加已有项目</span><ChevronRight :size="16"/>
            </button>
            <p v-if="search.trim() && !filtered.length" role="status">没有匹配的项目</p>
            <h3 v-if="filtered.length">{{ hermes?'本次连接已选工作目录':'本次连接已选项目' }}</h3>
            <button v-for="project in filtered" :key="project.key" type="button" class="row"
              :aria-pressed="selected?.key===project.key" :disabled="busy||disabled" @click="selected=project">
              <Folder :size="18"/><span dir="auto">{{ project.name }}<small>{{ project.parent }}</small></span>
              <Check v-if="selected?.key===project.key" :size="18"/>
            </button>
          </template>
        </template>
      </div>
      <button v-if="panel==='projects'&&!mode&&selected" type="button" class="confirm"
        :disabled="busy||disabled" @click="start">在所选项目中新建会话</button>
    </dialog>
  </Teleport>
</template>

<style scoped>
.platform-panel {
  position:fixed; inset:auto 0 0; margin:0 auto; width:min(100%,31rem); max-width:100%;
  max-height:85vh; max-height:85dvh; overflow:hidden; color:var(--ink); background:var(--base);
  border:1px solid var(--line); border-bottom:none; border-radius:24px 24px 0 0; box-shadow:0 12px 42px #0003;
  padding:0 max(16px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));
  overflow-wrap:anywhere;
}
.platform-panel[open] { display:flex; flex-direction:column; }
.platform-panel::backdrop { background:#080c1259; }
@media (min-width:701px) {
  .platform-panel { inset:0; margin:auto; border-bottom:1px solid var(--line); border-radius:22px; }
}
header,button,dl div { display:flex; align-items:center; gap:10px; }
header { min-height:60px; flex-shrink:0; border-bottom:1px solid var(--line); }
h2 { flex:1; margin:0; font-size:17px; }
h3 { font-size:14px; margin:16px 0 6px; }
button { min-height:44px; min-width:44px; flex-shrink:0; border:0; border-radius:12px; padding:9px 11px;
  background:transparent; justify-content:center; font-size:14px; }
button:disabled { opacity:.5; }
button:not(:disabled):hover, .row[aria-pressed=true] { background:var(--control-active); }
.content { min-height:0; overflow:auto; overscroll-behavior:contain; padding:10px 3px; }
p,small,dt { font-size:13px; color:var(--muted); line-height:1.55; }
p { margin:8px 0; }
p[role=alert] { color:var(--ink); background:var(--control-active); padding:10px; border-radius:10px; }
.row { width:100%; text-align:start; }
.row span { flex:1; min-width:0; }
.row small { display:block; }
.content .confirm { width:100%; margin:10px 0; }
.confirm, .confirm:not(:disabled):hover { color:var(--base); background:var(--green); }
dl { margin:0; font-size:14px; }
dl div { justify-content:space-between; align-items:baseline; padding:9px 0; border-bottom:1px solid var(--line); }
dt { flex-shrink:0; }
dd { margin:0; text-align:end; }
</style>
