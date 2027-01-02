<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import AgentIcon from './AgentIcon.vue'
import { platformKey, type Platform } from './platform'
import { acrossDevices, type RequestTarget } from './recent'
import { deviceKey } from './devices'
import { activityKey, type ActivityRow } from './activity'
import { projectLabel, type Thread } from './thread'
import { orderShortcuts } from './quickOrder'
import QuickSwipe from './QuickSwipe.vue'
import { protectedRow, useQuickDismissals, type QuickState } from './quickDismiss'
import { CornerUpLeft, MessagesSquare, X } from 'lucide-vue-next'

type Row = { id: string; title: string; project: string; updatedAt?: number; pinned?: boolean; running?: boolean; sharedPin?: boolean }
const props = defineProps<{
  current: string; items: Row[]
  unreadRows?: Thread[]; unreadCount?: number
  ready: boolean; disabled?: boolean
  openRequest?: (target:RequestTarget)=>void
  openReview?: (id:string)=>void
}>()
const emit = defineEmits<{ select: [id: string] }>()
const trigger = ref<HTMLButtonElement>()
const dialog = ref<HTMLDialogElement>()
const opened = ref(false)
const above = ref(true)
const hub = inject(platformKey)
const devices=inject(deviceKey)
const platform = hub?.current.value || 'codex'
const labels = { codex: 'Codex', hermes: 'Hermes', deepseek: 'DeepSeek', antigravity: 'Antigravity CLI', antigravitydesktop: 'Antigravity 桌面', dshphone: 'DSH Phone' }
const feed=inject(activityKey)
type Choice = Row & QuickState & { localUnread?: boolean; source?:string; visitOrder?: number; last?: boolean; platform: Platform; device?:string;host?:string;session?:string;live?:ActivityRow }
const visits=ref<ReturnType<typeof acrossDevices>>([])
const all=ref(false)
const query=ref('')
const here=computed(()=>devices?.current.value?.id||'')
const keyOf=(r:Choice)=>[r.device??here.value,r.platform,r.session||r.id].join(':')
const waitingLabels={waitingAnswer:'待答',waitingApproval:'待审批',waitingBoth:'待答和审批',waitingHermes:'在 Hermes 中确认'}
const needsAction=protectedRow
const progress=(r:ActivityRow)=>needsAction(r)||r.running||r.unreadReply||r.ended
const live=computed(()=>(feed?.rows.value||[]).filter(r=>
  needsAction(r)||r.device!==here.value||r.platform!==platform||r.id!==props.current))
const pending=computed(()=>live.value.filter(needsAction).length)
const count=computed(()=>live.value.filter(progress).length)
watch(()=>props.ready&&feed?.rows.value.find(r=>r.ended&&r.device===here.value&&r.platform===platform&&r.id===props.current),
  row=>{if(row)feed?.seen(row)},{immediate:true})
