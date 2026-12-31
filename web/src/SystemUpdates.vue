<script lang="ts">
import { ref } from 'vue'

// The local platform menu can remount when a restarted Relay clears phone ownership.
let reopenOnMount = false
const writing = ref(false)
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted } from 'vue'
import { currentBuild } from './updates'
import { CircleAlert, CircleCheck, Clock3, Download, LoaderCircle, Monitor, PackageCheck, RefreshCw, RotateCcw, X } from 'lucide-vue-next'

const phases = {
  idle: '可用', checking: '正在检查更新', building: '正在构建新版本', waiting: '等待任务结束',
  restarting: 'Relay 正在重启', verifying: '正在验证服务', failed: '维护未完成', 'rolled-back': '已回滚',
}
type Phase = keyof typeof phases
type Action = 'check' | 'update' | 'restart' | 'rollback' | 'cancel'
type Operation = { action: Action; revision?: string }
type Status = {
  deployment?: { base?: string; web?: string; backend: string; expectedBackend?: string; modified?: boolean }
  managed: boolean
  version: string
  latest: string
  previous: string
  phase: Phase
  intent: '' | 'restart' | 'update' | 'rollback'
  message: string
  activeCount: number
  canCancel: boolean
  channel: 'main'
  host: 'Windows' | 'Mac'
}

const actionLabels = {
  check: '检查更新', update: '安装更新', restart: '重启 Relay', rollback: '回滚到上一版本', cancel: '取消等待',
}
const maintenancePath = '/api/owner/maintenance'
const mobileHeaders = { 'X-Mobile-Request': '1' }
const dialog = ref<HTMLDialogElement>()
const backButton = ref<HTMLButtonElement>()
const status = ref<Status>()
const deployment = computed(() => status.value?.deployment)
const backendDiffers = computed(() => deployment.value?.expectedBackend && deployment.value.expectedBackend !== deployment.value.backend)
const confirmation = ref<Operation>()
const unavailable = ref('')
const readFailure = ref('')
const operationError = ref('')
let open = false
let pollTimer = 0
let readController: AbortController | undefined

const phase = computed(() => status.value?.phase ?? 'idle')
const inProgress = computed(() => ['checking', 'building', 'waiting', 'restarting', 'verifying'].includes(phase.value))
const hasUpdate = computed(() => isRevision(status.value?.latest) && status.value?.latest !== status.value?.version)
const phaseTitle = computed(() => {
  if (phase.value !== 'idle') return phases[phase.value]
  if (hasUpdate.value) return '主分支与受管版本不同'
  return status.value?.latest && status.value.latest === status.value.version ? '受管版本与主分支一致' : '等待检查更新'
})
const phaseMessage = computed(() => {
  if (phase.value === 'waiting' && status.value?.activeCount) {
    return `电脑还有 ${status.value.activeCount} 个任务在运行，结束后会自动继续${status.value.intent === 'restart' ? '重启' : '维护'}。`
  }
  return status.value?.message || (phase.value === 'idle' && !status.value?.latest ? '检查主分支是否有可用版本。' : '')
})
const confirmedActionAvailable = computed(() => !!confirmation.value && canSubmit(confirmation.value))

function isRevision(value?: string) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
}

function shortVersion(value: string) {
  return value.slice(0, 12)
}

