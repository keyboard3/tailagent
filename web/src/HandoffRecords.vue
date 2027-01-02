<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronRight, CircleAlert, CornerDownRight, X } from 'lucide-vue-next'
import { hermesHandoffKey, type HandoffRecord } from './hermesHandoff'

const props = defineProps<{ rows: HandoffRecord[]; legacy?: boolean; leaveError: () => string }>()
const bridge = inject(hermesHandoffKey, undefined)
const trigger = ref<HTMLButtonElement>()
const dialog = ref<HTMLDialogElement>()
const opened = ref(false)
const opening = ref('')
const errors = ref(new Map<string, string>())
const title = computed(() => props.legacy ? '此会话的其他交接记录' : '这条消息的交接记录')
const pending = computed(() => props.rows.filter(row => row.status === 'unknown').length)
const rejected = computed(() => props.rows.filter(row => row.status === 'rejected').length)
const modes = { whole: '整条消息', selection: '选中文字', edited: '已编辑' }
const statuses = { accepted: '已受理', rejected: '未受理', unknown: '待核对' }

function time(at: number) {
  const date = new Date(at)
  const today = new Date()
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (date.toDateString() === today.toDateString()) return clock
  const day = date.getFullYear() === today.getFullYear()
    ? date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
    : date.toLocaleDateString('zh-CN')
  return day + ' ' + clock
}

function position(event?: Event) {
  const panel = dialog.value
  if (!panel?.open || !trigger.value) return
  if (event?.target instanceof Node && panel.contains(event.target)) return
  const viewport = window.visualViewport
  const width = viewport?.width ?? innerWidth
  const height = viewport?.height ?? innerHeight
  const left = viewport?.offsetLeft ?? 0
  const top = viewport?.offsetTop ?? 0
  const anchor = trigger.value.getBoundingClientRect()
  const mobile = width <= 620
  panel.style.width = (mobile ? width : Math.min(420, width - 24)) + 'px'
  panel.style.maxHeight = height * .85 + 'px'
  if (mobile) {
    panel.style.left = left + 'px'
    panel.style.top = top + height - panel.offsetHeight + 'px'
    return
  }
  const below = top + height - 12 - anchor.bottom
  const above = anchor.top - top - 12
  const flip = panel.offsetHeight > below && above > below
  const room = flip ? above : below
  if (room >= 180) panel.style.maxHeight = Math.min(room, height * .85) + 'px'
  const y = flip ? anchor.top - panel.offsetHeight : anchor.bottom
  panel.style.left = Math.max(left + 12, Math.min(anchor.left, left + width - panel.offsetWidth - 12)) + 'px'
  panel.style.top = Math.max(top + 12, Math.min(y, top + height - panel.offsetHeight - 12)) + 'px'
}

function listen(add: boolean) {
  const method = add ? 'addEventListener' : 'removeEventListener'
  window[method]('resize', position)
  window[method]('scroll', position, true)
  window.visualViewport?.[method]('resize', position)
  window.visualViewport?.[method]('scroll', position)
}

async function show() {
  if (opened.value) return
  opened.value = true
  await nextTick()
  if (!dialog.value) return
  dialog.value.showModal()
  position()
  listen(true)
}

function close() {
  if (!opened.value) return
  listen(false)
  dialog.value?.close()
  opened.value = false
  opening.value = ''
  trigger.value?.focus({ preventScroll: true })
}

function outside(event: MouseEvent) {
  const bounds = dialog.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX > bounds.right ||
    event.clientY < bounds.top || event.clientY > bounds.bottom)) close()
}

watch(() => props.rows, rows => {
  if (!rows.length) close()
  else position()
}, { flush: 'post' })
onBeforeUnmount(close)

async function openRecord(row: HandoffRecord, event: MouseEvent) {
  const panel = dialog.value
  if (!bridge || !row.id || opening.value || !panel?.open) return
  const stillOpen = () => dialog.value === panel && panel.open && props.rows.some(item => item.key === row.key)
  const entry = (event.currentTarget as HTMLElement).closest('article')
  opening.value = row.key
  errors.value.delete(row.key)
  try {
    const reason = props.leaveError()
    if (reason) throw Error(reason)
    await bridge.open(row, () => stillOpen() && !props.leaveError())
    if (stillOpen()) close()
  } catch (cause) {
    if (!stillOpen()) return
    errors.value.set(row.key, props.leaveError() || (cause instanceof Error ? cause.message : '无法打开目标会话，请在 Hermes 中核对。'))
    await nextTick()
    position()
    entry?.querySelector('[role=alert]')?.scrollIntoView({ block: 'nearest' })
  } finally {
    if (dialog.value === panel) opening.value = ''
  }
}
</script>

