<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { beforeWebUpdate, type WorkspaceResume } from './updates'
import { ArrowLeft, ChevronRight, Folder, Pin, RefreshCw } from 'lucide-vue-next'
import { projectLabel, titleOf, type Thread, type Turn } from './thread'
import PlatformMenu from './PlatformMenu.vue'
import WaitingNotice from './WaitingNotice.vue'
import MessageBody from './MessageBody.vue'
import FloatingLinkPreview from './FloatingLinkPreview.vue'
import CopyAnswer from './CopyAnswer.vue'
import QuickSwitch from './QuickSwitch.vue'
import { takeVisitTarget, visit } from './recent'

const props=defineProps<{name:string;control:boolean;scope:string;resume?:WorkspaceResume;initialThread?:string;api:(path:string)=>Promise<any>}>()
const library=ref<HTMLElement>()
const resumed=props.resume?.view==='read'&&props.resume.scope===props.scope?props.resume:undefined
const emit=defineEmits<{take:[id?:string];home:[];selection:[id:string];control:[]}>()
const rows=ref<Thread[]>([]),turns=ref<Turn[]>([])
const waitingStatus=ref<string>()
const selected=ref(''),error=ref(''),loading=ref(false)
type Section = { key: string; title: string; path?: string; rows: Thread[] }
const sections = computed(() => {
  const pinned: Section = { key: 'pinned', title: '已置顶', rows: [] }
  const recent: Section = { key: 'recent', title: '最近会话', rows: [] }
  const projects = new Map<string, Section>()
  for (const row of rows.value) {
    if (row.pinned) pinned.rows.push(row)
    if (row.project) {
      const key = row.projectKey ? 'key:' + row.projectKey : 'path:' + row.project
      if (!projects.has(key)) projects.set(key, { key, title: projectLabel(row.project), path: row.project, rows: [] })
      projects.get(key)!.rows.push(row)
    } else if (!row.pinned) {
      recent.rows.push(row)
    }
  }
  return [pinned, ...projects.values(), recent].filter(section => section.rows.length)
})
const expanded = ref(new Map<string, boolean>())
function isExpanded(section: Section) {
  return expanded.value.get(section.key) ?? section.key === sections.value[0]?.key
}

let seq=0,timer=0,refreshing=false
function loadOpened(id: string) { return load(id, false, true) }
async function load(id='',quiet=false,opened=false){
  if(quiet&&refreshing)return
  refreshing=true
  const n=++seq
  if(id!==selected.value){turns.value=[];waitingStatus.value=undefined}
  selected.value=id
  if(!quiet)emit('selection',id)
  if(!quiet)loading.value=true
  try{
    const value=await props.api('/threads'+(id?'/'+encodeURIComponent(id):''))
    if(n!==seq)return
    if(id){
      turns.value=value.turns
      waitingStatus.value=value.waitingStatus
      const row = rows.value.find(item => item.id === id)
      if (opened && row && !row.sharedPin) visit('codex', id, titleOf(row))
    }
    else rows.value=value.threads
    error.value=''
  }catch(e){if(n===seq){turns.value=[];rows.value=[];error.value=e instanceof Error?e.message:'请重新连接副端。'}}
  finally{if(n===seq){loading.value=false;refreshing=false}}
}
const initialThread = props.initialThread||resumed?.id
const openingInitial = ref(!!initialThread)
async function loadInitial() {
  try {
    const initial = load()
    const request = seq
    await initial
    if (request !== seq || !initialThread || !rows.value.some(row => row.id === initialThread)) return
    await load(initialThread,false,takeVisitTarget('codex',props.scope,initialThread))
  } finally { openingInitial.value = false }
  await nextTick()
  if(library.value&&selected.value===resumed?.id&&Number.isFinite(resumed?.offset))library.value.scrollTop=resumed!.offset!
}
beforeWebUpdate(()=>openingInitial.value||loading.value?'正在读取会话，稍后自动更新':
  {view:'read',scope:props.scope,id:selected.value||undefined,offset:library.value?.scrollTop})