const time=(v=0)=>v<1e12?v*1000:v
function status(r:ActivityRow){
  if(r.attention==='waitingHermes'){
    if(r.waitKind==='clarify')return '待回答问题'
    if(r.waitKind==='approval')return '待审批'
    if(r.waitKind==='mixed')return '待答和审批'
  }
  if(r.attention)return waitingLabels[r.attention]
  if(r.reviewPending===true)return '待验收'
  if(r.running)return (r.phase||'运行中')+(r.tools?' · '+r.tools+' 个工具':'')
  return r.unreadReply?'新回复':r.ended?'已结束':''
}
const candidates=computed(()=>{
  if(!opened.value)return []
  const map=new Map<string,Choice>()
  for(const row of live.value)map.set(keyOf(row),{...row,live:row})
  for(const row of props.items){
    if(!row.id||row.sharedPin||row.id===props.current)continue
    const key=keyOf({...row,platform})
    const existing=map.get(key)
    map.set(key,existing?{...existing,pinned:row.pinned}:{...row,platform})
  }
  for(const row of props.unreadRows??[]){
    if(row.id===props.current)continue
    const key=keyOf({...row,platform})
    map.set(key,{...map.get(key),...row,platform,localUnread:true})
  }
  let first=true
  for(const [visitOrder,visit] of visits.value.entries()){
    const sameDevice=visit.device===undefined||visit.device===here.value
    const sameWorkspace=sameDevice&&visit.platform===platform
    if(sameWorkspace&&visit.id===props.current)continue
    if(visit.device!==undefined&&!devices)continue
    const shortcut={
      id:visit.alias,session:visit.id,title:visit.title,project:'',platform:visit.platform,
      device:visit.device,host:visit.host
    }
    const key=keyOf(shortcut)
    const existing=map.get(key)
    if(existing?.visitedAt!==undefined)continue
    if(!existing&&(sameWorkspace||visit.device===undefined&&
      (!hub||visit.platform!=='codex'&&!hub.installed.value.includes(visit.platform))))continue
    map.set(key,{...(existing??shortcut),visitedAt:visit.at,source:visit.source,visitOrder,last:first})
    first=false
  }
  return [...map.values()].sort((a,b)=>time(b.updatedAt)-time(a.updatedAt))
})
const {dismiss,visible}=useQuickDismissals(candidates,r=>JSON.stringify([r.source,keyOf(r)]))
const choices=computed(()=>{
  const rows=orderShortcuts(all.value?candidates.value:candidates.value.filter(visible),all.value)
  if(all.value){
    const q=query.value.trim().toLowerCase()
    return rows.filter(r=>[r.title,r.host,labels[r.platform],r.project,r.live?.access,r.live&&status(r.live)].join(' ').toLowerCase().includes(q))
  }
  const unread = candidates.value.filter(r=>r.localUnread && visible(r) && !rows.includes(r))
  return [...rows,...unread]
})
function position() {
  const el = dialog.value, button = trigger.value
  if (!el?.open || !button) return
  const area = window.visualViewport
  const bounds = button.getBoundingClientRect()
  const top = (area?.offsetTop || 0) + 8
  const bottom = top + (area?.height || innerHeight) - 16
  const left = (area?.offsetLeft || 0) + 10
  const right = left + (area?.width || innerWidth) - 20
  const below = bottom - bounds.bottom - 6
  const over = bounds.top - top - 6
  el.style.maxWidth = Math.max(1, right - left) + 'px'
  above.value = below < el.scrollHeight + 2 && over > below
  el.style.maxHeight = Math.max(1, Math.min(480,above.value ? over : below)) + 'px'
  el.style.left = Math.max(left, Math.min(right - el.offsetWidth, bounds.left - 4)) + 'px'
  el.style.top = (above.value ? Math.max(top, bounds.top - el.offsetHeight - 6) : bounds.bottom + 6) + 'px'
}
function listeners(add: boolean) {
  const method = add ? 'addEventListener' : 'removeEventListener'
  window[method]('resize', position)
  window.visualViewport?.[method]('resize', position)
  window.visualViewport?.[method]('scroll', position)
}
async function show() {
  if (props.disabled || opened.value) return
  visits.value = acrossDevices(platform)
  all.value=false
  query.value=''
  feed?.focus(true)
  opened.value = true
  await nextTick()
  if (!opened.value || !dialog.value) return
  dialog.value.showModal()
  position()
  listeners(true)
  await nextTick()
  const el = dialog.value
  if (!el?.open) return
  const active = el.querySelector<HTMLButtonElement>('.quick-row[data-first="true"]')
  active?.focus({ preventScroll: true })
  el.scrollTop = 0
}
function close() {
  if(opened.value)feed?.focus(false)
  opened.value = false
  listeners(false)
  if (dialog.value?.open) dialog.value.close()
}
function outside(e: MouseEvent) {
  const b = dialog.value?.getBoundingClientRect()
  if (b && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)) close()
}
function pick({id, platform: dest, device,live,sharedPin}: Choice) {
  if (!opened.value || props.disabled) return
  close()
  if(sharedPin){
    if(props.unreadRows?.some(row=>row.id===id&&row.sharedPin&&row.pinned))emit('select', id)
    return
  }
  if(live){
    if(device===here.value&&dest===platform&&live.request&&props.openRequest){
      props.openRequest(live.request)
      return
    }
    if(device===here.value&&dest===platform&&!live.attention&&live.reviewPending===true&&props.openReview){
      props.openReview(id)
      return
    }
    if(device===here.value&&dest===platform&&id===props.current&&dest!=='codex')return
    if(device===here.value&&dest===platform&&props.items.some(r=>r.id===id&&!r.sharedPin))emit('select',id)
    else feed?.select(live)
    return
  }
  if(device!==undefined){devices?.jump(device,dest,id);return}
  if (dest !== platform) { hub?.choose(dest, id); return }
  if (id !== props.current && props.items.some(row => row.id === id && !row.sharedPin)) emit('select', id)
}
watch(() => props.current, close)
watch([choices,()=>feed?.note.value],()=>{if(opened.value)void nextTick(position)})
watch(()=>feed?.rows.value,()=>{if(opened.value)visits.value=acrossDevices(platform)})
watch(() => props.disabled, disabled => { if (disabled) close() })
onBeforeUnmount(close)
</script>

