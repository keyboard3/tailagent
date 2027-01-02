<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { CircleAlert } from 'lucide-vue-next'
import { hermesHandoffKey, type useHandoffHistory, type HandoffOffer, type HandoffSource } from './hermesHandoff'

const props = defineProps<{ capture: ReturnType<typeof useHandoffHistory>['capture'] }>()
const bridge = inject(hermesHandoffKey, undefined)
const dialog = ref<HTMLDialogElement>()
let initialText = ''
let source: HandoffSource
const temporary = ref(false)
const rearming = ref(false)
let timer: number | undefined
const draft = ref('')
const origin = ref('')
const target = ref('')
const preference = ref('')
const error = ref('')
const offer = shallowRef<HandoffOffer>()
const sourceValid = shallowRef<() => boolean>()
const sending = ref(false)
const unsafe = computed(() => draft.value.includes('@') || /^\s*[!\/]/.test(draft.value))
const tooLong = computed(() => draft.value.length > 60000)
const valid = computed(() => bridge?.available.value && bridge.host.value === target.value && bridge.base.preference.value === preference.value && sourceValid.value?.())
let revision = 0

function clear() {
  ++revision
  dialog.value?.close()
  clearTimeout(timer)
  rearming.value = temporary.value = false
  initialText = draft.value = ''
  sourceValid.value = undefined
  offer.value = undefined
}
onBeforeUnmount(clear)
watch(valid, current => {
  if (!current && sourceValid.value && !sending.value) {
    ++revision
    offer.value = undefined
    error.value = '来源、设备或默认基座已变化，请取消后重新选择。'
  }
})

async function preview(text: string, label: string, message: HandoffSource, check: () => boolean) {
  if (!bridge || sending.value || !dialog.value || dialog.value.open) return
  const request = ++revision
  error.value = ''
  origin.value = label
  source = message
  initialText = draft.value = text
  target.value = bridge.host.value
  preference.value = bridge.base.preference.value
  sourceValid.value = check
  dialog.value.showModal()
  if (!text.trim()) {
    error.value = '请在同一条消息正文内选择文字，或取消选区后交接整条消息。'
    return
  }
  if (!valid.value) {
    error.value = '来源消息尚未同步，请稍后重新选择。'
    return
  }
  try {
    const prepared = await bridge.prepare()
    if (request === revision && valid.value) offer.value = prepared
  } catch (cause) {
    if (request === revision) error.value = cause instanceof Error ? cause.message : '无法核对 Hermes 配置，请稍后重试。'
  }
}
defineExpose({ preview })

async function confirm() {
  const prepared = offer.value
  if (!bridge || !prepared || !valid.value || !draft.value.trim() || tooLong.value || unsafe.value ||
      sending.value || rearming.value || !dialog.value?.open) return
  sending.value = true
  try {
    const commit = props.capture(prepared, {
      ...source, mode: initialText === draft.value ? source.mode : 'edited'
    }, temporary.value)
    if (!commit) {
      // A repeated click on the original button is not consent to a temporary receipt.
      temporary.value = rearming.value = true
      timer = window.setTimeout(() => { rearming.value = false }, 550)
      return
    }
    const result = await bridge.send(prepared, draft.value).catch(() => ({ status: 'unknown' as const }))
    commit(result)
    clear()
  } catch {
    offer.value = undefined
    error.value = '交接记录异常，请先在 Hermes 中核对是否已收到。'
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="hermes-handoff-dialog" aria-label="交给 Hermes" @keydown.stop @click.stop
    @cancel.prevent="!sending && clear()">
    <h2>{{ bridge?.base.current.value ? '交给默认基座 Hermes' : '交给 Hermes' }}</h2>
    <p>{{ target }} · {{ offer ? '配置 ' + offer.profile : error ? '配置未确认' : '正在核对配置…' }}</p>
    <p>Hermes 将在新会话中按自己的默认目录和权限执行。只发送下方文字，不附带文件、其他历史或 Codex 权限。结果不会自动发给 Codex。</p>
    <label>{{ origin }} · 可编辑
      <textarea v-model="draft" :rows="temporary ? 4 : 8" :readonly="sending" aria-label="交接文字" />
    </label>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="unsafe" role="alert">Hermes 可能展开文件引用或按命令执行。请改写含 @ 的文字，且不要以 / 或 ! 开头。</p>
    <p v-else-if="tooLong" role="alert">请将交接文字缩短到 60,000 个字符以内。</p>
    <div v-else-if="temporary" class="storage-warning" role="alert">
      <CircleAlert :size="16" aria-hidden="true" />
      <div><strong>无法保存交接记录</strong><br>任务尚未发送。若继续，记录仅在本页保留，刷新后需到 Hermes 查看。</div>
    </div>
    <footer>
      <button type="button" class="hermes-handoff-cancel" :disabled="sending" @click="clear">取消</button>
      <button type="button" class="hermes-handoff-confirm" :disabled="!offer || !valid || !draft.trim() || tooLong || unsafe || sending || rearming" @click="confirm">
        {{ sending ? '正在交接…' : temporary ? '仍然发送' : '确认交给 Hermes' }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.hermes-handoff-dialog {
  box-sizing: border-box; width: min(510px, 94vw); max-height: 90dvh; margin: auto; padding: 20px;
  background: var(--raised); color: var(--ink); border: 1px solid var(--line); border-radius: 20px;
  box-shadow: 0 14px 56px #0002; overflow-wrap: anywhere;
}
dialog::backdrop { background: #0006; }
h2 { font-size: 18px; margin: 0; }
p { color: var(--muted); margin: 6px 0 0; font-size: 13px; line-height: 1.6; }
label { display: block; font-size: 14px; margin-top: 14px; }
textarea {
  display: block; box-sizing: border-box; resize: vertical; margin-top: 6px; padding: 12px; width: 100%;
  max-height: 40dvh; font: inherit; font-size: 16px; line-height: 1.5; color: inherit;
  background: var(--base); border: 1px solid var(--edge); border-radius: 12px;
}
footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
footer { justify-content: flex-end; margin-top: 16px; }
button {
  min-height: 42px; padding: 0 14px; font: inherit; font-size: 14px; cursor: pointer;
  background: var(--control); color: var(--ink); border: none; border-radius: 99px;
}
button:disabled { opacity: .55; cursor: default; }
.hermes-handoff-confirm { background: var(--accent); color: var(--on-accent); }
.storage-warning {
  display: flex; gap: 8px; margin-top: 16px; padding: 10px 12px; border-radius: 12px;
  background: #fff6e9; color: #874800; font-size: 13px; line-height: 1.6;
}
.storage-warning svg { flex: none; margin-top: 3px; }
:root[data-theme="dark"] .storage-warning { color: #efbf78; background: #3b3227; }
</style>