onMounted(()=>{void loadInitial();timer=window.setInterval(()=>{if(!document.hidden&&!openingInitial.value&&!loading.value)void load(selected.value,true)},5000)})
onBeforeUnmount(()=>{++seq;clearInterval(timer)})
</script>
<template>
  <main class="remote">
    <header>
      <button @click="selected?load():$emit('home')"><ArrowLeft :size="17"/>{{selected?'列表':'Windows'}}</button>
      <strong>{{name}}</strong>
      <button aria-label="刷新副端会话" @click="load(selected)"><RefreshCw :size="16"/></button>
    </header>
    <PlatformMenu/>
    <div class="info">
      <span v-if="control">电脑主控 · 接管后可以发送消息</span>
      <span v-else>只读授权 · 可查看 Codex 会话文字</span>
      <button v-if="control" @click="emit('take',selected||undefined)">接管设备</button>
      <button v-else @click="emit('control')">允许控制</button>
    </div>
    <WaitingNotice v-if="selected&&!error" :status="waitingStatus" :busy="loading" @refresh="load(selected)" />
    <div ref="library" class="library">
      <p v-if="error" role="alert">{{error}}</p>
      <p v-else-if="openingInitial || loading" role="status">正在同步…</p>
      <template v-else-if="selected">
        <section v-for="t of turns" :key="t.id">
          <article v-for="item of t.items" :key="item.id" :class="item.kind">
            <MessageBody :text="item.text"/>
            <CopyAnswer v-if="item.kind==='answer' && item.text" :text="item.text"/>
          </article>
        </section>
      </template>
      <template v-else>
        <section v-for="section of sections" :key="section.key" class="remote-section" :aria-label="section.title">
          <h2 v-if="!section.path"><Pin v-if="section.key === 'pinned'" :size="14" aria-hidden="true"/>{{ section.title }}</h2>
          <h2 v-else>
            <button type="button" class="project-toggle" :title="section.path" :aria-expanded="isExpanded(section)"
              @click="expanded.set(section.key, !isExpanded(section))">
              <Folder :size="16" aria-hidden="true"/>
              <span>{{ section.title }}</span>
              <small v-if="section.rows.some(row => row.running)">运行中</small>
              <small v-if="section.rows.some(row => row.unreadReply)">有未读</small>
              <ChevronRight :size="15" class="project-chevron" aria-hidden="true"/>
            </button>
          </h2>
          <template v-if="!section.path || isExpanded(section)">
            <button v-for="row of section.rows" :key="row.id" type="button" class="row" @click="loadOpened(row.id)">
              <span>
                {{ titleOf(row) }}
                <small v-if="!section.path && row.project">{{ projectLabel(row.project) }}</small>
              </span>
              <Pin v-if="section.path && row.pinned" :size="14" role="img" aria-label="已置顶"/>
              <small v-if="row.running" class="row-status">运行中</small>
              <small v-if="row.unreadReply" class="row-status">未读回复</small>
              <ChevronRight :size="16" aria-hidden="true"/>
            </button>
          </template>
        </section>
        <p v-if="!rows.length">暂无会话</p>
      </template>
    </div>
    <footer class="remote-tools">
      <QuickSwitch :current="selected" :items="rows" :ready="!openingInitial&&!loading&&!error" @select="loadOpened"/>
    </footer>
    <FloatingLinkPreview v-if="selected" :key="selected" :source="library" />
  </main>
</template>
<style scoped>
.remote{height:100dvh;margin:auto;max-width:780px;display:flex;flex-direction:column;color:var(--ink);background:var(--base);padding-top:env(safe-area-inset-top)}
header,.info,button{display:flex;align-items:center;justify-content:space-between;gap:7px}
header,.info{padding:6px 14px;min-height:46px}
button{background:none;border:0;color:var(--green);font-size:14px;padding:9px 5px}
strong,span{overflow-wrap:anywhere;min-width:0}
.info,small,p{font-size:12px;color:var(--muted)}
.info button{background:var(--control-active);border-radius:12px;padding:10px 14px}
.library{flex:1;overflow:auto;min-height:0;padding:0 16px 18px}
.remote-section{margin-bottom:14px}
.remote-section h2{display:flex;align-items:center;gap:7px;margin:0;color:var(--muted);font-size:13px;font-weight:600}
.project-toggle{width:100%;padding:10px 8px;background:var(--control);border-radius:10px;text-align:left}
.project-toggle span,.row>span{flex:1}
.project-toggle[aria-expanded=true] .project-chevron{transform:rotate(90deg)}
.project-toggle small,.row-status{margin:0;white-space:nowrap;color:var(--green)}
.row{padding:15px 4px;width:100%;border-bottom:1px solid var(--line);text-align:left;font-size:15px;color:inherit}
.row svg,.project-toggle svg{flex-shrink:0}
.remote-tools{flex:none;padding:4px 12px calc(4px + env(safe-area-inset-bottom));border-top:1px solid var(--line)}
small{display:block;margin-top:4px}article{font-size:15px;margin:12px 0;overflow-wrap:anywhere}.user{background:var(--control-active);padding:10px 16px;border-radius:16px 16px 3px 16px;margin-left:auto;width:fit-content;max-width:90%}
</style>