<template>
  <button type="button" class="quick-trigger" ref="trigger" aria-label="快速切换会话" title="快速切换会话"
    aria-haspopup="dialog" :aria-expanded="opened" :disabled="disabled" @click="show">
    <MessagesSquare :size="19" :stroke-width="1.8" aria-hidden="true" />
    <span v-if="unreadCount" class="reply-count" role="status" :aria-label="unreadCount+' 条会话有未读回复'">{{ unreadCount>99?'99+':unreadCount }}</span>
    <span v-else-if="pending" class="quick-count waiting-count" role="status" :aria-label="pending+' 条会话待处理'">{{ pending>99?'99+':pending }}</span>
    <span v-else-if="count" class="quick-count" role="status" :aria-label="count+' 条会话有进度'">{{ count>99?'99+':count }}</span>
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="quick-panel" aria-label="常用会话" @click.self="outside" @cancel.prevent="close">
      <header><span>{{ feed?'会话与进度':'最近会话' }}</span>
        <span v-if="pending" class="waiting-total">待处理 {{ pending }}</span>
        <button class="quick-filter" type="button" @click="all=!all;query='';dialog?.scrollTo(0,0)">{{ all?'返回常用':'全部会话' }}</button>
        <button type="button" aria-label="关闭常用会话" @click="close"><X :size="16" /></button></header>
      <input v-if="all" v-model="query" type="search" placeholder="搜索设备、平台、项目或会话" aria-label="搜索全部会话" />
      <div v-if="feed?.note.value" class="quick-empty" role="status">{{feed.note.value}}</div>
      <div v-if="!choices.length" class="quick-empty">{{ feed?.loading.value?'正在同步…':query?'没有匹配的会话':'暂无其他会话' }}</div>
      <QuickSwipe v-for="(row,index) in choices" :key="keyOf(row)" :title="row.title"
        :enabled="!all && !needsAction(row) && !row.sharedPin" @dismiss="dismiss(row)">
        <button type="button" class="quick-row" :data-first="index===0"
          :class="{ previous: row.last, waiting: row.live && needsAction(row.live) }" @click="pick(row)">
          <CornerUpLeft v-if="row.last" :size="13" aria-label="上次" />
          <AgentIcon v-if="all" :name="row.platform" />
          <span class="quick-name">{{ row.title || '未命名会话' }}
            <small v-if="row.localUnread && !needsAction(row)"><b>新回复</b>{{ row.sharedPin ? '其他账号 · 共享置顶' : '' }}</small>
            <small v-else-if="row.live && (progress(row.live)||all)">
              <b v-if="progress(row.live)" :class="{running:row.running&&!needsAction(row.live)}">{{ status(row.live) }}</b>
              {{ row.project||needsAction(row.live) ? projectLabel(row.project||'') : '' }}
            </small>
          </span>
          <span class="quick-source">
            <span class="quick-tag" :class="row.platform"><span v-if="row.host || devices?.current.value">{{ row.host || 'Mac' }}</span>{{ labels[row.platform] }}</span>
            <small v-if="row.live?.access">{{ row.live.access }}</small>
          </span>
        </button>
      </QuickSwipe>
    </dialog>
  </Teleport>
</template>

