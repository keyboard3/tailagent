<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { platformKey, type Platform } from './platform'
import { recent, visit, visitSource } from './recent'
import QuickSwipe from '../../../web/src/QuickSwipe.vue'
import { protectedRow, useQuickDismissals, type QuickState } from '../../../web/src/quickDismiss'
import { CornerUpLeft, MessagesSquare, X } from 'lucide-vue-next'

type Row = { id: string; title: string; project: string; updatedAt?: number; pinned?: boolean; running?: boolean; sharedPin?: boolean }
type Visit = { id: string; at: number }
const props = defineProps<{
  current: string; items: Row[]; storage: string; previous?: string
  ready: boolean; disabled?: boolean
}>()
const emit = defineEmits<{ select: [id: string] }>()
const trigger = ref<HTMLButtonElement>()
const dialog = ref<HTMLDialogElement>()
const opened = ref(false)
const above = ref(true)
const hub = inject(platformKey)
const platform = hub?.current.value || 'codex'
const labels = { codex: 'Codex', hermes: 'Hermes', deepseek: 'DeepSeek', antigravity: 'Antigravity' }
type Choice = Row & QuickState & { last: boolean; platform: Platform; session?: string }
const candidates = computed(() => opened.value ? shortlist() : [])
const { dismiss, visible } = useQuickDismissals(candidates, row =>
  JSON.stringify([visitSource(row.platform), row.platform, row.session || row.id]))
const choices = computed(() => {
  const rows = candidates.value.filter(visible)
  return [...rows.filter(protectedRow), ...rows.filter(row => !protectedRow(row)).slice(0, 4)]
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
  const history = read()
  const counts = new Map<string, number>()
  for (const visit of history) {
    if (available.has(visit.id)) counts.set(visit.id, (counts.get(visit.id) || 0) + 1)
  }
  const last = props.previous && available.has(props.previous) ? props.previous : counts.keys().next().value
  const used = [...counts.keys()].sort((a,b) => counts.get(b)! - counts.get(a)!)
  const others = [...available.values()].sort((a,b) => Number(!!b.running)-Number(!!a.running) ||
    Number(!!b.pinned)-Number(!!a.pinned) || (b.updatedAt || 0)-(a.updatedAt || 0))
  const ids = new Set([...(last ? [last] : []), ...used, ...others.map(r => r.id)])
  const merged: Choice[] = []
  for (const v of recent()) {
    if (v.platform === platform) {
      const id = v.id
      if (id && available.has(id)) {
        merged.push({ ...available.get(id)!, platform, visitedAt: v.at, last: !merged.length })
        ids.delete(id)
      }
    } else if (hub && (v.platform === 'codex' || hub.installed.value.includes(v.platform))) {
      merged.push({ id: v.alias, session: v.id, title: v.title, project: '', platform: v.platform, visitedAt: v.at, last: !merged.length })
    }
  }
  for (const id of ids) merged.push({ ...available.get(id)!, platform,
    visitedAt: history.find(row => row.id === id)?.at, last: !merged.length && id === last })
  return merged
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
  el.style.maxHeight = Math.max(1, above.value ? over : below) + 'px'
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
  el.scrollTop = above.value ? el.scrollHeight : 0
}
function close() {
  opened.value = false
  listeners(false)
  if (dialog.value?.open) dialog.value.close()
}
function outside(e: MouseEvent) {
  const b = dialog.value?.getBoundingClientRect()
  if (b && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)) close()
}
function pick({id, platform: dest}: Choice) {
  if (!opened.value || props.disabled) return
  close()
  if (dest !== platform) { hub?.choose(dest, id); return }
  if (id !== props.current && props.items.some(row => row.id === id && !row.sharedPin)) emit('select', id)
}
watch(() => props.current, close)
watch(choices, () => { if (opened.value) void nextTick(position) })
watch(() => props.disabled, disabled => { if (disabled) close() })
onBeforeUnmount(close)
</script>

<template>
  <button type="button" class="quick-trigger" ref="trigger" aria-label="快速切换会话" title="快速切换会话"
    aria-haspopup="dialog" :aria-expanded="opened" :disabled="disabled" @click="show">
    <MessagesSquare :size="19" :stroke-width="1.8" aria-hidden="true" />
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="quick-panel" aria-label="常用会话" @click.self="outside" @cancel.prevent="close">
      <header>最近会话<button type="button" aria-label="关闭常用会话" @click="close"><X :size="16" /></button></header>
      <div v-if="!choices.length" class="quick-empty">暂无其他会话</div>
      <QuickSwipe v-for="row in (above ? [...choices].reverse() : choices)" :key="row.platform + row.id"
        :title="row.title" :enabled="!protectedRow(row)" @dismiss="dismiss(row)">
        <button type="button" class="quick-row" :data-first="row === choices[0]"
          :class="{ previous: row.last }" @click="pick(row)">
          <CornerUpLeft v-if="row.last" :size="13" aria-label="上次" />
          <span class="quick-name">{{ row.title || '未命名会话' }}</span>
          <span class="quick-tag" :class="row.platform">{{ labels[row.platform] }}</span>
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
.quick-trigger[aria-expanded=true]::before,.quick-trigger:active::before { background: var(--control-active); }
.quick-panel {
  position: fixed; inset: auto; margin: 0; width: min(290px, 86vw); padding: 5px;
  border: 1px solid var(--line); border-radius: 18px; box-sizing: border-box;
  background: var(--raised); color: var(--ink); box-shadow: 0 8px 36px #0a262625, 0 2px 7px #0a262611;
  overflow: auto; overscroll-behavior: contain;
}
.quick-panel::backdrop { background: rgba(10,28,26,.12); }
.quick-panel header { padding: 0 0 0 11px; display: flex; align-items: center; justify-content: space-between; color: var(--muted); font-size: 12px; font-weight: 550; }
.quick-panel button { display: flex; align-items: center; border: 0; background: transparent; color: inherit; touch-action: manipulation; }
.quick-panel header button { width: 36px; height: 34px; justify-content: center; border-radius: 10px; }
.quick-panel .quick-row { width: 100%; min-height: 44px; padding: 7px 11px; gap: 10px; border-radius: 12px; text-align: left; font-size: 14px; }
.quick-name,.quick-project { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.quick-name { flex: 1; font-weight: 500; }
.quick-project { color: var(--muted); font-size: 11px; max-width: 32%; }
.quick-tag { color: var(--green); font-size: 11px; font-weight: 550; border-radius: 7px; padding: 4px 7px; background: color-mix(in srgb,currentColor 8%,transparent); }
.quick-tag.hermes { color: light-dark(#8a5218,#efbd82); }
.quick-tag.antigravity { color: light-dark(#6742ae,#c7afff); }
.quick-tag.deepseek { color: light-dark(#385ba9,#9bbafa); }
.quick-panel .previous { background: var(--control-active); color: var(--green); }
.quick-panel button:active { background: var(--control-hover); }
.quick-panel button:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }
</style>
