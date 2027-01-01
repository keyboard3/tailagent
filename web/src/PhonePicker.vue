<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Brain, Check, ChevronDown, Cpu, ListChecks, ShieldCheck, X } from 'lucide-vue-next'

type Model = { id: string; displayName: string; efforts: string[]; group?: string }
type Option = { value: string; label: string; group?: string; disabled?: boolean }
type Kind = 'model' | 'effort' | 'access' | 'sharedAccess' | 'approval' | 'permissions'
type Permissions = { allowed:boolean; stale:boolean; access?:string; approval?:string; label:string; hint:string; full:boolean; queued:boolean }
const props = defineProps<{ models: Model[]; model: string; effort: string; disabled: boolean; hasModelAction?: boolean; modelOnly?: boolean
  permissions?: Permissions; effortOptions?: Option[]; hideModel?: boolean
  sharedSettings?: { access: string; approval: string }; settingsRows?: boolean; showAccess?: boolean; fullAccess?: boolean }>()
const emit = defineEmits<{ model: [value: string]; effort: [value: string]; access: [value: boolean]; sharedAccess: [value: string]; approval: [value: string]
  openingPermissions: []; permissions: [changes: { access?:string; approval?:string; confirmFull?:boolean }] }>()

const efforts: Record<string, string> = {
  none: '无', minimal: '最低', low: '低', medium: '中', high: '高',
  xhigh: '极高', max: '最高', ultra: '超高',
}
const modelName = (model: Model) => model.displayName || model.id
const effortName = (effort: string) => (efforts[effort] ?? effort) + '思考'
const currentModel = computed(() => props.models.find(model => model.id === props.model))
const modelText = computed(() => currentModel.value ? modelName(currentModel.value) : props.model || '模型')
const effortChoices = computed(() => props.effortOptions ??
  (currentModel.value?.efforts ?? []).map(value => ({ value, label: effortName(value) })))
const effortText = computed(() => effortChoices.value.find(option => option.value === props.effort)?.label ??
  (props.effort && !props.effortOptions ? effortName(props.effort) : '思考强度'))
const selectableModel = (model: Model) => props.modelOnly || !!props.effortOptions || model.efforts.length > 0
const modelDisabled = computed(() => props.disabled || props.hideModel || (!props.hasModelAction && !props.models.some(selectableModel)))
const effortDisabled = computed(() => props.disabled || !effortChoices.value.length)

const panel = ref<HTMLDialogElement>()
const list = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const active = ref<Kind>()
let opener: HTMLButtonElement | undefined
const dropdown = computed(() => !props.settingsRows && (active.value === 'model' || active.value === 'effort'))
watch(dropdown, (enabled, _, cleanup) => {
  if (!enabled) return
  function position() {
    if (!opener || !panel.value) return
    const rect = opener.getBoundingClientRect()
    panel.value.style.setProperty('--trigger-left', rect.left + 'px')
    panel.value.style.setProperty('--trigger-top', rect.top + 'px')
  }
  position()
  window.addEventListener('resize', position)
  cleanup(() => window.removeEventListener('resize', position))
}, { flush: 'post' })
const accessOptions = [
  { value: 'default', label: 'Codex 默认权限', disabled: false },
  { value: 'full', label: '完整访问', disabled: false },
]
const access = computed(() => accessOptions[props.fullAccess ? 1 : 0])
const sharedAccessOptions = [
  { value: '', label: '桌面默认' },
  { value: 'read-only', label: '只读' },
  { value: 'workspace-write', label: '工作区写入' },
  { value: 'danger-full-access', label: '完全访问' },
]
const approvalOptions = [
  { value: '', label: '桌面默认' },
  { value: 'on-request', label: '按需审批' },
  { value: 'untrusted', label: '非受信命令需审批' },
  { value: 'never', label: '不请求审批' },
]
const sharedAccessLabel = computed(() => sharedAccessOptions.find(o => o.value === props.sharedSettings?.access)?.label)
const approvalLabel = computed(() => approvalOptions.find(o => o.value === props.sharedSettings?.approval)?.label)
const titles = { model: '选择模型', effort: '选择思考强度', access: '执行权限', sharedAccess: '执行权限', approval: '审批策略', permissions: '执行权限与审批' }
const groups = [
  { key: 'access', label: '执行权限', options: sharedAccessOptions.slice(1) },
  { key: 'approval', label: '审批策略', options: approvalOptions.slice(1) }
] as const
const draft = ref({access:'', approval:''})
const confirmed = ref(false)
const needsConfirmation = computed(() => draft.value.access === 'danger-full-access' && props.permissions?.access !== draft.value.access)
const canApply = computed(() => props.permissions?.allowed && !props.permissions.stale &&
  (draft.value.access !== props.permissions.access || draft.value.approval !== props.permissions.approval) &&
  (!needsConfirmation.value || confirmed.value))
