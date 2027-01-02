<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { LoaderCircle, Pin, PinOff, Ellipsis, ArrowUp, ArrowDown } from 'lucide-vue-next'
import { showPinAction, titleOf, type Thread } from './thread'
import PinButton from './PinButton.vue'

const props = defineProps<{
  thread: Thread
  selected: boolean
  disabled: boolean
  busy: boolean
  waiting: boolean
  running: boolean
  unread: boolean
  subtitle?: string
  desktopPin?: boolean
  pinOrder?: string[]
}>()
const emit = defineEmits<{ select: []; togglePin: []; move: [step: -1 | 1] }>()
const title = computed(() => titleOf(props.thread))
const canTogglePin = computed(() => showPinAction(props.thread))
const position = computed(() => props.pinOrder?.indexOf(props.thread.id) ?? -1)
const sortable = computed(() => position.value >= 0 && (props.pinOrder?.length ?? 0) > 1)
function movePin(step: -1 | 1) {
  menu.value?.close()
  if (!props.busy && sortable.value) emit('move', step)
}
const menu = ref<HTMLDialogElement>()
let hold: { timer: number; x: number; y: number } | undefined
function cancelHold() {
  if (hold) window.clearTimeout(hold.timer)
  hold = undefined
}
function startHold(event: PointerEvent) {
  cancelHold()
  if (event.pointerType === 'mouse' || !event.isPrimary || props.busy || !canTogglePin.value) return
  const timer = window.setTimeout(() => {
    hold = undefined
    if (!props.busy && canTogglePin.value) menu.value?.showModal()
  }, 500)
  hold = { timer, x: event.clientX, y: event.clientY }
}
function move(event: PointerEvent) {
  if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) cancelHold()
}
function togglePin() {
  menu.value?.close()
  if (!props.busy && canTogglePin.value) emit('togglePin')
}
onBeforeUnmount(cancelHold)
</script>

<template>
  <div class="phone-row pinned-row" :data-thread-id="thread.id" :class="{ waiting }">
    <button type="button" class="phone-thread" :title="title" :aria-current="selected || undefined"
      :disabled="disabled" @click="!menu?.open && emit('select')"
      @pointerdown="startHold" @pointermove="move" @pointercancel="cancelHold" @pointerup="cancelHold"
      @touchend="menu?.open && $event.preventDefault()"
      @contextmenu="canTogglePin && $event.preventDefault()">
      <slot name="icon" />
      <span class="phone-thread-copy"><strong>{{ title }}</strong><small v-if="thread.sharedPin">{{ thread.sharedPinWritable ? '其他账号 · 共享置顶' : '其他账号 · 只读' }}</small><small v-else-if="subtitle">{{ subtitle }}</small></span>
      <slot name="device" />
      <LoaderCircle v-if="running" class="pin-state phone-spin" :size="14" aria-label="处理中" />
      <span v-else-if="unread" class="pin-state unread-dot" role="img" aria-label="未读回复"></span>
    </button>
    <button v-if="sortable" type="button" class="icon-button pin-button pin-menu" :disabled="busy"
      title="置顶会话操作" :aria-label="'置顶会话操作：' + title" @click="menu?.showModal()">
      <LoaderCircle v-if="waiting" class="phone-spin" :size="15" />
      <Ellipsis v-else :size="17" />
    </button>
    <button v-else-if="canTogglePin && thread.pinned" type="button" class="icon-button pin-button unpin" :disabled="busy"
      title="取消置顶" :aria-label="'取消置顶：' + title" @click="togglePin">
      <LoaderCircle v-if="waiting" class="phone-spin" :size="15" />
      <Pin v-else :size="15" fill="currentColor" />
    </button>
    <PinButton v-else-if="canTogglePin && desktopPin" :thread="thread" :busy="busy" :waiting="waiting" @toggle="togglePin" />
    <dialog v-if="canTogglePin || sortable" ref="menu" aria-label="置顶会话操作" @keydown.esc.stop @pointerdown.self.prevent="menu?.close()">
      <div>
        <strong>{{ title }}</strong>
        <template v-if="sortable">
          <button type="button" :disabled="busy || position === 0" @click="movePin(-1)"><ArrowUp :size="17" />上移一位</button>
          <button type="button" :disabled="busy || position === pinOrder!.length - 1" @click="movePin(1)"><ArrowDown :size="17" />下移一位</button>
        </template>
        <button v-if="canTogglePin" type="button" :disabled="busy" @click="togglePin">
          <component :is="thread.pinned ? PinOff : Pin" :size="17" />{{ thread.pinned ? '取消置顶' : '置顶会话' }}
        </button>
        <button type="button" @click="menu?.close()">取消</button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.pinned-row { position: relative; }
.pinned-row .phone-thread { min-height: 34px; padding: 5px 10px; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.pinned-row .phone-thread strong { font-weight: 400; }
.pinned-row .phone-thread[aria-current] strong { font-weight: 600; }
.unread-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #1683ff; }
.pinned-row .pin-menu { flex: none; width: 40px; height: 38px; color: var(--muted); }
dialog button:disabled { opacity: .4; }
.pinned-row .unpin { position: absolute; inset-inline-end: 3px; width: 30px; height: 30px;
  opacity: 0; pointer-events: none; color: var(--muted); }
.pinned-row:has(.unpin):is(:focus-within,.waiting) .unpin { opacity: 1; pointer-events: auto; }
.pinned-row:has(.unpin):is(:focus-within,.waiting) .phone-thread { padding-inline-end: 37px; }
.pinned-row:has(.unpin):is(:focus-within,.waiting) .pin-state { display: none; }
@media (hover: hover) {
  .pinned-row:hover { background: var(--control-hover); }
  .pinned-row:hover .unpin { opacity: 1; pointer-events: auto; }
  .pinned-row:hover:has(.unpin) .phone-thread { padding-inline-end: 37px; }
  .pinned-row:hover:has(.unpin) .pin-state { display: none; }
  .pinned-row .unpin:hover { color: var(--ink); background: var(--control-active); }
}
@media (pointer: coarse) {
  .pinned-row .phone-thread { min-height: 44px; }
  .pinned-row .unpin { height: 42px; }
}
dialog { width: min(320px, 90vw); border: 1px solid var(--line); border-radius: 16px; padding: 0; color: var(--ink); background: var(--raised); }
dialog::backdrop { background: #0005; }
dialog div { padding: 12px; }
dialog strong { display: block; padding: 8px; overflow-wrap: anywhere; }
dialog button { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 46px;
  background: transparent; color: inherit; border: 0; border-top: 1px solid var(--line); }
</style>
