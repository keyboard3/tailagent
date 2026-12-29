<script setup lang="ts">
import { inject, ref, onMounted, onBeforeUnmount } from 'vue'
import { Layers, Check, ChevronDown, RefreshCw, Laptop, PackageCheck, QrCode } from 'lucide-vue-next'
import { platformKey, names, type Platform } from './platform'
import { deviceKey, localEntry } from './devices'
import SystemUpdates from './SystemUpdates.vue'
const devices=inject(deviceKey)
const windows=document.documentElement.hasAttribute('data-windows')

defineProps<{ disabled?: boolean; compact?: boolean }>()
const hub = inject(platformKey)
const open = ref(false)
const root = ref<HTMLElement>()
const platformButton = ref<HTMLButtonElement>()
const updates = ref<InstanceType<typeof SystemUpdates>>()
function openUpdates() {
  open.value = false
  updates.value?.show()
}
function openConnection() {
  open.value = false
  platformButton.value?.focus()
  location.hash = 'connect'
}
function choose(name: Platform) {
  open.value = false
  hub?.choose(name)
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
  <div v-if="hub" ref="root" class="platform-menu" :class="{compact}" @keydown.esc.stop="open = false; platformButton?.focus()">
    <button ref="platformButton" type="button" class="platform-current" :aria-expanded="open" :disabled="disabled"
      aria-label="切换平台" @click="open = !open">
      <Layers :size="16" /><strong>{{ !compact && devices?.current.value ? devices.current.value.os+' · ' : '' }}{{ names[hub.current.value] }}</strong>
      <ChevronDown :size="15" :class="{ turned: open }" />
    </button>
    <div v-if="open" class="platform-choices" role="group" aria-label="本机平台">
      <button v-if="localEntry" type="button" class="device-link" @click="openConnection"><QrCode :size="16" />连接手机</button>
      <button v-if="!compact&&devices?.autoShared.value&&devices.current.value" type="button" class="device-link" @click="open=false;devices.select()">返回本机</button>
      <p v-if="devices&&windows&&!devices.autoShared.value&&devices.restricted.value&&!devices.current.value">请在原接管浏览器中管理设备。</p>
      <button v-else-if="devices && !compact" type="button" class="device-link" @click="open=false;devices.open()"><Laptop :size="16"/>设备管理</button>
      <button v-for="name of (['codex', ...hub.installed.value] as Platform[])" :key="name"
        type="button" :aria-pressed="hub.current.value === name" @click="choose(name)">
        {{ names[name] }} <Check v-if="hub.current.value === name" :size="15" />
      </button>
      <p v-if="hub.error.value" role="status">{{ hub.error.value }}</p>
      <p v-else-if="!hub.ready.value">正在查找本机平台…</p>
      <p v-else-if="!hub.installed.value.length">没有发现其他平台。</p>
      <p v-else-if="hub.companion">在多平台入口核对可用状态并打开，当前任务会继续运行。</p>
      <p v-else>切换视图会保留当前任务。首次连接会启动本机平台服务。</p>
      <button type="button" class="rescan" @click="hub.rescan"><RefreshCw :size="14" />{{ hub.companion ? '全部平台 · 重新检测' : '重新检测' }}</button>
      <button v-if="!devices?.current.value" type="button" class="updates-link" @click="openUpdates">
        <PackageCheck :size="16" aria-hidden="true" />系统更新
      </button>
    </div>
    <SystemUpdates v-if="!devices?.current.value" ref="updates" @closed="platformButton?.focus()" />
  </div>
</template>

<style scoped>
.platform-menu { position: relative; z-index: 5; flex: none; margin: 4px 12px 8px; color: var(--ink); }
.platform-menu button { display: flex; align-items: center; gap: 9px; min-height: 42px; border: 0; border-radius: 10px;
  background: transparent; padding: 0 12px; width: 100%; font-size: 14px; color: inherit; }
.platform-menu .platform-current { background: var(--raised); border: 1px solid var(--line); }
.platform-current strong { font-weight: 550; flex: 1; text-align: left; }
.platform-choices .device-link { border-bottom:1px solid var(--line);border-radius:0;color:var(--green) }
.turned { transform: rotate(180deg); }
.platform-choices { position: absolute; top: calc(100% + 4px); inset-inline: 0; padding: 5px; border-radius: 15px;
  border: 1px solid var(--edge); background: var(--raised); box-shadow: 0 10px 28px #15201f19; max-height: 57dvh; overflow: auto; }
.platform-choices button[aria-pressed=true] { color: var(--green); background: var(--control-active); justify-content: space-between; }
.platform-choices p { color: var(--muted); font-size: 12px; line-height: 1.6; margin: 7px 11px 0; }
.platform-choices .rescan { color: var(--green); font-size: 12px; }
.platform-choices .updates-link { border-top: 1px solid var(--line); border-radius: 0 0 10px 10px; }
.platform-choices .updates-link:hover { background: var(--control-hover); }
.platform-menu.compact { position: static; margin: 0; min-width: 0; flex: 1; z-index: auto; }
.compact .platform-current { gap: 7px; padding-inline: 10px; }
.compact .platform-current strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.compact .platform-current svg { flex: none; }
.compact .platform-current[aria-expanded=true] { border-color: var(--muted); }
.compact .platform-choices { z-index: 5; top: calc(100% + 7px); }
</style>
