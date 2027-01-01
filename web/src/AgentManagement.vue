<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft, Monitor, RefreshCw } from 'lucide-vue-next'
import AgentIcon from './AgentIcon.vue'
import { agentDescriptions, agentGroups } from './agentCatalog'
import { names, type External, type Platform } from './platform'

const props = withDefaults(defineProps<{
  host: string
  current?: Platform
  supported: External[]
  detected: External[]
  connected: External[]
  failed: External[]
  blocked?: External[]
  scanning: boolean
  error: string
  opening?: boolean
  openError?: string
  canReturn: boolean
  backLabel?: string
  canOpen?: boolean
}>(), { canOpen: true })
const emit = defineEmits<{ back: []; refresh: []; open: [name: Platform] }>()

function agentRow(name: Platform) {
  const current = props.current === name
  const detected = name !== 'codex' && props.detected.includes(name)
  const blocked = detected && props.blocked?.includes(name)
  const connected = detected && !blocked && props.connected.includes(name)
  const failed = detected && !blocked && !connected && props.failed.includes(name)
  const missing = name !== 'codex' && !current && !detected && !props.scanning && !props.error
  let status = ''
  if (blocked) status = '访问受限'
  else if (connected) status = '已连接'
  else if (failed) status = '连接失败'
  else if (detected) status = '已检测到'
  else if (missing) status = '未检测到'
  const canOpen = !current && (name === 'codex' || (detected && !blocked && !props.scanning))
  return { name, current, failed, missing, status, canOpen }
}

const groups = computed(() => agentGroups.map(({ title, agents }) => {
  const rows = agents.filter(name => {
    if (name === 'codex') return true
    if (name === 'dshphone') return props.supported.includes(name) && props.detected.includes(name)
    return props.current === name || props.supported.includes(name)
  }).map(agentRow)
  return { title, rows }
}).filter(group => group.rows.length))
</script>

