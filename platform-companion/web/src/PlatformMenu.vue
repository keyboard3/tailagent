<script setup lang="ts">
import { inject, ref, onMounted, onBeforeUnmount } from 'vue'
import { Layers, Check, ChevronDown, Settings2 } from 'lucide-vue-next'
import AgentIcon from '../../../web/src/AgentIcon.vue'
import { names as desktopNames } from '../../../web/src/platform'
import { platformKey, names, type Platform } from './platform'

defineProps<{ disabled?: boolean }>()
const hub = inject(platformKey)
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
      <AgentIcon v-if="desktop" :name="hub.current.value" /><Layers v-else :size="16" />
      <strong>{{ (desktop ? desktopNames : names)[hub.current.value] }}</strong>
      <ChevronDown :size="15" :class="{ turned: open }" />
    </button>
    <div v-if="open" class="platform-choices" role="group" aria-label="本机平台">
      <button v-for="name of (['codex', ...hub.installed.value] as Platform[])" :key="name"
        type="button" :aria-pressed="hub.current.value === name" :disabled="name!=='codex' && !hub.ready.value" @click="choose(name)">
        <AgentIcon v-if="desktop" :name="name" />
        <span>{{ (desktop ? desktopNames : names)[name] }}</span> <Check v-if="hub.current.value === name" :size="15" />
      </button>
      <p v-if="hub.error.value" role="status">{{ hub.error.value }}</p>
      <button type="button" class="manage" aria-haspopup="dialog" :disabled="disabled" @click="manage">
        <Settings2 :size="16" />智能体管理
      </button>
      <button v-if="!desktop" type="button" @click="emit('home')"><Layers :size="16"/>全部平台</button>
    </div>
  </div>
</template>

<style scoped>
.platform-menu {
  position: relative; z-index: 5; flex: none; margin: 4px 12px 8px;
  color: light-dark(#222, #f0f0f0);
  --menu-border: light-dark(#e4e4e4, #404040);
  --menu-hover: light-dark(#f1f1f1, #363636);
  --menu-surface: light-dark(#fff, #262626);
}
.platform-menu button { display: flex; align-items: center; gap: 9px; min-height: 44px; border: 0; border-radius: 8px;
  background: transparent; padding: 0 12px; width: 100%; font-size: 14px; color: inherit; }
.platform-menu .platform-current { background: var(--menu-surface); border: 1px solid var(--menu-border); }
.platform-current strong { font-weight: 550; flex: 1; text-align: left; }
.turned { transform: rotate(180deg); }
.platform-choices { position: absolute; top: calc(100% + 4px); inset-inline: 0; padding: 5px; border-radius: 12px;
  border: 1px solid var(--menu-border); background: var(--menu-surface); box-shadow: 0 8px 24px #0002;
  max-height: 57dvh; overflow: auto; overscroll-behavior: contain; }
.platform-choices p { color: var(--muted); font-size: 12px; line-height: 1.6; margin: 7px 11px 0; }
.platform-menu button:enabled:hover, .platform-choices button[aria-pressed=true] { background: var(--menu-hover); }
.platform-menu button:focus-visible { outline-color: currentColor; }
.platform-choices button span { flex: 1; text-align: start; }
.platform-choices .manage { border-top: 1px solid var(--menu-border); border-radius: 0 0 8px 8px; margin-top: 4px; }
@media (min-width: 768px) {
  .platform-menu button { min-height: 36px; }
}
</style>
