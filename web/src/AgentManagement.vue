<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { CollaborationBase } from './collaborationBase'
import { ArrowLeft, Boxes, ChevronRight, Monitor, RefreshCw } from 'lucide-vue-next'
import AgentIcon from './AgentIcon.vue'
import { agentGroups } from './agentCatalog'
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
  hasSettings?: boolean
  collaboration?: CollaborationBase
}>(), { canOpen: true })
const emit = defineEmits<{ back: []; refresh: []; open: [name: Platform]; settings: [] }>()

const defaultBase = computed(() => props.collaboration?.current.value)
const canInspect = computed(() => props.collaboration?.available.value && !props.scanning && !props.opening)
const candidate = shallowRef<Awaited<ReturnType<CollaborationBase['inspect']>>>()
const inspecting = ref(false)
const baseError = ref('')
let revision = 0

function resetInspection() {
  revision++
  inspecting.value = false
  candidate.value = undefined
  baseError.value = ''
}

watch([() => props.collaboration, () => props.current, () => props.host, canInspect, defaultBase],
  resetInspection, { flush: 'sync' })
onBeforeUnmount(resetInspection)

async function inspectBase() {
  if (!canInspect.value || inspecting.value || !props.collaboration) return
  resetInspection()
  const request = revision
  inspecting.value = true
  try {
    const result = await props.collaboration.inspect()
    if (request === revision) candidate.value = result
  } catch (error) {
    if (request === revision) baseError.value = (error as Error).message
  } finally {
    if (request === revision) inspecting.value = false
  }
}

function saveBase(clear: boolean) {
  if (!props.collaboration || (!clear && (!candidate.value || !canInspect.value))) return
  try {
    props.collaboration.save(clear ? undefined : candidate.value)
    resetInspection()
  } catch (error) {
    resetInspection()
    baseError.value = (error as Error).message
  }
}

function agentRow(name: Platform) {
  const current = props.current === name
  const detected = name !== 'codex' && props.detected.includes(name)
  const blocked = detected && props.blocked?.includes(name)
  const connected = detected && !blocked && props.connected.includes(name)
  const failed = detected && !blocked && !connected && props.failed.includes(name)
  const missing = name !== 'codex' && !current && !detected && !props.scanning && !props.error
  let status = ''
  if (current) status = '当前助手'
  else if (blocked) status = '访问受限'
  else if (connected) status = '已连接'
  else if (failed) status = '连接失败'
  else if (detected) status = '已安装'
  else if (missing) status = '未检测到'
  const canOpen = !current && (name === 'codex' || (detected && !blocked && !props.scanning))
  return { name, current, detected, failed, missing, status, canOpen }
}

const catalog = computed(() => agentGroups.map(({ title, agents }) => {
  const rows = agents.filter(name => {
    if (name === 'codex' || props.current === name) return true
    if (name === 'dshphone') return props.supported.includes(name) && props.detected.includes(name)
    return props.supported.includes(name)
  }).map(agentRow)
  return { title, rows }
}))
const groups = computed(() => catalog.value.map(({ title, rows }) => ({
  title, rows: rows.filter(row => row.name === 'codex' || row.current || row.detected)
})).filter(group => group.rows.length))
const missing = computed(() => catalog.value.flatMap(group => group.rows.filter(row => row.missing)))
</script>

