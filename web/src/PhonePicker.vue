<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Check, ChevronDown, X } from 'lucide-vue-next'

type Model = { id: string; displayName: string; efforts: string[] }
type Kind = 'model' | 'effort'
const props = defineProps<{ models: Model[]; model: string; effort: string; disabled: boolean; hasModelAction?: boolean }>()
const emit = defineEmits<{ model: [value: string]; effort: [value: string] }>()

const efforts: Record<string, string> = {
  none: '无', minimal: '最低', low: '低', medium: '中', high: '高',
  xhigh: '极高', max: '最高', ultra: '超高',
}
const modelName = (model: Model) => model.displayName || model.id
const effortName = (effort: string) => (efforts[effort] ?? effort) + '思考'
const currentModel = computed(() => props.models.find(model => model.id === props.model))
const modelText = computed(() => currentModel.value ? modelName(currentModel.value) : props.model || '模型')
const effortText = computed(() => props.effort ? effortName(props.effort) : '思考强度')
const modelDisabled = computed(() => props.disabled || (!props.hasModelAction && !props.models.some(model => model.efforts.length)))
const effortDisabled = computed(() => props.disabled || !currentModel.value?.efforts.length)

const panel = ref<HTMLDialogElement>()
const list = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const active = ref<Kind>()
let opener: HTMLButtonElement | undefined
const title = computed(() => active.value === 'model' ? '选择模型' : '选择思考强度')
const selected = computed(() => active.value === 'model' ? props.model : props.effort)
const options = computed(() => active.value === 'model'
  ? props.models.map(model => ({ value: model.id, label: modelName(model), disabled: !model.efforts.length }))
  : (currentModel.value?.efforts ?? []).map(effort => ({ value: effort, label: effortName(effort), disabled: false })))

const usableOptions = () => Array.from(list.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])

function focusOption(button: HTMLButtonElement | undefined) {
  button?.focus({ preventScroll: true })
  button?.scrollIntoView({ block: 'nearest' })
}

async function open(kind: Kind, event: MouseEvent) {
  if (!panel.value || active.value) return
  opener = event.currentTarget as HTMLButtonElement
  active.value = kind
  await nextTick()
  if (active.value !== kind || !panel.value) return
  panel.value.showModal()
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
  close()
  if (kind === 'model' && value !== props.model) emit('model', value)
  if (kind === 'effort' && value !== props.effort) emit('effort', value)
}

function navigate(event: KeyboardEvent) {
  const buttons = usableOptions()
  const index = buttons.indexOf(event.target as HTMLButtonElement)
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

watch([modelDisabled, effortDisabled], ([noModel, noEffort]) => {
  if ((active.value === 'model' && noModel) || (active.value === 'effort' && noEffort)) close()
})
</script>

<template>
  <button class="picker-trigger model-trigger" type="button" :disabled="modelDisabled"
    :aria-label="model ? '模型，' + modelText : '模型'" aria-haspopup="dialog"
    :aria-expanded="active === 'model'" @click="open('model', $event)">
    <span>{{ modelText }}</span><ChevronDown :size="13" aria-hidden="true" />
  </button>
  <button class="picker-trigger effort-trigger" type="button" :disabled="effortDisabled"
    :aria-label="effort ? '思考强度，' + effortText : '思考强度'" aria-haspopup="dialog"
    :aria-expanded="active === 'effort'" @click="open('effort', $event)">
    <span>{{ effortText }}</span><ChevronDown :size="13" aria-hidden="true" />
  </button>

  <Teleport to="body">
    <dialog ref="panel" class="picker-sheet" :aria-label="title"
      @click.self="dismissBackdrop" @close="restoreFocus">
      <header class="picker-header">
        <h2>{{ title }}</h2>
        <button ref="closeButton" class="picker-close" type="button" aria-label="关闭选择面板" @click="close">
          <X :size="19" aria-hidden="true" />
        </button>
      </header>
      <slot v-if="active === 'model'" name="model-action" :close="close" />
      <div ref="list" class="picker-options" role="group" :aria-label="title" @keydown="navigate">
        <button v-for="option in options" :key="option.value" class="picker-option" type="button"
          :aria-pressed="selected === option.value" :disabled="option.disabled" @click="choose(option.value)">
          <span>{{ option.label }}</span>
          <Check v-if="selected === option.value" :size="19" aria-hidden="true" />
        </button>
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
.picker-header h2 { margin: 0; font-size: 17px; font-weight: 650; }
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
  font-weight: 650;
}
.picker-option:disabled { color: var(--muted); }
@media (hover: hover) {
  .picker-trigger:not(:disabled):hover,
  .picker-close:hover,
  .picker-option:not(:disabled):hover { background: var(--control-hover); }
}
</style>