<template>
  <button v-if="rows.length" ref="trigger" type="button" class="handoff-summary"
    aria-haspopup="dialog" :aria-expanded="opened" @click.stop="show">
    <CornerDownRight :size="16" aria-hidden="true" />
    <span>{{ legacy ? '其他交接记录' : 'Hermes' }} · {{ rows.length }} 次交接</span>
    <span v-if="pending" class="warning"><CircleAlert :size="15" aria-hidden="true" />{{ pending }} 次待核对</span>
    <span v-if="rejected" class="warning">{{ rejected }} 次未受理</span>
    <span v-if="rows.some(row => row.temporary)" class="warning">含仅本页有效的记录</span>
    <ChevronRight :size="14" aria-hidden="true" />
  </button>
  <dialog v-if="opened && rows.length" ref="dialog" class="handoff-history" :aria-label="title"
    @keydown.stop @pointerdown.stop @mousedown.stop @click.stop.self="outside" @cancel.prevent="close">
    <header>
      <h2>{{ title }}</h2>
      <button type="button" aria-label="关闭交接记录" autofocus @click="close"><X :size="16" /></button>
    </header>
    <p class="caption">{{ bridge?.host.value }} · Hermes · {{ rows.every(row => row.temporary) ? '仅本页有效' : '仅保存在此浏览器' }}</p>
    <div class="records">
      <article v-for="(row, index) in rows" :key="row.key" class="hermes-handoff-record">
        <div class="entry">
          <div>
            <div>第 {{ rows.length - index }} 次<span v-if="row.source"> · {{ modes[row.source.mode] }}</span></div>
            <div class="detail">
              {{ time(row.at) }} · <span :class="{ warning: row.status !== 'accepted' }">{{ statuses[row.status] }}</span>
              · {{ row.profile }}
            </div>
          </div>
          <button v-if="row.id && bridge?.available.value" type="button" :aria-disabled="!!opening" @click="openRecord(row, $event)">
            {{ opening === row.key ? '正在打开…' : errors.has(row.key) ? '重新打开' : row.status === 'unknown' ? '打开 Hermes' : '查看进度' }}
          </button>
        </div>
        <p v-if="row.temporary" class="warning">仅本页有效，刷新后请到 Hermes 查看。</p>
        <p v-if="row.status === 'unknown'">
          {{ row.id ? '未收到回执，请先核对，避免重复发送。' : '未收到回执，请在 Hermes 中按配置和时间手动核对，避免重复发送。' }}
        </p>
        <p v-if="row.id && !bridge?.available.value">请在 Hermes 中查看原会话。</p>
        <p v-if="errors.has(row.key)" class="warning" role="alert">
          <CircleAlert :size="16" aria-hidden="true" />{{ errors.get(row.key) }}
        </p>
      </article>
    </div>
  </dialog>
</template>

<style scoped>
.handoff-summary, .handoff-history {
  --warning: #975000;
  --warning-bg: #fff6e9;
  text-align: left; font-size: 13px; line-height: 1.5; font-weight: 400;
}
:root[data-theme="dark"] .handoff-summary, :root[data-theme="dark"] .handoff-history {
  --warning: #efbf78;
  --warning-bg: #3b3227;
}
button {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  background: var(--control); color: var(--ink); border: none; border-radius: 22px;
  padding: 0 14px; font: inherit; font-weight: 500; cursor: pointer;
}
button:hover { background: var(--control-hover); }
button[aria-disabled="true"] { opacity: .6; cursor: default; }
svg { flex: none; }
.warning { color: var(--warning); }
.handoff-summary {
  display: flex; flex-wrap: wrap; justify-content: flex-start; width: fit-content;
  max-width: 100%; min-height: 44px; padding: 4px 0;
  background: transparent; color: var(--muted);
}
.handoff-summary:hover { background: transparent; color: var(--ink); }
.handoff-summary .warning { display: inline-flex; align-items: center; gap: 4px; }
.handoff-history {
  position: fixed; inset: auto; box-sizing: border-box; max-width: none; margin: 0; padding: 18px 22px 9px;
  background: var(--raised); color: var(--ink); border: 1px solid var(--edge);
  border-radius: 18px; box-shadow: 0 8px 36px #0002; overflow-wrap: anywhere;
}
.handoff-history[open] { display: flex; flex-direction: column; }
.handoff-history::backdrop { background: transparent; }
header, .entry { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
h2 { margin: 0; font-size: 17px; font-weight: 600; }
header button { flex: none; width: 30px; height: 30px; padding: 0; }
p { margin: 0 0 13px; color: var(--muted); line-height: 1.6; }
.caption { margin-top: 3px; }
.records { overflow-y: auto; overscroll-behavior: contain; min-height: 0; }
.hermes-handoff-record { border-top: 1px solid var(--edge); }
.entry { min-height: 64px; padding-block: 10px; font-size: 14px; }
.entry button { flex: none; min-height: 36px; font-size: 13px; }
.detail { margin-top: 3px; color: var(--muted); font-size: 12px; }
[role="alert"] {
  display: flex; align-items: flex-start; gap: 8px; background: var(--warning-bg);
  border-radius: 11px; padding: 10px 12px;
}
[role="alert"] svg { margin-top: 3px; }
@media (width <= 620px) {
  .handoff-history {
    border: none; border-radius: 22px 22px 0 0;
    padding: 22px 20px max(20px, env(safe-area-inset-bottom));
  }
  .handoff-history::backdrop { background: #0008; }
  .entry button { min-height: 40px; }
}
</style>
