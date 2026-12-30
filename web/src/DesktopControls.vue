<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Box, ChevronDown, Check, Monitor, X, LoaderCircle } from 'lucide-vue-next'
import { threadUrl, type ThreadSettings, type SettingsChange } from './thread'

type Model = { id: string; displayName: string; efforts: string[] }
type Receipt = { state: 'confirmed' | 'requested' | 'unknown' | 'waiting' | 'cancelled'; model?: string; effort?: string; settingsChange?: SettingsChange }
const props = defineProps<{
  threadId: string
  turnId?: string
  settings?: ThreadSettings
  change: SettingsChange | null
  label: string
  writable: boolean
  explain: (value: string) => string
  request: <T>(url: string, options?: RequestInit) => Promise<T>
}>()
const emit = defineEmits<{ changed: [settings: ThreadSettings]; busy: [active: boolean, id: string]; reservation: [change: SettingsChange | null] }>()
const panel = ref<HTMLDialogElement>()
const models = ref<Model[]>([])
const statusNames: Record<string, string> = {
  active: '执行中', paused: '已暂停', complete: '已完成', blocked: '受阻',
  usageLimited: '达到用量限制', budgetLimited: '达到预算限制', unknown: '暂时无法核对',
}
const goal = ref('')
const available = ref(false)
const defer = ref(false)
const reserved = computed(() => props.change?.state === 'waiting' || props.change?.state === 'applying')
const editable = computed(() => props.writable && (available.value || defer.value) && !reserved.value)
const hint = computed(() => {
  if (loading.value) return '正在核对会话状态…'
  if (reserved.value) return '等待期间暂停浏览器发送。取消预约后可继续使用原模型。'
  if (stale.value) return '会话已变化，请重新打开面板核对。'
  if (goal.value === statusNames.active) return '目标正在执行，结束或暂停后可修改。'
  if (!props.writable) return '请等当前一轮和排队消息处理完毕，再修改模型。'
  if (defer.value) return '电脑正在使用此会话。可先预约，桌面释放后自动切换。两小时内有效，重启或切换账号后取消。'
  return available.value ? '仅更改当前会话，后续轮次沿用此设置。' : '暂时无法核对桌面状态，请稍后再试。'
})
const model = ref('')
const effort = ref('')
const busy = ref(false)
const loading = ref(false)
const message = ref('')
const problem = ref('')
const uncertain = ref(false)
const original = ref<ThreadSettings>()
const originalTurn = ref<string>()
const stale = computed(() => props.turnId !== originalTurn.value ||
  props.settings?.model !== original.value?.model ||
  props.settings?.reasoningEffort !== original.value?.reasoningEffort)
const options = computed(() => models.value.find(row => row.id === model.value)?.efforts ?? [])
const changed = computed(() => model.value !== props.settings?.model || effort.value !== props.settings?.reasoningEffort)
const canApply = computed(() => !busy.value && !uncertain.value && !loading.value && !!props.turnId &&
  editable.value && !!props.settings && !stale.value && changed.value && options.value.includes(effort.value))
