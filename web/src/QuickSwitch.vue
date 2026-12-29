<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import AgentIcon from './AgentIcon.vue'
import { platformKey, type Platform } from './platform'
import { acrossDevices, visit, type RequestTarget } from './recent'
import { deviceKey } from './devices'
import { activityKey, type ActivityRow } from './activity'
import { projectLabel } from './thread'
import { CornerUpLeft, MessagesSquare, X } from 'lucide-vue-next'

type Row = { id: string; title: string; project: string; updatedAt?: number; pinned?: boolean; running?: boolean; sharedPin?: boolean }
type Visit = { id: string; at: number }
const props = defineProps<{
  current: string; items: Row[]; storage: string; previous?: string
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
const labels = { codex: 'Codex', hermes: 'Hermes', deepseek: 'DeepSeek' }
const feed=inject(activityKey)
type Choice = Row & { last: boolean; platform: Platform; device?:string;host?:string;session?:string;live?:ActivityRow }
const local=ref<Choice[]>([])
const all=ref(false)
const query=ref('')
const here=computed(()=>devices?.current.value?.id||'')
const keyOf=(r:Choice)=>[r.device??here.value,r.platform,r.session||r.id].join(':')
const waitingLabels={waitingAnswer:'待答',waitingApproval:'待审批',waitingBoth:'待答和审批',waitingHermes:'在 Hermes 中确认'}
const needsAction=(r:ActivityRow)=>!!r.attention||r.reviewPending===true
const progress=(r:ActivityRow)=>needsAction(r)||r.running||r.unreadReply||r.ended
const live=computed(()=>(feed?.rows.value||[]).filter(r=>
  needsAction(r)||r.device!==here.value||r.platform!==platform||r.id!==props.current))
const pending=computed(()=>live.value.filter(needsAction).length)
const count=computed(()=>live.value.filter(progress).length)
watch(()=>props.ready&&feed?.rows.value.find(r=>r.ended&&r.device===here.value&&r.platform===platform&&r.id===props.current),
  row=>{if(row)feed?.seen(row)},{immediate:true})
const time=(v=0)=>v<1e12?v*1000:v
function status(r:ActivityRow){
  if(r.attention)return waitingLabels[r.attention]
  if(r.reviewPending===true)return '待验收'
  if(r.running)return (r.phase||'运行中')+(r.tools?' · '+r.tools+' 个工具':'')
  return r.unreadReply?'新回复':r.ended?'已结束':''
}
const choices=computed(()=>{
  if(!opened.value)return []
  const map=new Map(local.value.map(r=>[keyOf(r),r]))
  const sorted=live.value.slice().sort((a,b)=>time(b.updatedAt)-time(a.updatedAt))
  for(const row of sorted){
    const choice={...row,live:row,last:false}
    const key=keyOf(choice)
    choice.last=!!map.get(key)?.last
    map.set(key,choice)
  }
  // Map replacement keeps the insertion order of recent shortcuts. Rank
  // the merged rows so a recent visit cannot outrank a pending request.
  const priority=(r:Choice)=>r.live?.attention?2:r.live?.reviewPending===true?1:0
  const rows=[...map.values()].sort((a,b)=>priority(b)-priority(a))
  if(all.value){
    const q=query.value.trim().toLowerCase()
    return rows.filter(r=>[r.title,r.host,labels[r.platform],r.project,r.live?.access,r.live&&status(r.live)].join(' ').toLowerCase().includes(q))
  }
  const active=(r:Choice)=>r.live?!!progress(r.live):!!r.running
  const recent=rows.filter(r=>!active(r))
  // Keep a shortcut to each connected device/platform even without a prior visit.
  const seen=new Set<string>()
  const shortcuts=recent.filter((r,i)=>{
    const key=(r.device??here.value)+':'+r.platform
    const keep=i<4||!seen.has(key)
    seen.add(key)
    return keep
  })
  return [...rows.filter(active),...shortcuts]
})
watch(() => props.ready && props.items.find(row => !row.sharedPin && row.id === props.current),
  (row, old) => { if (row && row.id !== (old && old.id)) visit(platform, row.id, row.title || '未命名会话') }, { immediate: true })
const age = 7 * 24 * 3600_000
let visits: Visit[] = []
function read() {
  const now = Date.now()
  let saved: unknown = visits
  if (props.storage) {
    try { saved = JSON.parse(localStorage.getItem(props.storage) || '[]') } catch { /* session memory */ }
  }
  return Array.isArray(saved) ? saved.filter((v): v is Visit => v && typeof v.id === 'string' &&
    v.id.length < 150 && Number.isFinite(v.at) && v.at <= now && now - v.at < age).slice(0, 32) : []
}
watch(() => props.storage, () => { visits = []; close() })
watch(() => props.ready ? props.current : '', id => {
  if (!id) return
  visits = read()
  if (visits[0]?.id === id) return
  visits = [{ id, at: Date.now() }, ...visits].slice(0, 32)
  if (props.storage) {
    try { localStorage.setItem(props.storage, JSON.stringify(visits)) } catch { /* private browsing */ }
  }
}, { immediate: true })

function shortlist() {
  const available = new Map<string, Row>()
  for (const row of props.items) {
    if (row.id && row.id !== props.current && !row.sharedPin && !available.has(row.id)) available.set(row.id, row)
  }
  const counts = new Map<string, number>()
  for (const visit of read()) {
    if (available.has(visit.id)) counts.set(visit.id, (counts.get(visit.id) || 0) + 1)
  }
  const last = props.previous && available.has(props.previous) ? props.previous : counts.keys().next().value
  const used = [...counts.keys()].sort((a,b) => counts.get(b)! - counts.get(a)!)
  const others = [...available.values()].sort((a,b) => Number(!!b.running)-Number(!!a.running) ||
    Number(!!b.pinned)-Number(!!a.pinned) || (b.updatedAt || 0)-(a.updatedAt || 0))
  const ids = new Set([...(last ? [last] : []), ...used, ...others.map(r => r.id)])
  const merged: Choice[] = []
  for (const v of acrossDevices()) {
    if (v.device!==undefined && devices) {
      merged.push({id:v.alias,session:v.id,title:v.title,project:'',platform:v.platform,device:v.device,host:v.host,last:!merged.length})
    } else if (v.platform === platform) {
      const id = v.id
      if (id && available.has(id)) {
        merged.push({ ...available.get(id)!, platform, last: !merged.length })
        ids.delete(id)
      }
    } else if (hub && (v.platform === 'codex' || hub.installed.value.includes(v.platform))) {
      merged.push({ id: v.alias, session:v.id, title: v.title, project: '', platform: v.platform, last: !merged.length })
    }
  }
  for (const id of ids) merged.push({ ...available.get(id)!, platform, last: !merged.length && id === last })
  return merged.slice(0,4)
}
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
  local.value = shortlist()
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
function pick({id, platform: dest, device,live}: Choice) {
  if (!opened.value || props.disabled) return
  close()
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
watch(()=>feed?.rows.value,()=>{if(opened.value)local.value=shortlist()})
watch(() => props.disabled, disabled => { if (disabled) close() })
onBeforeUnmount(close)
</script>

<template>
  <button type="button" class="quick-trigger" ref="trigger" aria-label="快速切换会话" title="快速切换会话"
    aria-haspopup="dialog" :aria-expanded="opened" :disabled="disabled" @click="show">
    <MessagesSquare :size="19" :stroke-width="1.8" aria-hidden="true" />
    <span v-if="pending" class="quick-count waiting-count" role="status" :aria-label="pending+' 条会话待处理'">{{ pending>99?'99+':pending }}</span>
    <span v-else-if="count" class="quick-count" role="status" :aria-label="count+' 条会话有进度'">{{ count>99?'99+':count }}</span>
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="quick-panel" aria-label="常用会话" @click.self="outside" @cancel.prevent="close">
      <header><span>{{ feed?'会话与进度':'最近会话' }}</span>
        <span v-if="pending" class="waiting-total">待处理 {{ pending }}</span>
        <button v-if="feed" class="quick-filter" type="button" @click="all=!all;query='';dialog?.scrollTo(0,0)">{{ all?'返回常用':'全部会话' }}</button>
        <button type="button" aria-label="关闭常用会话" @click="close"><X :size="16" /></button></header>
      <input v-if="all" v-model="query" type="search" placeholder="搜索设备、平台、项目或会话" aria-label="搜索全部会话" />
      <div v-if="feed?.note.value" class="quick-empty" role="status">{{feed.note.value}}</div>
      <div v-if="!choices.length" class="quick-empty">{{ feed?.loading.value?'正在同步…':query?'没有匹配的会话':'暂无其他会话' }}</div>
      <button v-for="(row,index) in choices" :key="keyOf(row)" type="button"
        class="quick-row" :data-first="index===0" :class="{ previous: row.last, waiting: row.live && needsAction(row.live) }" @click="pick(row)">
        <CornerUpLeft v-if="row.last" :size="13" aria-label="上次" />
        <AgentIcon v-if="all" :name="row.platform" />
        <span class="quick-name">{{ row.title || '未命名会话' }}
          <small v-if="row.live && (progress(row.live)||all)">
            <b v-if="progress(row.live)" :class="{running:row.running&&!needsAction(row.live)}">{{ status(row.live) }}</b>
            {{ row.project||needsAction(row.live) ? projectLabel(row.project||'') : '' }}
          </small>
        </span>
        <span class="quick-source">
          <span class="quick-tag" :class="row.platform"><span v-if="row.host || devices?.current.value">{{ row.host || 'Mac' }}</span>{{ labels[row.platform] }}</span>
          <small v-if="row.live?.access">{{ row.live.access }}</small>
        </span>
      </button>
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
.quick-panel header { position:sticky;top:-5px;background:var(--raised);padding: 0 0 0 11px; display: flex; align-items: center; justify-content: space-between; color: var(--muted); font-size: 12px; font-weight: 550; }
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
.quick-tag.deepseek { color: light-dark(#385ba9,#9bbafa); }
.quick-panel .previous { background: var(--control-active); color: var(--green); }
.quick-trigger .waiting-count { background: light-dark(#984600,#ffc582); color: light-dark(white,#3a2109); }
.waiting-total,.waiting .quick-name b { color: light-dark(#934400,#ffc582); font-weight: 650; }
.waiting-total { margin-left: 8px; }
.quick-panel .waiting { color: var(--ink); background: light-dark(#fff5e7,#392c20); }
.quick-panel .waiting + .waiting { margin-top: 3px; }
.quick-panel button:active { background: var(--control-hover); }
.quick-panel button:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }
</style>