<template>
  <div class="agent-management">
    <div class="settings">
      <button v-if="canReturn" class="back" @click="emit('back')">
        <ArrowLeft :size="16" />{{ backLabel || '返回会话' }}
      </button>
      <header>
        <div>
          <h1>智能体管理</h1>
          <div class="host"><Monitor :size="15" />{{ host || '本机' }}</div>
        </div>
        <button :disabled="scanning || opening" @click="emit('refresh')">
          <RefreshCw :size="14" />{{ scanning ? '检测中' : '重新检测' }}
        </button>
      </header>
      <p v-if="!scanning && (error || openError)" class="issue" role="alert">{{ error || openError }}</p>
      <p v-if="opening" role="status">正在打开助手…</p>
      <p v-else-if="!scanning && !canOpen" role="status">当前无法切换助手</p>
      <section v-for="group in groups" :key="group.title">
        <h2>{{ group.title }}</h2>
        <div v-for="row in group.rows" :key="row.name" class="agent-row"
          :class="{ missing: row.missing }" :data-agent="row.name">
          <span class="icon"><AgentIcon :name="row.name" /></span>
          <div class="identity">
            <div class="name">
              {{ row.name === 'hermes' ? 'Hermes Agent' : names[row.name] }}
              <span v-if="row.current" class="current">当前助手</span>
            </div>
            <span class="description">{{ agentDescriptions[row.name] }}</span>
          </div>
          <span class="status" :class="{ issue: row.failed }">{{ row.status }}</span>
          <div class="action">
            <button v-if="row.current && canReturn" class="primary" @click="emit('back')">返回会话</button>
            <button v-else-if="row.canOpen" :disabled="!canOpen" @click="emit('open', row.name)">
              {{ row.failed ? '打开重试' : '打开' }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.agent-management {
  --page: #fff;
  --text: #202020;
  --secondary: #696969;
  --divider: #e9e9e9;
  --border: #dedede;
  --hover: #f4f4f4;
  --issue: #b13c31;
  height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  container-type: inline-size;
  background: var(--page);
  color: var(--text);
  font-size: 14px;
  line-height: 1.5;
}
:root[data-theme="dark"] .agent-management {
  --page: #212121;
  --text: #efefef;
  --secondary: #aeaeae;
  --divider: #353535;
  --border: #454545;
  --hover: #303030;
  --issue: #ffa5a8;
}
.settings {
  max-width: 784px;
  margin: auto;
  padding: clamp(24px, 6vh, 60px) clamp(18px, 5cqw, 40px) 48px;
  overflow-wrap: anywhere;
}
header, .host, button, .name {
  display: flex;
  align-items: center;
  gap: 7px;
}
header { justify-content: space-between; gap: 16px; }
h1, h2 { margin: 0; font-weight: 600; }
h1 { font-size: 26px; letter-spacing: -.025em; }
h2 { font-size: 15px; padding-bottom: 10px; border-bottom: 1px solid var(--divider); }
section { margin-top: 34px; }
.host, .description, .status, p { color: var(--secondary); font-size: 13px; }
.host { margin-top: 6px; }
.host svg { flex: none; }
button {
  flex: none;
  justify-content: center;
  min-height: 32px;
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--page);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
}
button:focus-visible { outline: 2px solid var(--text); outline-offset: 3px; }
button:disabled { opacity: .55; }
button:enabled:hover { background: var(--hover); }
.back { margin: 0 0 24px -8px; padding-inline: 8px; border: 0; color: var(--secondary); }
.primary { background: var(--text); color: var(--page); border-color: transparent; }
.primary:enabled:hover { background: var(--text); opacity: .85; }
.agent-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto 84px;
  align-items: center;
  gap: 14px;
  padding: 16px 0;
  border-bottom: 1px solid var(--divider);
}
.icon { display: grid; place-items: center; }
.icon :deep(.agent-icon) { width: 24px; height: 24px; }
.name { flex-wrap: wrap; font-weight: 500; }
.current { font-size: 11px; padding: 1px 6px; background: var(--hover); border-radius: 5px; }
.description { display: block; margin-top: 2px; }
.action { display: flex; justify-content: flex-end; }
.action:empty { display: none; }
.action button { min-width: 64px; }
.issue { color: var(--issue); }
.missing { color: var(--secondary); }
.missing .icon { opacity: .55; filter: grayscale(1); }
@media (max-width: 767px), (pointer: coarse) {
  .settings {
    padding: calc(env(safe-area-inset-top) + 10px) max(18px, env(safe-area-inset-right))
      calc(env(safe-area-inset-bottom) + 24px) max(18px, env(safe-area-inset-left));
  }
  button { min-height: 44px; font-size: 14px; border-radius: 12px; }
  .back { margin-bottom: 10px; }
  header { gap: 8px; }
  header:first-child { padding-top: 16px; }
  header > div { min-width: 0; }
  h1 { font-size: 24px; }
  h2 { font-size: 14px; color: var(--secondary); }
  section { margin-top: 24px; }
  .action button { min-width: 68px; }
}
@container (max-width: 560px) {
  .agent-row { grid-template-columns: 28px minmax(0, 1fr) auto; gap: 3px 10px; padding: 14px 0; }
  .icon { align-self: start; padding-top: 1px; }
  .name { font-size: 15px; font-weight: 600; gap: 5px; }
  .current { display: none; }
  .description { line-height: 1.4; }
  .status { grid-column: 2; font-size: 12px; }
  .status:empty { display: none; }
  .action { grid-area: 1 / 3 / 3; }
  .action button { padding-inline: 10px; }
  .agent-row:has(.action:empty) .identity { grid-column: 2 / -1; }
}
@container (max-width: 359px) {
  .settings { padding-inline: max(12px, env(safe-area-inset-left)) max(12px, env(safe-area-inset-right)); }
  .agent-row { column-gap: 7px; }
  .name { font-size: 14px; }
  h1 { font-size: 21px; }
  .action button { padding-inline: 8px; }
}
</style>
