<script setup lang="ts">
import { computed, watch, inject, ref, onMounted, onBeforeUnmount } from 'vue'
import AgentIcon from './AgentIcon.vue'
import { Check, ChevronDown, ChevronRight, RefreshCw, Laptop, PackageCheck, QrCode, SlidersHorizontal } from 'lucide-vue-next'
import { agentGroups } from './agentCatalog'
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
const groups = computed(() => {
  const extras=filtering.value && devices?.current.value ? devices.installed.value :
    manageHere.value && !filtering.value && hub?.selectable ? hub.selectable.value : hub?.installed.value ?? []
  return agentGroups.map(({title,agents})=>({
    title, agents:agents.filter(name=>name==='codex'||extras.includes(name))
  })).filter(group=>group.agents.length)
})
const open = ref(false)
const keepalive=ref<{paused:boolean;legacy:boolean;failed:boolean}>()
const saving=ref(false)
const keepaliveError=ref('')
async function updateKeepalive(paused?:boolean){
  if(saving.value)return
  saving.value=true
  keepaliveError.value=''
  try{
    const response=await fetch('/api/shared/keepalive',{
      method:paused===undefined?'GET':'POST',redirect:'error',cache:'no-store',
      headers:{'X-Mobile-Request':'1','Content-Type':'application/json'},
      body:paused===undefined?undefined:JSON.stringify({paused}),signal:AbortSignal.timeout(10000)
    })
    if(response.status===404){keepalive.value=undefined;return}
    if(!response.ok)throw Error()
    keepalive.value=await response.json()
  }catch{keepaliveError.value='无法确认 Codex 保活设置，请重新打开菜单。'}
  finally{saving.value=false}
}
watch(open,show=>{
  if(show&&windows&&localEntry&&!devices?.current.value)void updateKeepalive()
})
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
      <button v-if="combined" type="button" :aria-pressed="current==='all'" @click="choose('all')">
        <AgentIcon name="all" /><span>{{ agentLabels.all }}</span><Check v-if="current==='all'" :size="15" />
      </button>
      <div v-for="group of groups" :key="group.title" role="group" :aria-label="group.title">
        <div class="group-title">{{ group.title }}</div>
        <button v-for="name of group.agents" :key="name" type="button" :aria-pressed="current === name" @click="choose(name)">
          <AgentIcon :name="name" /><span>{{ combined ? agentLabels[name] : names[name] }}</span>
          <Check v-if="current === name" :size="15" />
        </button>
      </div>
      <button v-if="manageHere" type="button" class="manage" :disabled="disabled" @click="manage">
        <SlidersHorizontal :size="17"/><span>智能体管理</span><ChevronRight :size="15"/>
      </button>
      <template v-else-if="!filtering">
        <p v-if="hub.error.value" role="status">{{ hub.error.value }}</p>
        <p v-else-if="!hub.ready.value">正在查找本机平台…</p>
        <p v-else-if="!hub.installed.value.length">没有发现其他平台。</p>
        <p v-else-if="hub.companion">在多平台入口核对可用状态并打开，当前任务会继续运行。</p>
        <p v-else>切换视图会保留当前任务。首次连接会启动本机平台服务。</p>
        <button type="button" class="rescan" @click="hub.rescan"><RefreshCw :size="14" />{{ hub.companion ? '全部平台 · 重新检测' : '重新检测' }}</button>
      </template>
      <p v-if="devices&&windows&&!devices.autoShared.value&&devices.restricted.value&&!devices.current.value">请在原接管浏览器中管理设备。</p>
      <button v-else-if="devices && !compact" type="button" @click="open=false;devices.open()">
        <Laptop :size="17"/><span>设备管理</span><ChevronRight :size="15"/>
      </button>
      <button v-if="!compact&&devices?.autoShared.value&&devices.current.value" type="button" @click="open=false;devices.select()">返回本机</button>
      <button v-if="localEntry" type="button" @click="openConnection"><QrCode :size="17" /><span>连接手机</span><ChevronRight :size="15"/></button>
      <template v-if="windows&&localEntry&&!devices?.current.value">
        <button v-if="keepalive" type="button" :disabled="saving" @click="updateKeepalive(!keepalive.paused)">
          <RefreshCw :size="17"/><span>{{keepalive.paused?'恢复 Codex 保活':'暂停 Codex 保活'}}</span>
        </button>
        <button v-if="keepalive?.failed&&!keepalive.paused" type="button" :disabled="saving" @click="updateKeepalive(false)">重试 Codex 保活</button>
        <p v-if="keepalive?.legacy">共享服务仍在运行旧版本。保活设置将在下次登录 Windows 后生效。</p>
        <p v-if="keepaliveError" role="alert">{{keepaliveError}}</p>
      </template>
      <button v-if="!devices?.current.value" type="button" @click="openUpdates">
        <PackageCheck :size="17" aria-hidden="true" /><span>系统更新</span><ChevronRight :size="15"/>
      </button>
    </div>
    <SystemUpdates v-if="!devices?.current.value" ref="updates" @closed="platformButton?.focus()" />
  </div>
</template>

<style scoped src="./platform-menu.css"></style>
