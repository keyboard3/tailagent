<script setup lang="ts">
import { inject } from 'vue'
import { Settings2 } from 'lucide-vue-next'
import { availablePeer, deviceKey } from './devices'

const devices=inject(deviceKey)
const localName=document.documentElement.hasAttribute('data-windows')?'Windows':'Mac'
</script>

<template>
  <div v-if="devices?.autoShared.value" class="device-list" role="group" aria-label="设备">
    <button type="button" :aria-pressed="devices.all.value" @click="devices.showAll()">全部设备</button>
    <button type="button" :aria-pressed="!devices.all.value&&!devices.current.value" @click="devices.select()">
      {{ localName }} · 本机
    </button>
    <button v-for="peer in devices.peers.value" :key="peer.id" type="button"
      :aria-pressed="devices.current.value?.id===peer.id" :disabled="!availablePeer(peer)"
      @click="devices.select(peer)">
      {{ peer.name }}{{ peer.disabled?' · 已禁用':!peer.online?' · 离线':!peer.shared?' · 不支持共享':'' }}
    </button>
    <button type="button" aria-label="设备管理" title="设备管理" @click="devices.open()"><Settings2 :size="16"/></button>
  </div>
</template>

<style scoped>
.device-list{display:flex;flex-wrap:wrap;gap:5px;margin:4px 12px 8px;flex:none}
button{min-height:36px;padding:6px 10px;border:1px solid var(--line);border-radius:10px;background:var(--raised);color:var(--ink);font-size:13px;overflow-wrap:anywhere}
button[aria-pressed=true]{background:var(--control-active);color:var(--green);font-weight:600}
button:disabled{color:var(--muted)}
button:last-child{display:grid;place-items:center}
</style>