function applyPermissions() {
  const initial = props.permissions
  if (!initial || !canApply.value) return
  const { access, approval } = draft.value
  close()
  emit('permissions', {
    ...(access && access !== initial.access && {access, confirmFull:confirmed.value}),
    ...(approval && approval !== initial.approval && {approval})
  })
}
const title = computed(() => active.value && titles[active.value])
const selected = computed(() => {
  switch (active.value) {
    case 'access': return access.value.value
    case 'sharedAccess': return props.sharedSettings?.access
    case 'approval': return props.sharedSettings?.approval
    case 'model': return props.model
    case 'effort': return props.effort
  }
})
const options = computed<Option[]>(() => {
  switch (active.value) {
    case 'access': return accessOptions
    case 'sharedAccess': return sharedAccessOptions
    case 'approval': return approvalOptions
    case 'model': return props.models.map(model => ({ value: model.id, label: modelName(model), group: model.group, disabled: !selectableModel(model) }))
    case 'effort': return effortChoices.value
    default: return []
  }
})

const query = ref('')
const searchable = computed(() => active.value === 'model' && (props.modelOnly || !!props.effortOptions) && options.value.length >= 10)
const sections = computed(() => {
  const term = searchable.value ? query.value.trim().toLowerCase() : ''
  const results = new Map<string, Option[]>()
  for (const option of options.value) {
    const group = option.group ?? ''
    if (term && ![group, option.label, option.value].some(text => text.toLowerCase().includes(term))) continue
    if (!results.has(group)) results.set(group, [])
    results.get(group)!.push(option)
  }
  return results
})
watch(query, () => { if (list.value) list.value.scrollTop = 0 })
const usableOptions = () => Array.from(list.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])

function focusOption(button: HTMLButtonElement | undefined) {
  button?.focus({ preventScroll: true })
  button?.scrollIntoView({ block: 'nearest' })
}

async function open(kind: Kind, event: MouseEvent) {
  if (!panel.value || active.value) return
  if (kind === 'permissions') {
    if (!props.permissions) return
    emit('openingPermissions')
    draft.value = {access:props.permissions.access ?? '', approval:props.permissions.approval ?? ''}
    confirmed.value = false
  }
  opener = event.currentTarget as HTMLButtonElement
  query.value = ''
  active.value = kind
  await nextTick()
  if (active.value !== kind || !panel.value) return
  panel.value.showModal()
  if (kind === 'permissions' && list.value) list.value.scrollTop = 0
  const buttons = usableOptions()
  focusOption(buttons.find(button => button.getAttribute('aria-pressed') === 'true') ?? buttons[0] ?? closeButton.value)
}

function close() {
  if (panel.value?.open) panel.value.close()
  active.value = undefined
}

function restoreFocus() {
  active.value = undefined
  opener?.focus({ preventScroll: true })
  opener = undefined
}

function dismissBackdrop(event: MouseEvent) {
  const bounds = panel.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom)) close()
}

function choose(value: string) {
  const kind = active.value
  if (!kind || props.disabled) return
  const changed = selected.value !== value
  close()
  if (kind === 'sharedAccess' && props.sharedSettings && changed) emit('sharedAccess', value)
  if (kind === 'approval' && props.sharedSettings && changed) emit('approval', value)
  if (kind === 'access' && props.showAccess) emit('access', value === 'full')
  if (kind === 'model' && value !== props.model) emit('model', value)
  if (kind === 'effort' && value !== props.effort) emit('effort', value)
}