let read: AbortController | undefined
let disposed = false
watch(() => props.change?.state, (state, was) => {
  if (!panel.value?.open || busy.value || !['waiting','applying'].includes(was ?? '')) return
  if (state === 'confirmed') {
    original.value = props.settings && { ...props.settings }
    model.value = props.settings?.model ?? ''
    effort.value = props.settings?.reasoningEffort ?? ''
    message.value = '已自动切换并核对。'
    defer.value = false
    available.value = true
  } else if (state == null) {
    model.value = props.settings?.model ?? ''
    effort.value = props.settings?.reasoningEffort ?? ''
    problem.value = ''
    message.value = '预约已取消，原设置保留。'
  } else if (state !== 'waiting' && state !== 'applying') {
    problem.value = state === 'unknown' ? '切换结果待确认，请先在电脑上核对。' : '预约已结束，请重新打开面板核对。'
    uncertain.value = state === 'unknown'
  }
})
function chooseModel() {
  if (!options.value.includes(effort.value)) effort.value = ''
  message.value = ''
}
async function show() {
  if (panel.value?.open) return
  panel.value?.showModal()
  original.value = props.settings && { ...props.settings }
  originalTurn.value = props.turnId
  model.value = props.settings?.model ?? ''
  effort.value = props.settings?.reasoningEffort ?? ''
  models.value = []
  goal.value = ''
  available.value = false
  defer.value = false
  message.value = ''
  problem.value = uncertain.value ? '上次保存结果待确认，请先在电脑上核对。' : ''
  const controller = new AbortController()
  read = controller
  loading.value = true
  try {
    const data = await props.request<{ models: Model[]; goalStatus: string | null; available: boolean; canDefer?: boolean; settingsChange?: SettingsChange | null }>(
      threadUrl(props.threadId) + '/control', {signal: controller.signal})
    if (controller.signal.aborted) return
    available.value = data.available === true
    defer.value = data.canDefer === true
    emit('reservation', data.settingsChange ?? null)
    if (data.settingsChange?.state === 'waiting' || data.settingsChange?.state === 'applying') {
      model.value = data.settingsChange.model
      effort.value = data.settingsChange.effort
      uncertain.value = false
      problem.value = ''
    }
    goal.value = data.goalStatus ? statusNames[data.goalStatus] || statusNames.unknown : ''
    models.value = data.models.filter(row => row.efforts.length)
    if (!models.value.length) problem.value = '当前账号没有可选模型。'
  } catch {
    if (!controller.signal.aborted) problem.value = '暂时无法读取模型，关闭后可重新打开。'
  } finally { if (read === controller) loading.value = false }
}
defineExpose({ show })
function close() {
  if (!busy.value) { read?.abort(); panel.value?.close() }
}
onBeforeUnmount(() => { disposed = true; read?.abort() })
async function submit(action: 'open' | 'settings' | 'cancel') {
  if (busy.value || (action === 'settings' && !canApply.value)) return
  if (action === 'cancel' && props.change?.state !== 'waiting') return
  const data = action === 'open' ? {action} : action === 'cancel' ? {action,key:props.change?.key} : {
    action: defer.value ? 'defer' : action, model: model.value, effort: effort.value, turnId: originalTurn.value,
    expectedModel: original.value?.model ?? null, expectedEffort: original.value?.reasoningEffort ?? null,
  }
  busy.value = true
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 45_000)
  emit('busy', true, props.threadId)
  message.value = ''
  problem.value = ''
  try {
    const result = await props.request<Receipt>(threadUrl(props.threadId) + '/control', {
      method: 'POST', headers: {'X-Mobile-Request': '1', 'Content-Type': 'application/json'},
      body: JSON.stringify(data), signal: controller.signal,
    })
    if (disposed) return
    if (action === 'open' && result.state === 'requested') {
      message.value = '已通知 Windows 打开此会话，请在电脑上查看。'
    } else if (action === 'cancel' && result.state === 'cancelled') {
      emit('reservation', null)
      model.value = props.settings?.model ?? ''
      effort.value = props.settings?.reasoningEffort ?? ''
      message.value = '预约已取消，原设置保留。'
    } else if (action === 'settings' && result.state === 'waiting' && result.settingsChange) {
      emit('reservation', result.settingsChange)
    } else if (action === 'settings' && result.state === 'confirmed' &&
        result.model === data.model && result.effort === data.effort) {
      original.value = {model: model.value, reasoningEffort: effort.value}
      emit('reservation', null)
      emit('changed', original.value)
      message.value = '已保存并核对，新设置从下一轮生效。'
    } else {
      if (action === 'settings') uncertain.value = true
      problem.value = '操作结果待确认，请在电脑上核对，勿重复操作。'
    }
  } catch (error) {
    const status = (error as {status?: number})?.status
    if (status && status < 500 && error instanceof Error) problem.value = error.message
    else {
      if (action === 'settings') uncertain.value = true
      problem.value = '未能确认结果，请在电脑上核对，勿重复操作。'
    }
  } finally { clearTimeout(timeout); busy.value = false; if (!disposed) emit('busy', false, props.threadId) }
}
</script>