<style scoped>
button.quick-trigger {
  position: relative; display: inline-grid; place-items: center; background: transparent; color: var(--green);
  height: 42px; width: 40px; flex: 0 0 40px; border: 0; padding: 0; border-radius: 12px; touch-action: manipulation;
}
.quick-trigger::before { content: ''; position: absolute; inset: 4px 3px; border-radius: 11px; background: var(--control); }
.quick-trigger svg { position: relative; }
.quick-count{position:absolute;top:0;right:-3px;background:var(--green);color:var(--base);border-radius:10px;padding:2px 5px;font-size:10px;font-weight:700;line-height:13px}
.quick-panel .quick-filter{width:auto;margin-left:auto;padding:0 10px;color:var(--green);font-size:12px}
.quick-panel input{box-sizing:border-box;width:100%;border:0;border-radius:10px;padding:10px 12px;color:inherit;background:var(--control);font-size:16px}
.quick-empty{padding:9px 11px;font-size:12px;color:var(--muted)}
.quick-name small{display:block;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--muted);margin-top:4px}
.quick-name b{color:var(--green);margin-right:7px;font-weight:600}
.quick-name .running:before{content:'';display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;margin-right:4px;vertical-align:1px}
.quick-trigger[aria-expanded=true]::before,.quick-trigger:active::before { background: var(--control-active); }
.quick-panel {
  position: fixed; inset: auto; margin: 0; width: min(365px, 92vw); padding: 5px;
  border: 1px solid var(--line); border-radius: 18px; box-sizing: border-box;
  background: var(--raised); color: var(--ink); box-shadow: 0 8px 36px #0a262625, 0 2px 7px #0a262611;
  overflow: auto; overscroll-behavior: contain;
}
.quick-panel::backdrop { background: rgba(10,28,26,.12); }
.quick-panel header { position:sticky;z-index:1;top:-5px;background:var(--raised);padding: 0 0 0 11px; display: flex; align-items: center; justify-content: space-between; color: var(--muted); font-size: 12px; font-weight: 550; }
.quick-panel button { display: flex; align-items: center; border: 0; background: transparent; color: inherit; touch-action: manipulation; }
.quick-panel header button { width: 36px; height: 34px; justify-content: center; border-radius: 10px; }
.quick-panel .quick-row { width: 100%; min-height: 44px; padding: 7px 11px; gap: 10px; border-radius: 12px; text-align: left; font-size: 14px; }
.quick-name,.quick-project { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.quick-name { flex: 1; font-weight: 500; }
.quick-project { color: var(--muted); font-size: 11px; max-width: 32%; }
.quick-source { max-width:49%; display:grid; justify-items:end; gap:3px; min-width:0; grid-template-columns:minmax(0,1fr); }
.quick-source small { color:var(--muted); font-size:11px; text-align:right; }
.quick-tag { max-width:100%; box-sizing:border-box; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--green); font-size: 11px; font-weight: 550; border-radius: 7px; padding: 4px 7px; background: color-mix(in srgb,currentColor 8%,transparent); }
.quick-tag.hermes { color: light-dark(#8a5218,#efbd82); }
.quick-tag{display:flex;align-items:center;gap:4px}
.quick-tag>span{overflow:hidden;text-overflow:ellipsis;font-weight:400}
.quick-tag>span::after{content:' ·'}
.quick-tag.antigravity, .quick-tag.antigravitydesktop { color: light-dark(#6742ae,#c7afff); }
.quick-tag.deepseek { color: light-dark(#385ba9,#9bbafa); }
.quick-panel .previous { background: var(--control-active); color: var(--green); }
.quick-trigger .waiting-count { background: light-dark(#984600,#ffc582); color: light-dark(white,#3a2109); }
.waiting-total,.waiting .quick-name b { color: light-dark(#934400,#ffc582); font-weight: 650; }
.waiting-total { margin-left: 8px; }
.quick-panel .waiting { color: var(--ink); background: light-dark(#fff5e7,#392c20); }
.quick-panel .quick-swipe:has(.waiting) + .quick-swipe:has(.waiting) { margin-top: 3px; }
.quick-panel button:active { background: var(--control-hover); }
.quick-panel button:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }
</style>
