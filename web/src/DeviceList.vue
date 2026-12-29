<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, ChevronDown, Laptop, Monitor, PanelsTopLeft, Settings } from 'lucide-vue-next'
import { availablePeer, deviceKey } from './devices'

defineProps<{ disabled?: boolean }>()
const devices = inject(deviceKey)!
const localName = computed(() => devices.localAlias.value ||
  (document.documentElement.hasAttribute('data-windows') ? 'Windows' : 'Mac'))
const active = computed(() => devices.current.value)
const label = computed(() => devices.all.value ? '全部设备' : active.value
  ? active.value.alias || active.value.name : devices.localAlias.value || localName.value + ' · 本机')
const open = ref(false)
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
function close() {
  open.value = false
  trigger.value?.focus()
}
function outside(event: Event) {
  if (!root.value?.contains(event.target as Node)) open.value = false
}
onMounted(() => {
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('focusin', outside)
})
</script>

<template>
  <div ref="root" class="device-list" @keydown.esc.stop="close">
    <button ref="trigger" type="button" class="device-trigger" aria-label="切换设备" :title="label"
      :aria-expanded="open" :disabled="disabled" @click="open = !open">
      <PanelsTopLeft v-if="devices.all.value" :size="16" /><Monitor v-else :size="16" />
      <strong>{{ label }}</strong><ChevronDown :size="15" />
    </button>
    <div v-if="open" class="device-choices" role="group" aria-label="设备">
      <button type="button" :aria-pressed="devices.all.value" :disabled="disabled" @click="close(); devices.showAll()">
        <PanelsTopLeft :size="17" /><span>全部设备</span><Check v-if="devices.all.value" :size="16" />
      </button>
      <hr>
      <button type="button" :aria-pressed="!devices.all.value && !active" :disabled="disabled"
        @click="close(); devices.select()">
        <Laptop :size="17" /><span>{{ localName }}</span><small>本机</small>
        <Check v-if="!devices.all.value && !active" :size="16" />
      </button>
      <button v-for="peer in devices.peers.value" :key="peer.id" type="button" :title="peer.name"
        :aria-pressed="!devices.all.value && active?.id === peer.id" :disabled="disabled || !availablePeer(peer)"
        @click="close(); devices.select(peer)">
        <Laptop :size="17" /><span>{{ peer.alias || peer.name }}</span>
        <small :class="{ online: availablePeer(peer) }">{{ peer.disabled ? '已禁用' : !peer.online ? '离线' : availablePeer(peer) ? '在线' : '不支持共享' }}</small>
        <Check v-if="!devices.all.value && active?.id === peer.id" :size="16" />
      </button>
      <hr>
      <button type="button" @click="close(); devices.open()"><Settings :size="17" />管理设备</button>
    </div>
  </div>
</template>

<style scoped>
.device-list { min-width: 0; flex: 1; }
button { display: flex; width: 100%; align-items: center; gap: 10px; min-height: 42px; padding: 7px 11px;
  font-size: 14px; color: var(--ink); background: none; border: 0; border-radius: 10px; text-align: start; }
svg, small { flex: none; }
strong, span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
strong { font-weight: 550; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.device-trigger { gap: 7px; padding-inline: 10px; background: var(--raised); border: 1px solid var(--line); }
.device-trigger[aria-expanded=true] { border-color: var(--muted); }
.device-trigger[aria-expanded=true] svg:last-child { transform: rotate(180deg); }
.device-choices { position: absolute; z-index: 5; top: calc(100% + 7px); inset-inline-start: 0; width: min(100%, 260px);
  max-height: min(57dvh, calc(100dvh - 220px)); overflow-y: auto; overscroll-behavior: contain; padding: 6px;
  border-radius: 15px; border: 1px solid var(--edge); background: var(--raised); box-shadow: 0 10px 28px #15201f20; }
button:disabled, small { color: var(--muted); }
small { font-size: 12px; }
button:hover:enabled { background: var(--control-hover); }
button[aria-pressed=true] { background: var(--control-active); font-weight: 550; }
hr { border: none; border-top: 1px solid var(--line); margin: 4px 7px; }
.online { color: #13794e; }
:root[data-theme="dark"] .online { color: #60d99f; }
.online::before { content: ''; display: inline-block; width: 7px; height: 7px; margin-inline-end: 5px;
  border-radius: 50%; background: #22ac72; vertical-align: 1px; }
</style>