function navigate(event: KeyboardEvent) {
  const target = event.target as HTMLButtonElement
  const group = target.closest('.permission-group')
  const buttons = group ? Array.from(group.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')) : usableOptions()
  const index = buttons.indexOf(target)
  if (index < 0) return
  let next: number
  switch (event.key) {
    case 'ArrowDown': next = (index + 1) % buttons.length; break
    case 'ArrowUp': next = (index + buttons.length - 1) % buttons.length; break
    case 'Home': next = 0; break
    case 'End': next = buttons.length - 1; break
    default: return
  }
  event.preventDefault()
  focusOption(buttons[next])
}

watch(() => props.permissions, value => {
  if (!value && active.value === 'permissions') close()
})
watch(() => !!props.sharedSettings && !props.disabled, enabled => {
  if (!enabled && (active.value === 'sharedAccess' || active.value === 'approval')) close()
})
watch(() => props.showAccess && !props.disabled, enabled => {
  if (!enabled && active.value === 'access') close()
})
watch([modelDisabled, effortDisabled], ([noModel, noEffort]) => {
  if ((active.value === 'model' && noModel) || (active.value === 'effort' && noEffort)) close()
})
</script>

<template>
  <button v-if="!hideModel" class="picker-trigger model-trigger" type="button" :disabled="modelDisabled"
    :title="modelOnly || effortOptions ? modelText : undefined"
    :aria-label="model ? '模型，' + modelText : '模型'" aria-haspopup="dialog"
    :aria-expanded="active === 'model'" @click="open('model', $event)">
    <template v-if="settingsRows"><Cpu :size="16" />模型</template>
    <span>{{ settingsRows && !model ? '遵循 Codex 设置' : modelText }}</span><ChevronDown :size="13" aria-hidden="true" />
  </button>
  <button v-if="!modelOnly" class="picker-trigger effort-trigger" type="button" :disabled="effortDisabled"
    :aria-label="effort ? '思考强度，' + effortText : '思考强度'" aria-haspopup="dialog"
    :aria-expanded="active === 'effort'" @click="open('effort', $event)">
    <template v-if="settingsRows"><Brain :size="16" />思考强度</template>
    <span>{{ settingsRows && !effort ? '默认' : effortText }}</span><ChevronDown :size="13" aria-hidden="true" />
  </button>
  <button v-if="permissions" type="button" class="picker-trigger access-choice" :class="{elevated:permissions.full}"
    :title="permissions.label + ' · ' + permissions.hint"
    aria-haspopup="dialog" :aria-expanded="active === 'permissions'" @click="open('permissions', $event)">
    <ShieldCheck :size="16" aria-hidden="true" /><span class="sr-only">{{ permissions.label }}</span>
  </button>
  <template v-if="sharedSettings">
    <button class="picker-trigger" type="button" :disabled="disabled" aria-haspopup="dialog"
      :aria-expanded="active === 'sharedAccess'" @click="open('sharedAccess', $event)">
      <ShieldCheck :size="16" />执行权限<span>{{ sharedAccessLabel }}</span><ChevronDown :size="13" aria-hidden="true" />
    </button>
    <button class="picker-trigger" type="button" :disabled="disabled" aria-haspopup="dialog"
      :aria-expanded="active === 'approval'" @click="open('approval', $event)">
      <ListChecks :size="16" />审批策略<span>{{ approvalLabel }}</span><ChevronDown :size="13" aria-hidden="true" />
    </button>
  </template>
  <button v-else-if="showAccess" class="picker-trigger access-trigger" type="button" :disabled="disabled"
    :aria-label="'执行权限，' + access.label" aria-haspopup="dialog" :aria-expanded="active === 'access'" @click="open('access', $event)">
    <ShieldCheck :size="16" />执行权限<span>{{ access.label }}</span><ChevronDown :size="13" aria-hidden="true" />
  </button>

  <Teleport to="body">
    <dialog ref="panel" class="picker-sheet" :class="{ searchable, dropdown, 'effort-menu': active === 'effort' }" :aria-label="title"
      @click.self="dismissBackdrop" @close="restoreFocus">
      <header class="picker-header">
        <h2>{{ title }}</h2>
        <button ref="closeButton" class="picker-close" type="button" aria-label="关闭选择面板" @click="close">
          <X :size="19" aria-hidden="true" />
        </button>
      </header>
      <slot v-if="active === 'model'" name="model-action" :close="close" />
      <input v-if="searchable" v-model="query" type="search" class="model-search"
        aria-label="搜索模型或供应商" placeholder="搜索模型或供应商" @keydown.down.prevent="focusOption(usableOptions()[0])" />
      <template v-if="active === 'permissions' && permissions">
        <div ref="list" class="picker-options permission-list" @keydown="navigate">
          <p>当前权限：{{ permissions.label }}</p>
          <p v-if="permissions.queued">下轮发送时生效，本轮追加沿用当前设置。</p>
          <section v-for="group in groups" :key="group.key" class="permission-group" role="group" :aria-label="group.label">
            <h3>{{ group.label }}</h3>
            <button v-if="!group.options.some(o => o.value === permissions?.[group.key])" type="button"
              class="picker-option" disabled :aria-pressed="draft[group.key] === permissions[group.key]">
              <span>{{ permissions[group.key] ? '自定义' : '未同步' }}（当前）</span>
            </button>
            <button v-for="option in group.options" :key="option.value" type="button" class="picker-option"
              :disabled="!permissions.allowed" :aria-pressed="draft[group.key] === option.value"
              @click="draft[group.key] = option.value; if (group.key === 'access') confirmed = false">
              <span>{{ option.label }}</span><Check v-if="draft[group.key] === option.value" :size="19" aria-hidden="true" />
            </button>
            <label v-if="group.key === 'access' && needsConfirmation" class="permission-warning">
              <input v-model="confirmed" type="checkbox" />我确认允许该会话完全访问电脑文件和网络。
            </label>
          </section>
        </div>
        <div class="permission-actions">
          <p v-if="permissions.stale" role="alert">会话设置已变化，请重新打开设置。</p>
          <button v-if="permissions.allowed" type="button" :disabled="!canApply" @click="applyPermissions">{{ permissions.queued ? '预选下轮设置' : '确认修改' }}</button>
          <p v-else>当前会话暂不可更改权限。</p>
        </div>
      </template>
      <div v-else ref="list" class="picker-options" role="group" :aria-label="title" @keydown="navigate">
        <template v-for="[group, choices] in sections" :key="group">
          <h3 v-if="group" class="model-group">{{ group }}</h3>
          <button v-for="option in choices" :key="option.value" class="picker-option" type="button"
            :aria-pressed="selected === option.value" :disabled="option.disabled" @click="choose(option.value)">
            <span>{{ option.label }}</span>
            <Check v-if="selected === option.value" :size="19" aria-hidden="true" />
          </button>
        </template>
        <p v-if="searchable && !sections.size" role="status" class="model-group">没有匹配的模型</p>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.picker-trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  min-inline-size: 0;
  min-block-size: 36px;
  border: 0;
  border-radius: 9px;
  padding: 0 5px;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
  touch-action: manipulation;
}
.model-trigger { max-inline-size: min(52%, 15rem); }
.effort-trigger { max-inline-size: 9rem; }
.picker-trigger span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-trigger svg { flex: none; color: var(--muted); }
.picker-trigger:disabled { color: var(--muted); }
.access-choice { flex: none; width: 32px; justify-content: center; }
.access-choice .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.access-choice.elevated, .access-choice.elevated svg, .permission-warning { color: light-dark(#984600, #ffb37e); }
.permission-list { grid-auto-rows: max-content; }
.permission-group { display: grid; gap: 4px; }
.model-search {
  flex: none; min-width: 0; margin: 10px 3px 0; padding: 9px 12px; border-radius: 12px;
  border: 1px solid var(--line); background: var(--base); color: inherit; font-size: 16px;
}
.model-group { overflow-wrap: anywhere; }
.model-group, .permission-group h3, .permission-list p, .permission-actions p {
  margin: 8px 12px 4px; font-size: 12px; line-height: 1.5; color: var(--muted); font-weight: 500;
}
.permission-warning { display: flex; gap: 9px; align-items: flex-start; padding: 8px 12px; font-size: 14px; line-height: 1.5; }
.permission-warning input { flex: none; margin: 2px 0; width: 18px; height: 18px; accent-color: var(--ink); }
.permission-actions { flex: none; border-top: 1px solid var(--line); padding: 12px 3px 0; }
.permission-actions button {
  width: 100%; min-height: 46px; border: 0; border-radius: 14px;
  font-size: 15px; font-weight: 600; background: var(--ink); color: var(--base);
}
.permission-actions button:disabled { color: var(--muted); background: var(--control-active); }
@media (width <= 400px) {
  .picker-trigger.access-choice { padding-inline: 2px; }
  .phone-model-options .effort-trigger { flex-shrink: 0; }
}

.picker-sheet {
  box-sizing: border-box;
  position: fixed;
  inset: auto 0 0;
  margin: 0 auto;
  inline-size: min(100%, 31rem);
  max-inline-size: 100%;
  max-block-size: 80vh;
  max-block-size: 80dvh;
  overflow: hidden;
  padding: 0 max(14px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(14px, env(safe-area-inset-left));
  border: 1px solid var(--line);
  border-block-end: 0;
  border-radius: 24px 24px 0 0;
  background: var(--base);
  color: var(--ink);
  box-shadow: 0 -12px 42px #0003;
}
.picker-sheet[open] { display: flex; flex-direction: column; }
.picker-sheet.searchable { block-size: 42rem; }
.searchable .picker-options { grid-auto-rows: max-content; }
.picker-sheet::backdrop { background: #080c1259; }
.picker-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-block-size: 62px;
  padding-inline: 7px 0;
  border-block-end: 1px solid var(--line);
}
.picker-header h2 { margin: 0; font-size: 15px; font-weight: 600; }
.picker-close {
  display: grid;
  place-items: center;
  inline-size: 44px;
  block-size: 44px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
}
.picker-options {
  min-block-size: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  gap: 4px;
  padding: 8px 3px;
}
.picker-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-block-size: 48px;
  font-size: 13px;
  font-weight: 400;
  padding: 8px 12px;
  border: 1px solid transparent;
  border-radius: 12px;
  background: transparent;
  color: inherit;
  text-align: start;
  touch-action: manipulation;
}
.picker-option span { overflow-wrap: anywhere; }
.picker-option svg { flex: none; color: var(--green); }
.picker-option[aria-pressed="true"] {
  border-color: var(--line);
  background: var(--control-active);
  font-weight: 400;
}
.picker-option:disabled { color: var(--muted); }
.session-settings .picker-trigger {
  width: 100%; max-inline-size: none; min-height: 46px; padding: 0 14px;
  gap: 8px; color: var(--muted); white-space: nowrap; border-radius: 0;
}
.session-settings .picker-trigger + .picker-trigger { border-top: 1px solid var(--line); }
.session-settings .picker-trigger span { margin-left: auto; color: var(--green); font-weight: 550; }
.session-settings .picker-trigger:disabled span { color: var(--muted); }
.session-settings .picker-trigger:focus-visible { outline-offset: -3px; border-radius: 12px; }
@media (min-width: 701px) {
  .picker-sheet { inset: 0; margin: auto; border-radius: 20px; border-block-end: 1px solid var(--line); }
  .picker-trigger:is(.model-trigger, .effort-trigger), .dropdown .picker-option, .dropdown .model-search, .dropdown .model-group {
    font-family: inherit;
    font-size: 14px;
    line-height: 20px;
    font-weight: 400;
  }
  .picker-trigger[aria-expanded="true"] { background: var(--control-active); }
  .picker-sheet.dropdown {
    --menu-width: 288px;
    inset: auto auto calc(100% - var(--trigger-top) + 6px) clamp(8px, var(--trigger-left), 100% - var(--menu-width) - 8px);
    margin: 0;
    inline-size: var(--menu-width);
    max-block-size: min(380px, var(--trigger-top) - 14px);
    padding: 5px;
    border-radius: 12px;
    box-shadow: 0 6px 24px #0002, 0 1px 4px #0001;
  }
  .picker-sheet.effort-menu { --menu-width: 184px; }
  .dropdown::backdrop { background: transparent; }
  .dropdown .picker-header { display: none; }
  .dropdown .picker-options { gap: 2px; padding: 0; }
  .dropdown .picker-option { min-block-size: 34px; padding: 6px 10px; border: 0; border-radius: 7px; }
  .dropdown .picker-option[aria-pressed="true"] { background: var(--control-active); }
  .dropdown .picker-option svg { width: 16px; height: 16px; }
  .dropdown .model-search { margin: 2px 2px 6px; min-height: 34px; }
}
@media (hover: hover) {
  .picker-trigger:not(:disabled):hover,
  .picker-close:hover,
  .picker-option:not(:disabled):hover { background: var(--control-hover); }
}
</style>
