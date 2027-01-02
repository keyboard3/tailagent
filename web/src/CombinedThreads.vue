<script setup lang="ts">
import { computed, inject, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { ChevronDown, ChevronRight, Folder, LoaderCircle, MessageSquare, Pin, Plus, SquarePen, X } from 'lucide-vue-next'
import { activityKey, rowKey, type ActivityRow, type DeviceCatalog } from './activity'
import { deviceKey } from './devices'
import { platformKey, agentLabels, type External } from './platform'
import { deviceLabels, deviceProjects, type SidebarProject } from './sidebarProjects'
import { useProjectPreview } from './projectPreview'
import { projectLabel, showPinAction, titleOf, type Thread } from './thread'
import AgentIcon from './AgentIcon.vue'
import PinnedThreadRow from './PinnedThreadRow.vue'
import PinButton from './PinButton.vue'
import { usePlatformPins } from './platformPins'
import ProjectRemove from './ProjectRemove.vue'

const props=defineProps<{
  narrow:boolean
  scope:string; selected?:string; disabled:boolean; localRows?:Thread[]; projects?:SidebarProject[]
  pinOrder?:string[]; pinning?:string; more?:boolean; loadingMore?:boolean; listError?:string; pinError?:string
  api?:(path:string,body?:Record<string,unknown>)=>Promise<any>; canRemoveProjects?:boolean
}>()
const emit=defineEmits<{open:[row:ActivityRow]; togglePin:[row:ActivityRow]; movePin:[id:string,step:-1|1]; create:[key:string]; more:[]; projectRemoved:[]}>()
const devices=inject(deviceKey)!
const feed=inject(activityKey)!
const hub=inject(platformKey)!
const pins=usePlatformPins()
const agent=computed(()=>devices.filter.value)
const mixed=computed(()=>agent.value==='all')
const here=computed(()=>devices.current.value?.id??'')
const within=(device:string)=>devices.all.value||device===here.value
const catalogs=computed(()=>feed.catalogs.value.filter(c=>within(c.device)).map(c=>
  c.scope===props.scope&&props.projects?{...c,projects:props.projects,more:!!props.more}:c))
const activeCatalog=(c:DeviceCatalog)=>c.device===here.value&&c.scope===props.scope&&hub.current.value==='codex'
const paginated=computed(()=>mixed.value||agent.value==='codex'?catalogs.value.filter(c=>c.more):[])
const loadingPage=(c:DeviceCatalog)=>activeCatalog(c)?props.loadingMore:feed.paging.get(c.scope)==='loading'
function moreFor(c:DeviceCatalog){
  if(activeCatalog(c))emit('more')
  else void feed.loadMore(c)
}
const labels=computed(()=>deviceLabels([...catalogs.value,...feed.rows.value]))
const host=(device:string)=>labels.value.get(device)
const current=(r:ActivityRow)=>r.device===here.value&&r.platform===hub.current.value&&r.scope===props.scope
const selected=(r:ActivityRow)=>current(r)&&r.id===props.selected
const recent=(r:Thread)=>r.recencyAt??r.updatedAt??0
const rows=computed(()=>{
  const visible=feed.rows.value.filter(r=>within(r.device)&&(mixed.value||agent.value===r.platform))
  const combined=new Map(visible.map(r=>[rowKey(r),r.platform==='codex'?r:pins.withPin(r.scope,r.platform,r)]))
  if(mixed.value||agent.value==='codex'){
    for(const source of catalogs.value){
      const local=activeCatalog(source)&&props.localRows
      // Activity intentionally excludes other accounts. Restore only their pinned list rows.
      const threads=local||source.pages.flatMap((p,index)=>index?p.threads:p.threads.filter(t=>t.sharedPin))
      if(local)for(const r of visible)if(current(r))combined.delete(rowKey(r))
      const ids=new Set<string>()
      for(const thread of threads){
        if((thread.sharedPin&&!thread.pinned)||ids.has(thread.id))continue
        ids.add(thread.id)
        const row:ActivityRow={...thread,platform:'codex',device:source.device,host:source.host,scope:source.scope}
        const key=rowKey(row)
        const previous=combined.get(key)
        if(local||!previous)combined.set(key,{...previous,...row,unreadReply:thread.unreadReply})
      }
    }
  }
  return [...combined.values()]
})
const folders=computed(()=>mixed.value||agent.value==='codex'?deviceProjects(catalogs.value,[...rows.value].sort((a,b)=>recent(b)-recent(a)),projectLabel):[])
const preview=useProjectPreview(devices.previewKeys)
const list=ref<HTMLElement>()
const scrollKey=computed(()=>JSON.stringify([devices.all.value?'all':props.scope,agent.value]))
function rememberScroll(){
  const el=list.value
  if(el?.clientHeight)devices.scrollOffsets.set(scrollKey.value,el.scrollTop)
}
function restoreScroll(){
  const el=list.value
  if(el?.clientHeight)el.scrollTop=devices.scrollOffsets.get(scrollKey.value)??0
}
let observer:ResizeObserver|undefined
onMounted(()=>{
  restoreScroll()
  // A mobile drawer may still be hidden when its workspace mounts.
  observer=new ResizeObserver(restoreScroll)
  if(list.value)observer.observe(list.value)
})
watch(scrollKey,restoreScroll,{flush:'post'})
onBeforeUnmount(()=>{
  observer?.disconnect()
  rememberScroll()
})
const expanded=devices.expanded
function toggle(key:string){if(!expanded.delete(key))expanded.add(key)}
const showAll=computed(()=>expanded.has('projects'))
const showPins=computed(()=>expanded.has('pins'))
const visibleFolders=computed(()=>(showAll.value?folders.value:folders.value.slice(0,5)).map(p=>({
  ...p, preview:preview.preview(p.identity,p.rows,p.source.scope===props.scope?props.selected:undefined)
})))
const groups=computed(()=>[
  {name:'处理中',rows:props.narrow?rows.value.filter(r=>r.running).sort((a,b)=>recent(b)-recent(a)):[]},
  {name:'未读回复',rows:rows.value.filter(r=>!r.running&&r.unreadReply).sort((a,b)=>recent(b)-recent(a))},
  {name:'已置顶',rows:rows.value.filter(r=>r.pinned)},
  {name:'项目',rows:[] as ActivityRow[]},
  {name:'最近会话',rows:rows.value.filter(r=>!r.pinned&&(r.running?!props.narrow:!r.unreadReply)).sort((a,b)=>recent(b)-recent(a))}
].filter(g=>g.name==='项目'?folders.value.length:g.rows.length))
const dates=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
function date(t:number){return t?dates.format(t>1e12?t:t*1000):''}
function open(row:ActivityRow){
  if(props.disabled)return
  if(current(row))emit('open',row)
  else feed.select(row)
}
function pinTarget(row:ActivityRow){
  if(row.platform!=='codex')return {...row,canPin:true,pinned:!!row.pinned}
  return current(row)?row:{...row,canPin:undefined}
}
function togglePin(row:ActivityRow){
  if(props.disabled||props.pinning||(row.platform==='codex'&&!current(row)))return
  if(row.platform!=='codex')pins.setPin(row.scope,row.platform,row.id,!row.pinned)
  else if(showPinAction(row))emit('togglePin',row)
}
const dialog=ref<HTMLDialogElement>()
function create(source:DeviceCatalog,key=''){
  dialog.value?.close()
  if(source.scope===props.scope&&hub.current.value==='codex')emit('create',key)
  else devices.start(source.device,source.scope,key)
}
const external=computed(()=>within('')?devices.installed.value.filter(n=>n!=='antigravitydesktop'&&(mixed.value||agent.value===n)):[])
function createExternal(name:External){
  dialog.value?.close()
  devices.startExternal(name)
}
</script>
<template>
  <button v-if="agent!=='antigravitydesktop'" type="button" class="phone-new-action" :disabled="disabled" @click="dialog?.showModal()"><SquarePen :size="17"/>新建会话</button>
  <dialog ref="dialog" class="new-destination" aria-label="选择执行设备和智能体" @click.self="dialog?.close()">
    <div>
      <header>新建会话<button aria-label="关闭" @click="dialog?.close()"><X :size="16"/></button></header>
      <template v-if="mixed||agent==='codex'">
        <button v-for="c of catalogs" :key="c.scope" @click="create(c)"><AgentIcon name="codex"/>Codex<small>{{ host(c.device) }}</small></button>
      </template>
      <button v-for="name of external" :key="name" @click="createExternal(name)"><AgentIcon :name="name"/>{{ agentLabels[name] }}<small>{{ host('') }}</small></button>
      <p v-if="!external.length&&(!catalogs.length||(!mixed&&agent!=='codex'))">当前没有可用的执行设备。</p>
    </div>
  </dialog>
  <nav ref="list" @scroll.passive="rememberScroll" class="phone-thread-list combined-list" :aria-label="devices.all.value?'全部设备会话':'全部智能体会话'">
    <p v-if="agent==='antigravity'" class="phone-list-note">在电脑上运行 agy，输入 /resume，在 Other 中导入桌面会话后刷新。续聊只更新 CLI 副本。</p>
    <p v-if="agent==='antigravitydesktop'" class="phone-list-note">这里显示桌面原会话。请在电脑上新建会话、审批或停止任务。</p>
    <p v-if="listError" class="phone-list-note" role="status">{{listError}}</p>
    <p v-if="pinError" class="phone-list-note" role="status">{{pinError}}</p>
    <p v-if="pins.pinError.value" class="phone-list-note" role="alert">{{pins.pinError.value}}</p>
    <p v-if="feed.note.value" class="phone-list-note">{{ feed.note.value }}</p>
    <p v-if="!groups.length" class="phone-list-note">{{feed.loading.value?'正在同步设备…':'暂无可用会话'}}</p>
    <section v-for="g of groups" :key="g.name" class="phone-group" :data-group="g.name">
      <h3 v-if="g.name==='已置顶'"><button class="fold" :aria-expanded="!expanded.has('hidePins')" @click="toggle('hidePins')">已置顶<ChevronDown :size="13"/></button></h3>
      <h3 v-else>{{ g.name }}</h3>
      <template v-if="g.name==='项目'">
        <div v-for="p in visibleFolders" :key="p.identity" class="phone-folder">
          <div class="phone-folder-bar">
            <button class="phone-folder-toggle" :aria-expanded="expanded.has(p.identity)" @click="toggle(p.identity)">
              <ChevronRight :size="14"/><Folder :size="16"/><strong>{{p.name}}</strong><small v-if="devices.all.value" class="host">{{host(p.source.device)}}</small>
              <small v-if="p.rows.length||!p.source.more">{{p.rows.length}}</small>
            </button>
            <button class="phone-icon phone-folder-add" :disabled="disabled" :aria-label="'在 '+host(p.source.device)+' 的 '+p.name+' 新建会话'" @click="create(p.source,p.key)"><Plus :size="17"/></button>
            <ProjectRemove v-if="props.api && props.canRemoveProjects && activeCatalog(p.source) && !p.source.device && p.source.scope===props.scope && p.source.projects.some(project=>project.key===p.key)"
              :api="props.api" :project="p" @removed="emit('projectRemoved')" />
          </div>
          <div v-if="expanded.has(p.identity)" class="phone-folder-list">
            <p v-if="!p.rows.length" class="phone-list-note">{{p.source.more?'当前页暂无会话':'暂无聊天'}}</p>
            <div v-for="r in p.preview.visible" :key="rowKey(r)" class="folder-session">
              <button class="phone-folder-thread" :aria-current="selected(r)||undefined" :disabled="disabled" @click="open(r)">
                <Pin v-if="r.pinned" :size="13"/><span>{{titleOf(r)}}</span><time>{{date(r.updatedAt)}}</time>
              </button>
              <PinButton v-if="!narrow" :thread="pinTarget(r)" :busy="disabled||!!pinning" :waiting="current(r)&&pinning===r.id" @toggle="togglePin(r)" />
            </div>
            <button v-if="p.preview.hidden" class="phone-more" @click="preview.toggle(p.identity)">{{p.preview.open?'收起会话':'展开更多（'+p.preview.hidden+'）'}}</button>
          </div>
        </div>
        <button v-if="folders.length>5" class="phone-more" @click="toggle('projects')">{{showAll?'收起项目':'查看全部 '+folders.length+' 个项目'}}</button>
      </template>
      <template v-else-if="g.name==='已置顶'">
        <template v-if="!expanded.has('hidePins')">
          <PinnedThreadRow v-for="r in showPins?g.rows:g.rows.slice(0,5)" :key="rowKey(r)"
            :thread="r.platform!=='codex'?{...r,canPin:false}:current(r)?r:{...r,canPin:undefined}" :selected="selected(r)" :disabled="disabled"
            :busy="disabled||!!pinning" :waiting="current(r)&&pinning===r.id" :running="!!r.running" :unread="!!r.unreadReply"
            :pin-order="current(r)?pinOrder:undefined" @move="emit('movePin',r.id,$event)"
            @select="open(r)" @toggle-pin="togglePin(r)">
            <template #icon><AgentIcon v-if="mixed" :name="r.platform" :title="agentLabels[r.platform]"/></template>
            <template #device><time v-if="devices.all.value" class="host">{{host(r.device)}}</time></template>
          </PinnedThreadRow>
          <button v-if="g.rows.length>5" class="phone-more" @click="toggle('pins')">{{showPins?'收起置顶':'查看全部 '+g.rows.length+' 条置顶'}}</button>
        </template>
      </template>
      <template v-else>
        <PinnedThreadRow v-if="g.name==='处理中'" v-for="r in g.rows" :key="rowKey(r)"
          :thread="pinTarget(r)" :selected="selected(r)" :disabled="disabled" :busy="disabled||!!pinning"
          :waiting="current(r)&&pinning===r.id" :running="!!r.running" :unread="!!r.unreadReply"
          @select="open(r)" @toggle-pin="togglePin(r)">
          <template #icon><AgentIcon v-if="mixed" :name="r.platform" :title="agentLabels[r.platform]"/></template>
          <template #device><time v-if="devices.all.value" class="host">{{host(r.device)}}</time><time v-else>{{date(r.updatedAt)}}</time></template>
        </PinnedThreadRow>
        <div v-else v-for="r in g.rows" :key="rowKey(r)" class="phone-row">
          <button class="phone-thread" :aria-current="selected(r)||undefined" :disabled="disabled" @click="open(r)">
            <LoaderCircle v-if="r.running" class="phone-spin" :size="16" aria-label="处理中"/>
            <AgentIcon v-else-if="mixed" :name="r.platform" :title="agentLabels[r.platform]"/>
            <span v-else-if="r.unreadReply" class="phone-unread"></span>
            <MessageSquare v-else :size="16"/>
            <span class="phone-thread-copy"><strong>{{titleOf(r)}}</strong>
              <small>{{[mixed?agentLabels[r.platform]:r.project&&projectLabel(r.project),devices.all.value&&host(r.device)].filter(Boolean).join(' · ')}}</small>
            </span>
            <time>{{date(r.updatedAt)}}</time>
          </button>
          <PinButton v-if="!narrow" :thread="pinTarget(r)" :busy="disabled||!!pinning" :waiting="current(r)&&pinning===r.id" @toggle="togglePin(r)" />
        </div>
      </template>
    </section>
    <button v-for="c in paginated" :key="c.scope" class="phone-more" :disabled="disabled||loadingPage(c)" @click="moreFor(c)">
      {{loadingPage(c)?'加载中…':(!activeCatalog(c)&&feed.paging.get(c.scope))||'加载更多会话'}} · {{host(c.device)}}
    </button>
    <p v-if="devices.all.value&&agent!=='codex'" class="phone-list-note">除 Codex 外，仅显示当前入口已连接的智能体会话。</p>
  </nav>
</template>
<style scoped>
.combined-list { --phone-muted:var(--muted); }
.phone-new-action { width:calc(100% - 24px); margin:0 12px; padding-inline:9px; min-height:48px; border-bottom:1px solid var(--line); border-radius:0; }
.host { max-width:36%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.fold { background:none; border:0; padding:0; color:inherit; font:inherit; display:flex; align-items:center; gap:5px; }
.fold[aria-expanded=false] svg { transform:rotate(-90deg); }
.new-destination { margin:auto; background:var(--raised); color:var(--ink); padding:8px; width:min(340px,90vw); border:1px solid var(--line); border-radius:16px; }
.new-destination button,.new-destination header { display:flex; align-items:center; gap:10px; min-height:44px; padding:0 12px; }
.new-destination button { background:none; color:inherit; border:0; font-size:14px; width:100%; border-radius:9px; }
.new-destination header { justify-content:space-between; font-weight:600; }
.new-destination header button { width:auto; }
.new-destination button:hover { background:var(--control-hover); }
.new-destination small { margin-left:auto; color:var(--muted); }
</style>