function canSubmit(operation: Operation) {
  const current = status.value
  if (!current?.managed || writing.value || readFailure.value || unavailable.value) return false
  if (operation.action === 'cancel') return current.canCancel
  if (inProgress.value) return false
  if (operation.action === 'update') return hasUpdate.value && operation.revision === current.latest
  if (operation.action === 'rollback') return isRevision(current.previous) && operation.revision === current.previous
  return true
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function requestJson(path: string, options: RequestInit) {
  const response = await fetch(path, { cache: 'no-store', redirect: 'error', ...options })
  const result = await response.json().catch(() => undefined)
  if (!response.ok) throw new RequestError(response.status, typeof result?.message === 'string' ? result.message : '')
  return result
}

function parseStatus(value: Status | undefined): Status {
  if (!value || typeof value.managed !== 'boolean' || !Object.hasOwn(phases, value.phase) ||
      ![value.version, value.latest, value.previous].every(revision => revision === '' || isRevision(revision))) {
    throw new Error('无法识别系统更新状态。')
  }
  return value
}

function schedulePoll(delay: number) {
  clearTimeout(pollTimer)
  if (open && !unavailable.value) pollTimer = window.setTimeout(() => void refresh(), delay)
}

function stopPolling() {
  clearTimeout(pollTimer)
  const request = readController
  readController = undefined
  request?.abort()
}

async function refresh() {
  if (!open || readController) return
  if (writing.value) { schedulePoll(1200); return }
  const request = new AbortController()
  readController = request
  const timeout = window.setTimeout(() => request.abort(), 10_000)
  try {
    const value = parseStatus(await requestJson(maintenancePath, { headers: mobileHeaders, signal: request.signal }))
    if (readController !== request) return
    status.value = value
    readFailure.value = ''
    unavailable.value = ''
  } catch (error) {
    if (readController !== request) return
    if (error instanceof RequestError && (error.status === 403 || error.status === 404)) {
      status.value = undefined
      readFailure.value = ''
      unavailable.value = error.status === 403
        ? '当前连接没有维护权限。请从本机或已授权的主控设备打开系统更新。'
        : '当前 Relay 版本未提供系统更新接口。请到本机检查 Relay 安装。'
    } else {
      readFailure.value = phase.value === 'restarting' || phase.value === 'verifying'
        ? 'Relay 连接暂时中断。正在等待重新连接。'
        : '暂时无法读取本机维护状态。正在尝试重新连接。'
    }
  } finally {
    clearTimeout(timeout)
    if (readController === request) {
      readController = undefined
      schedulePoll(inProgress.value || readFailure.value ? 2000 : 5000)
    }
  }
}

function retryRead() {
  unavailable.value = ''
  readFailure.value = ''
  void refresh()
}

function show() {
  if (!dialog.value || open) return
  status.value = undefined
  confirmation.value = undefined
  unavailable.value = ''
  readFailure.value = ''
  operationError.value = ''
  dialog.value.showModal()
  open = reopenOnMount = true
  void refresh()
}

function close() {
  if (writing.value) return
  open = reopenOnMount = false
  stopPolling()
  dialog.value?.close()
  emit('closed')
}

function choose(action: Action, revision?: string) {
  const operation = revision ? { action, revision } : { action }
  if (!canSubmit(operation)) return
  operationError.value = ''
  if (action === 'check') { void submit(operation); return }
  confirmation.value = operation
  void nextTick(() => backButton.value?.focus())
}

async function submit(operation: Operation) {
  if (!canSubmit(operation)) return
  confirmation.value = undefined
  writing.value = true
  operationError.value = ''
  stopPolling()
  let sent = false
  try {
    const owner = await requestJson('/api/owner/status', { headers: mobileHeaders, signal: AbortSignal.timeout(12_000) })
    if (typeof owner?.generation !== 'string' || !owner.generation) throw new Error('无法核对主控状态。')
    sent = true
    const value = parseStatus(await requestJson(maintenancePath, {
      method: 'POST',
      headers: { ...mobileHeaders, 'Content-Type': 'application/json', 'X-Owner-Generation': owner.generation },
      body: JSON.stringify(operation),
      signal: AbortSignal.timeout(12_000),
    }))
    if (open) status.value = value
  } catch (error) {
    if (!open) return
    operationError.value = error instanceof RequestError && error.status < 500 && error.message
      ? error.message
      : sent ? '未能确认操作结果。请先核对维护状态，再决定下一步。' : '无法核对主控状态。请重新连接后再试。'
  } finally {
    writing.value = false
    if (open) void refresh()
  }
}

const emit = defineEmits<{ closed: [] }>()
defineExpose({ show })
onMounted(() => { if (reopenOnMount) show() })
onBeforeUnmount(() => { open = false; stopPolling() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="system-updates" aria-label="系统更新" @cancel.prevent="close" @click.self="close">
      <div class="update-panel">
        <header class="update-header">
          <span class="update-icon"><PackageCheck :size="23" aria-hidden="true" /></span>
          <div>
            <h2>系统更新</h2>
            <p><Monitor :size="13" aria-hidden="true" />{{ status ? `${status.host} 本机 Relay` : '本机 Relay' }}</p>
          </div>
          <button type="button" class="update-close" aria-label="关闭系统更新" :disabled="writing" autofocus @click="close">
            <X :size="20" aria-hidden="true" />
          </button>
        </header>

        <div v-if="unavailable || status?.managed === false" class="update-status" role="status">
          <CircleAlert :size="19" aria-hidden="true" />
          <div>
            <strong>{{ unavailable ? '暂不可用' : '本机未启用受管维护' }}</strong>
            <p>{{ unavailable || status?.message || '请在这台电脑上检查受管启动配置。' }}</p>
          </div>
          <button v-if="unavailable" type="button" class="update-retry" @click="retryRead">重新读取</button>
        </div>

        <template v-else-if="status">
          <dl class="update-versions">
            <div><dt>受管版本</dt><dd><code v-if="status.version" :title="status.version">{{ shortVersion(status.version) }}</code><span v-else>未记录</span></dd></div>
            <div><dt>主分支最新</dt><dd><code v-if="status.latest" :title="status.latest">{{ shortVersion(status.latest) }}</code><span v-else>待检查</span></dd></div>
            <div><dt>可回滚版本</dt><dd><code v-if="status.previous" :title="status.previous">{{ shortVersion(status.previous) }}</code><span v-else>暂无</span></dd></div>
          </dl>
          <div v-if="deployment" class="deployment-info">
            <div>网页基于 <code :title="deployment.base">{{ deployment.base?.slice(0, 12) || '未知提交' }}</code>{{ deployment.modified ? '（含本地修改）' : '' }}</div>
            <div>界面版本 <code>{{ deployment.web || '未识别' }}</code></div>
            <div>服务端代码 <code>{{ deployment.backend }}</code></div>
            <div v-if="backendDiffers">服务端代码与网页构建时不同。</div>
            <div v-if="currentBuild && deployment.web && currentBuild !== deployment.web">当前页面仍在使用其他版本，请刷新。</div>
          </div>

          <div class="update-status" :class="{ 'update-status-active': hasUpdate || inProgress }" role="status">
            <Clock3 v-if="phase === 'waiting'" :size="19" aria-hidden="true" />
            <LoaderCircle v-else-if="inProgress || writing" class="update-spin" :size="19" aria-hidden="true" />
            <CircleAlert v-else-if="phase === 'failed'" :size="19" aria-hidden="true" />
            <Download v-else-if="hasUpdate" :size="19" aria-hidden="true" />
            <CircleCheck v-else :size="19" aria-hidden="true" />
            <div>
              <strong>{{ writing ? '正在提交操作' : phaseTitle }}</strong>
              <p v-if="phaseMessage">{{ phaseMessage }}</p>
            </div>
          </div>
        </template>

        <div v-else-if="!readFailure" class="update-status" role="status">
          <LoaderCircle :size="19" class="update-spin" aria-hidden="true" />
          <strong>正在读取维护状态</strong>
        </div>

        <p v-if="readFailure" class="update-note" role="status">{{ readFailure }}</p>
        <p v-if="operationError" class="update-note" role="alert">{{ operationError }}</p>

        <section v-if="confirmation" class="update-confirm" aria-label="确认维护操作">
          <h3>{{ actionLabels[confirmation.action] }}</h3>
          <p v-if="confirmation.revision">目标版本 <code>{{ shortVersion(confirmation.revision) }}</code></p>
          <p v-if="confirmation.action === 'cancel'">当前任务继续运行，本次维护会停止等待。</p>
          <p v-else><template v-if="confirmation.action !== 'restart'">支持热切换的接口和网页可在任务运行时更新。需要重启时，</template><template v-else>重启前，</template>Relay 会等待任务结束。重启会重置主控状态和设备授权。已保存的文字草稿会保留，不会自动重发。待发附件可能需要重新添加。</p>
          <p v-if="!confirmedActionAvailable">状态已变化，请返回后重新选择操作。</p>
          <div class="update-actions">
            <button ref="backButton" type="button" @click="confirmation = undefined">返回</button>
            <button type="button" class="update-primary" :disabled="!confirmedActionAvailable" @click="submit(confirmation)">
              确认{{ confirmation.action === 'cancel' ? '取消等待' : confirmation.action === 'restart' ? '重启' : confirmation.action === 'rollback' ? '回滚' : '更新' }}
            </button>
          </div>
        </section>

        <div v-else-if="status?.managed" class="update-actions">
          <button v-if="status.canCancel" type="button" class="update-cancel" :disabled="!canSubmit({ action: 'cancel' })" @click="choose('cancel')">取消等待</button>
          <template v-else-if="!inProgress">
            <button type="button" :disabled="!canSubmit({ action: 'check' })" @click="choose('check')">
              <RefreshCw :size="16" aria-hidden="true" />检查更新
            </button>
            <button type="button" class="update-primary" :disabled="!canSubmit({ action: 'update', revision: status.latest })" @click="choose('update', status.latest)">
              <Download :size="16" aria-hidden="true" />安装更新
            </button>
            <button type="button" :disabled="!canSubmit({ action: 'restart' })" @click="choose('restart')">
              <RotateCcw :size="16" aria-hidden="true" />重启 Relay
            </button>
            <button type="button" :disabled="!canSubmit({ action: 'rollback', revision: status.previous })" @click="choose('rollback', status.previous)">
              回滚到上一版本
            </button>
          </template>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.system-updates {
  box-sizing: border-box;
  width: min(480px, calc(100vw - 32px));
  max-width: none;
  max-height: min(86dvh, 680px);
  margin: auto;
  padding: 0;
  overscroll-behavior: contain;
  border: 1px solid var(--edge);
  border-radius: 23px;
  background: var(--base);
  color: var(--ink);
  box-shadow: 0 22px 70px #080e1160;
}
.system-updates::backdrop { background: #081a2170; }
.update-panel { display: grid; gap: 14px; padding: 19px; }
.update-header { display: flex; align-items: center; gap: 12px; }
.update-header h2 { margin: 0; font-size: 20px; line-height: 1.25; }
.update-header p { display: flex; align-items: center; gap: 5px; margin: 4px 0 0; color: var(--muted); font-size: 12px; }
.update-icon { display: grid; place-items: center; flex: 0 0 46px; height: 46px; border-radius: 14px; background: var(--control-active); color: var(--green); }
.system-updates button { font: inherit; cursor: pointer; }
.system-updates button:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
.system-updates button:disabled { cursor: default; opacity: .6; }
.update-close { display: grid; place-items: center; flex: 0 0 44px; height: 44px; margin-left: auto; padding: 0; border: 0; border-radius: 12px; background: transparent; color: var(--muted); }
.update-close:hover:not(:disabled) { background: var(--control-hover); }
.update-versions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 0; padding: 11px 0; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); }
.update-versions > div { min-width: 0; padding: 0 10px; }
.update-versions > div + div { border-left: 1px solid var(--line); }
.update-versions dt { color: var(--muted); font-size: 12px; }
.update-versions dd { margin: 5px 0 0; font-size: 12px; }
.update-versions code { overflow-wrap: anywhere; }
.deployment-info { font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.update-status { display: flex; align-items: flex-start; gap: 9px; padding: 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); }
.update-status-active { background: var(--control-active); }
.update-status svg { flex: none; color: var(--green); }
.update-status strong { font-size: 14px; }
.update-status p, .update-confirm p, .update-note { margin: 4px 0 0; color: var(--muted); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.update-status .update-retry { flex: none; min-height: 44px; margin: -4px 0 -4px auto; padding: 0 4px; border: 0; background: transparent; color: var(--green); font-size: 13px; }
.update-note { margin: 0; padding: 0 3px; }
.update-note[role="alert"] { color: var(--ink); }
.update-confirm { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--edge); border-radius: 14px; }
.update-confirm h3 { margin: 0; font-size: 15px; }
.update-confirm p { margin: 0; }
.update-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.update-actions:empty { display: none; }
.update-actions button { display: flex; justify-content: center; align-items: center; gap: 7px; min-height: 44px; padding: 6px; border: 1px solid var(--edge); border-radius: 12px; background: var(--raised); color: var(--ink); font-size: 13px; font-weight: 600; }
.update-actions button:hover:not(:disabled) { background: var(--control-hover); }
.update-actions button.update-primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.update-actions button.update-primary:hover:not(:disabled) { filter: brightness(.92); }
.update-actions button.update-cancel { grid-column: 1 / -1; }
.update-spin { animation: updates-spin 900ms linear infinite; }
@keyframes updates-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .update-spin { animation: none; } }
@media (max-width: 520px) {
  .system-updates { width: calc(100vw - 16px); max-height: 87dvh; margin: auto auto max(8px, env(safe-area-inset-bottom)); }
  .update-panel { padding: 15px; }
  .update-versions > div { padding-inline: 8px; }
}
</style>
