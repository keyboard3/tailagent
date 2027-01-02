<script setup lang="ts">
import { computed, inject, ref, onMounted, onBeforeUnmount } from 'vue'
import { Layers, Check, ChevronDown, ChevronRight, Settings2 } from 'lucide-vue-next'
import AgentIcon from '../../../web/src/AgentIcon.vue'
import { agentGroups } from '../../../web/src/agentCatalog'
import { names as desktopNames } from '../../../web/src/platform'
import { platformKey, names, type Platform } from './platform'

defineProps<{ disabled?: boolean }>()
const hub = inject(platformKey)
const groups = computed(() => agentGroups.map(({title,agents})=>({
  title, agents:agents.filter((name):name is Platform => name==='codex'||hub?.installed.value.some(item=>item===name)===true)
})).filter(group=>group.agents.length))
const open = ref(false)
const emit = defineEmits<{ home: [] }>()
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const wide = matchMedia('(min-width: 768px)')
const desktop = ref(wide.matches)
function resize() { desktop.value = wide.matches }
function dismiss() {
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}
function manage(){
  dismiss()
  hub?.manage()
}
function choose(name: Platform) {
  open.value = false
  hub?.choose(name)
}
function outside(event: Event) {
  if (!root.value?.contains(event.target as Node)) open.value = false
}
onMounted(() => {
  wide.addEventListener('change', resize)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
})
onBeforeUnmount(() => {
  wide.removeEventListener('change', resize)
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('focusin', outside)
})
</script>

<template>
  <div v-if="hub" ref="root" class="platform-menu" @keydown.esc.stop="dismiss">
    <button ref="trigger" type="button" class="platform-current" :aria-expanded="open" :disabled="disabled"
      aria-label="切换平台" @click="open = !open">
      <AgentIcon :name="hub.current.value" />
      <strong>{{ (desktop ? desktopNames : names)[hub.current.value] }}</strong>
      <ChevronDown :size="15" :class="{ turned: open }" />
    </button>
    <div v-if="open" class="platform-choices" role="group" aria-label="本机平台">
      <div v-for="group of groups" :key="group.title" role="group" :aria-label="group.title">
        <div class="group-title">{{ group.title }}</div>
        <button v-for="name of group.agents" :key="name" type="button" :aria-pressed="hub.current.value === name"
          :disabled="name!=='codex' && !hub.ready.value" @click="choose(name)">
          <AgentIcon :name="name" />
          <span>{{ (desktop ? desktopNames : names)[name] }}</span><Check v-if="hub.current.value === name" :size="15" />
        </button>
      </div>
      <p v-if="hub.error.value" role="status">{{ hub.error.value }}</p>
      <button type="button" class="manage" aria-haspopup="dialog" :disabled="disabled" @click="manage">
        <Settings2 :size="17" /><span>智能体管理</span><ChevronRight :size="15"/>
      </button>
      <button v-if="!desktop" type="button" @click="emit('home')"><Layers :size="17"/><span>全部平台</span><ChevronRight :size="15"/></button>
    </div>
  </div>
</template>

<style scoped src="../../../web/src/platform-menu.css"></style>
