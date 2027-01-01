<script setup lang="ts">
import { computed, watch, inject, ref, onMounted, onBeforeUnmount } from 'vue'
import AgentIcon from './AgentIcon.vue'
import { Check, ChevronDown, RefreshCw, Laptop, PackageCheck, QrCode, SlidersHorizontal } from 'lucide-vue-next'
import { platformKey, names, agentLabels, type AgentFilter } from './platform'
import { deviceKey, localEntry } from './devices'
import SystemUpdates from './SystemUpdates.vue'
const devices=inject(deviceKey)
const windows=document.documentElement.hasAttribute('data-windows')

const props=defineProps<{ disabled?: boolean; compact?: boolean }>()
const hub = inject(platformKey)
const combined = computed(() => props.compact && devices?.autoShared.value)
const filtering = computed(() => combined.value && devices?.all.value)
const current = computed<AgentFilter>(() => combined.value && devices && (filtering.value || devices.filter.value==='all')
  ? devices.filter.value : hub?.current.value ?? 'codex')
watch(() => hub?.ready.value ? hub.installed.value : undefined, list => {
  if (devices && !devices.current.value && list) devices.installed.value=list
}, { immediate:true })
const choices = computed<AgentFilter[]>(() => {
  const extras=filtering.value && devices?.current.value ? devices.installed.value :
    manageHere.value && !filtering.value && hub?.selectable ? hub.selectable.value : hub?.installed.value ?? []
  return combined.value ? ['all','codex',...extras] : ['codex',...extras]
})
const open = ref(false)
const manageHere = computed(() => !!hub?.manage)
function manage() {
  open.value = false
  platformButton.value?.focus()
  hub?.manage?.()
}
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
function choose(name: AgentFilter) {
  open.value = false
  if (combined.value && devices) {
    devices.filter.value=name
    if (filtering.value || name==='all') return
  }
  if(name!=='all')hub?.choose(name)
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
      <AgentIcon :name="current" /><strong>{{ !compact && devices?.current.value ? devices.current.value.os+' · ' : '' }}{{ combined ? agentLabels[current] : names[hub.current.value] }}</strong>
      <ChevronDown :size="15" :class="{ turned: open }" />
    </button>
    <div v-if="open" class="platform-choices" role="group" :aria-label="filtering?'智能体筛选':'本机平台'">
      <button v-if="localEntry" type="button" class="device-link" @click="openConnection"><QrCode :size="16" />连接手机</button>
      <button v-if="!compact&&devices?.autoShared.value&&devices.current.value" type="button" class="device-link" @click="open=false;devices.select()">返回本机</button>
      <p v-if="devices&&windows&&!devices.autoShared.value&&devices.restricted.value&&!devices.current.value">请在原接管浏览器中管理设备。</p>
      <button v-else-if="devices && !compact" type="button" class="device-link" @click="open=false;devices.open()"><Laptop :size="16"/>设备管理</button>
      <button v-for="name of choices" :key="name"
        type="button" :aria-pressed="current === name" @click="choose(name)">
        <AgentIcon :name="name" /><span>{{ combined || name==='all' ? agentLabels[name] : names[name] }}</span> <Check v-if="current === name" :size="15" />
      </button>
      <button v-if="manageHere" type="button" class="manage" :disabled="disabled" @click="manage">
        <SlidersHorizontal :size="16"/>智能体管理
      </button>
      <template v-else-if="!filtering">
        <p v-if="hub.error.value" role="status">{{ hub.error.value }}</p>
        <p v-else-if="!hub.ready.value">正在查找本机平台…</p>
        <p v-else-if="!hub.installed.value.length">没有发现其他平台。</p>
        <p v-else-if="hub.companion">在多平台入口核对可用状态并打开，当前任务会继续运行。</p>
        <p v-else>切换视图会保留当前任务。首次连接会启动本机平台服务。</p>
        <button type="button" class="rescan" @click="hub.rescan"><RefreshCw :size="14" />{{ hub.companion ? '全部平台 · 重新检测' : '重新检测' }}</button>
      </template>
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
.platform-choices button span { flex:1; text-align:start; }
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
.platform-menu {
  --green: light-dark(#222, #eee);
  --ink: var(--green);
  --raised: light-dark(#fff, #292929);
  --line: light-dark(#e7e7e7, #404040);
  --edge: var(--line);
  --control-active: light-dark(#efefef, #414141);
  --control-hover: light-dark(#f5f5f5, #383838);
}
.platform-choices { box-shadow: 0 4px 18px #0001, 0 1px 3px #0001; border-radius: 13px; overscroll-behavior: contain; }
.platform-choices .manage { border-top: 1px solid var(--line); border-radius: 0; margin-top: 4px; }
@media (min-width: 768px) {
  .platform-choices button { min-height: 36px; font-size: 13px; border-radius: 8px; }
  .platform-choices button:hover { background: var(--control-hover); }
}
</style>