<template>
  <div class="agent-management">
    <div class="settings">
      <header>
        <button v-if="canReturn" class="back" :aria-label="backLabel || '返回会话'" @click="resetInspection(); emit('back')">
          <ArrowLeft :size="19" />
        </button>
        <h1>智能体管理</h1>
      </header>
      <div class="device">
        <div class="host"><Monitor :size="15" />{{ host || '本机' }}</div>
        <button :disabled="scanning || opening" @click="resetInspection(); emit('refresh')">
          {{ scanning ? '检测中' : '重新检测' }}<RefreshCw :size="14" />
        </button>
      </div>
      <p v-if="!scanning && (error || openError)" class="issue" role="alert">{{ error || openError }}</p>
      <p v-if="opening" role="status">正在打开助手…</p>
      <p v-else-if="!scanning && !canOpen" role="status">当前无法切换助手</p>
      <section v-for="group in groups" :key="group.title">
        <h2>{{ group.title }}</h2>
        <div v-for="row in group.rows" :key="row.name" class="agent-row" :data-agent="row.name">
          <span class="icon"><AgentIcon :name="row.name" /></span>
          <div class="identity">
            <div class="name">{{ names[row.name] }}</div>
            <span v-if="row.status" class="status" :class="{ issue: row.failed }">{{ row.status }}</span>
          </div>
          <div class="action">
            <button v-if="row.current && canReturn" @click="resetInspection(); emit('back')">返回会话</button>
            <button v-else-if="row.canOpen" :disabled="!canOpen" @click="resetInspection(); emit('open', row.name)">
              {{ row.failed ? '打开重试' : '打开' }}
            </button>
          </div>
        </div>
        <button v-if="hasSettings && group.rows.some(row => row.current)" type="button"
          class="model-settings" :disabled="opening" @click="resetInspection(); emit('settings')">
          <Boxes :size="17" />模型与供应商<ChevronRight :size="16" />
        </button>
      </section>
      <section v-if="collaboration && (collaboration.available.value || defaultBase)" class="base">
        <h2>协作基座</h2>
        <p>仅在此浏览器生效，只影响新交接。每次交接仍需确认。</p>
        <div v-if="defaultBase">
          默认 Hermes · {{ defaultBase.profile }}
        </div>
        <p v-if="!collaboration.available.value">当前无法核对 Hermes 配置</p>
        <div v-if="candidate" role="status">
          已核对 Hermes · {{ candidate.profile }}
        </div>
        <p v-if="candidate && defaultBase && candidate.profile === defaultBase.profile">
          {{ candidate.destination === defaultBase.destination ? '已是默认基座。' : '配置名称相同，但目标已变化。请确认是否替换。' }}
        </p>
        <p v-if="baseError" class="issue" role="alert">{{ baseError }}</p>
        <div class="base-actions">
          <button v-if="candidate" :disabled="candidate.destination === defaultBase?.destination && candidate.profile === defaultBase?.profile" data-testid="base-save" class="primary" @click="saveBase(false)">
            {{ defaultBase ? '替换默认基座' : '设为默认基座' }}
          </button>
          <button v-else-if="collaboration.available.value" data-testid="base-inspect"
            :disabled="!canInspect || inspecting" @click="inspectBase">
            {{ inspecting ? '核对中…' : '核对 Hermes 配置' }}
          </button>
          <button v-if="candidate || inspecting" @click="resetInspection">取消</button>
          <button v-if="defaultBase" data-testid="base-clear" @click="saveBase(true)">清除默认</button>
        </div>
      </section>
      <details v-if="missing.length" class="missing">
        <summary>
          <ChevronRight :size="16" aria-hidden="true" />
          未检测到的助手 <span>{{ missing.length }}</span>
        </summary>
        <div v-for="row in missing" :key="row.name" class="agent-row" :data-agent="row.name">
          <span class="icon"><AgentIcon :name="row.name" /></span>
          <div class="name">{{ names[row.name] }}</div>
          <span class="status">{{ row.status }}</span>
        </div>
      </details>
      <p class="note">切换助手后会进入它自己的会话。不会自动转发当前对话。</p>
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
  --pad: clamp(18px, 5cqw, 40px);
  max-width: 720px;
  margin: auto;
  padding: env(safe-area-inset-top) max(var(--pad), env(safe-area-inset-right))
    max(24px, env(safe-area-inset-bottom)) max(var(--pad), env(safe-area-inset-left));
  overflow-wrap: anywhere;
}
header, .host, button, .device {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  min-height: 60px;
  border-bottom: 1px solid var(--divider);
}
.device { margin-top: 10px; justify-content: space-between; }
h1, h2 { margin: 0; font-weight: 600; }
h1 { font-size: 17px; }
h2 { font-size: 15px; }
section { margin-top: 28px; }
.device, .status, p { color: var(--secondary); font-size: 13px; }
.host { min-width: 0; }
.host svg { flex: none; }
button {
  flex: none;
  justify-content: center;
  min-height: 38px;
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 20px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
}
button:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
button:disabled { opacity: .55; }
button:enabled:hover { background: var(--hover); }
.back, .device button { padding: 0 8px; border: 0; min-height: 44px; margin-inline: -8px; color: inherit; }
.back { min-width: 40px; border-radius: 10px; }
.agent-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto;
  align-items: center;
  gap: 13px;
  min-height: 80px;
  padding: 14px 0;
  border-bottom: 1px solid var(--divider);
}
.icon { display: grid; place-items: center; }
.icon :deep(.agent-icon) { width: 25px; height: 25px; }
.name { font-size: 15px; font-weight: 500; }
.status { display: block; margin-top: 3px; }
.action button { min-width: 54px; }
.issue { color: var(--issue); }
.missing { margin-top: 12px; color: var(--secondary); }
.missing summary {
  display: flex; align-items: center; gap: 8px; min-height: 44px;
  cursor: pointer; list-style: none; font-weight: 500;
}
.missing summary::-webkit-details-marker { display: none; }
.missing summary:hover { color: var(--text); }
.missing summary:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
.missing[open] summary svg { transform: rotate(90deg); }
.missing .agent-row { min-height: 56px; padding-block: 8px; }
.missing .status { margin: 0; }
.missing .icon { opacity: .55; filter: grayscale(1); }
.model-settings {
  width: 100%;
  min-height: 55px;
  border: 0;
  border-radius: 0;
  border-bottom: 1px solid var(--divider);
  justify-content: flex-start;
  padding-inline: 3px;
  gap: 15px;
  font-size: 14px;
  font-weight: 400;
}
.model-settings svg:last-child { margin-inline-start: auto; color: var(--secondary); }
.note { margin: 18px 0 0; line-height: 1.75; }
.base { border-bottom: 1px solid var(--divider); padding-bottom: 16px; }
.base p { margin: 6px 0; }
.base-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.base-actions .primary { background: var(--text); color: var(--page); }
.base-actions .primary:enabled:hover { background: var(--text); opacity: .85; }
@container (max-width: 560px) {
  header { margin-inline: calc(-1 * var(--pad)); padding-inline: var(--pad); }
  .agent-row { gap: 12px; }
  section { margin-top: 18px; }
}
@container (max-width: 359px) {
  .settings { --pad: 14px; }
  .agent-row { gap: 7px; }
  .name { font-size: 14px; }
  .action button { padding-inline: 9px; }
}
</style>