<template>
  <button type="button" class="model-summary control-toggle" aria-haspopup="dialog" @click="show">
    <Box :size="15" aria-hidden="true" /><span>{{ label }}</span>
    <ChevronDown class="summary-arrow" :size="20" :stroke-width="2.25" aria-hidden="true" />
  </button>
  <Teleport to="body">
    <dialog ref="panel" class="desktop-panel" aria-label="会话控制" @cancel.prevent="close" @click.self="close">
      <div class="panel-body">
        <header><strong>会话控制</strong><span v-if="goal" class="goal">目标 · {{ goal }}</span><button class="icon-button" aria-label="关闭会话控制" :disabled="busy" @click="close"><X :size="19" /></button></header>
        <button class="open-desktop" :disabled="busy" @click="submit('open')">
          <Monitor :size="17" />在电脑上打开此会话
        </button>
        <p class="hint">会切换电脑上的 Codex 窗口，不会重复发送消息。</p>
        <section>
          <label>模型
            <span class="select-wrap">
            <select v-model="model" :disabled="!editable || busy || loading || uncertain" @change="chooseModel">
              <option v-if="!models.some(row => row.id === model)" :value="model" disabled>{{ loading ? '正在读取模型…' : model || '选择模型' }}</option>
              <option v-for="row in models" :key="row.id" :value="row.id">{{ row.displayName }}</option>
            </select>
            <ChevronDown :size="19" aria-hidden="true" />
            </span>
          </label>
          <div class="efforts" role="group" aria-label="思考强度">
            <span>思考强度</span>
            <button v-for="item in options" :key="item" type="button" :aria-pressed="item === effort"
              :disabled="!editable || busy || uncertain" @click="effort = item; message = ''">{{ explain(item) }}</button>
          </div>
          <p v-if="reserved && change" role="status">{{ change.state === 'waiting' ? '已预约，等待桌面释放' : '正在切换并核对' }} · {{ change.model }} · {{ explain(change.effort) }}思考</p>
          <p class="hint">{{ hint }}</p>
          <button v-if="reserved" class="apply cancel" :disabled="busy || change?.state !== 'waiting'" @click="submit('cancel')">取消预约</button>
          <button v-else class="apply" :disabled="!canApply" @click="submit('settings')">
            <LoaderCircle v-if="busy" class="spinning" :size="16" /><Check v-else :size="16" />{{ defer ? '预约切换模型' : '保存会话设置' }}
          </button>
        </section>
        <p v-if="problem || message" role="status" :class="{problem: !!problem}">{{ problem || message }}</p>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.control-toggle { border: 0; background: transparent; padding: 0; text-align: left; min-height: 44px; margin-block: -8px; border-radius: 9px; }
.control-toggle span { white-space: nowrap; min-width: 0; }
.summary-arrow { border-radius: 50%; padding: 2px; background: var(--control-active); color: var(--green); }
.control-toggle:active .summary-arrow { background: var(--accent); color: var(--on-accent); }
.control-toggle:focus-visible, select:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
.control-toggle:hover { color: var(--green); }
.desktop-panel { width: min(440px, 100%); max-width: 100%; max-height: 88dvh; padding: 0; border: 1px solid var(--line); border-radius: 24px; background: var(--base); color: var(--ink); }
.desktop-panel::backdrop { background: #06171166; }
.panel-body { padding: 15px 22px max(24px, env(safe-area-inset-bottom)); }
header, .open-desktop, .apply { display: flex; align-items: center; }
header { justify-content: space-between; margin-bottom: 12px; font-size: 18px; }
.goal { font-size: 12px; color: var(--green); margin: 0 auto 0 12px; }
.open-desktop, .apply, select { width: 100%; border-radius: 13px; min-height: 46px; }
.open-desktop, .apply { justify-content: center; gap: 9px; font-weight: 600; font-size: 14px; border: none; }
.open-desktop, select, .efforts button { background: var(--control); color: var(--ink); }
section { border-top: 1px solid var(--line); margin-top: 18px; padding-top: 18px; }
label, .efforts span { font-weight: 600; font-size: 14px; }
.select-wrap { margin: 9px 0 18px; display: block; position: relative; }
.select-wrap svg { pointer-events: none; position: absolute; top: 50%; right: 14px; transform: translateY(-50%); color: var(--green); }
.select-wrap select:disabled + svg { color: var(--muted); }
select { display: block; appearance: none; border: 1px solid var(--line); padding: 0 42px 0 13px; font-size: 13px; font-weight: 400; text-overflow: ellipsis; }
.apply.cancel { background: var(--control); color: var(--ink); }
@media (forced-colors: active) { select { appearance: auto; } .select-wrap svg { display: none; } }
.efforts { display: flex; gap: 7px; flex-wrap: wrap; }
.efforts span { width: 100%; margin-bottom: 3px; }
.efforts button { font-size: 14px; flex: 1 0 52px; padding: 9px 4px; border: 1px solid transparent; border-radius: 11px; min-height: 42px; }
.efforts [aria-pressed="true"] { background: var(--control-active); border-color: var(--green); color: var(--green); font-weight: 650; }
p { font-size: 13px; line-height: 1.65; margin: 10px 0 0; color: var(--green); }
.hint, .problem { color: var(--muted); }
.apply { margin-top: 18px; background: var(--accent); color: var(--on-accent); }
.apply:disabled { background: var(--control); color: var(--muted); }
@media (max-width: 540px) {
  .desktop-panel { margin: auto auto 0; border-radius: 24px 24px 0 0; }
}
</style>
