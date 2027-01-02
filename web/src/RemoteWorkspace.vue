<script setup lang="ts">
import { inject, onUnmounted, ref, watch } from 'vue'
import { ArrowUpRight, Monitor, RefreshCw, X } from 'lucide-vue-next'

type RemoteDevice = { id: string; label: string; disabled?: boolean; self?: boolean }
type Status = {
  platform?: 'windows'
  match?: boolean
  canRestore?: boolean
  local: boolean
  device?: RemoteDevice
  devices?: RemoteDevice[]
  installed: boolean
  code?: string
  browserId?: string
  running?: boolean
  url?: string
  desktop?: {
    url: string
    width: number
    height: number
    adaptive?: boolean
    landscape?: { width: number; height: number }
    reason?: string
  }
  display?: { width: number; height: number }
  takeover?: { available: boolean; active: boolean; canStop: boolean; reason?: string; needsPermission?: boolean }
  message?: string
}
const apps = { chrome: 'Chrome', finder: '访达', terminal: '终端' }
type AppWindow = { app: keyof typeof apps; id: string; title: string; onDisplay: boolean }
type HermesTask = { id: string; epoch: string; ticket?: string; target?: 'session' | 'app' }
const props = defineProps<{ hermesTask?: HermesTask }>()
const emit = defineEmits<{ 'return-from-hermes': []; 'before-desktop': [] }>()

const panel = ref<HTMLDialogElement>()
const enabled = inject('remoteWorkspaceAvailable', ref(false))
const status = ref<Status>()
const windows = ref<AppWindow[]>()
const busy = ref(false)
const error = ref('')
const notice = ref('')
const controller = new AbortController()

async function request(body?: Record<string, unknown>) {
  const response = await fetch('/api/remote-workspace', {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Mobile-Request': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
    signal: controller.signal,
  })
  const data = await response.json()
  if (!response.ok) throw new WorkspaceError(data.message || '操作失败，请刷新后重试。')
  return data
}

class WorkspaceError extends Error {}

async function send(body?: Record<string, unknown>, task?: HermesTask) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  windows.value = undefined
  try {
    const data = await request(body)
    if (task) {
      status.value = data
      if (!isCurrent(task)) return
      if (!data.display || !data.running || !data.url) {
        notice.value = data.message || '请先准备竖屏，再手动打开 Hermes。'
        return
      }
      const result = await request({ action: 'hermes', id: task.id, epoch: task.epoch, ticket: task.ticket })
      if (!isCurrent(task)) return
      status.value = result
      if (result.url) openDesktop(result.url, task)
      else notice.value = result.message || '暂无 TailRemote 地址，请刷新工作区。'
      return
    }
    if (body?.action === 'windows') {
      if (panel.value?.open) windows.value = data.windows
    } else {
      status.value = data
      if ((body?.action === 'takeover' || body?.action === 'landscape') && panel.value?.open) {
        if (data.url) {
          const destination = new URL(data.url)
          if (body.action === 'landscape') destination.searchParams.set('orientation', 'landscape')
          openDesktop(destination.href)
        } else {
          notice.value = '没有可用的 TailRemote 地址，请刷新状态或恢复桌面。'
        }
        return
      }
    }
    notice.value = data.message || ''
  } catch (e) {
    const message = e instanceof WorkspaceError ? e.message : '无法确认工作区状态，请刷新后再试。'
    if (task && status.value) notice.value = message
    else error.value = message
  } finally {
    busy.value = false
  }
}

function isCurrent(task: HermesTask) {
  const current = props.hermesTask
  return enabled.value && panel.value?.open && current?.id === task.id && current.epoch === task.epoch && current.target === task.target && current.ticket === task.ticket
}

function openDesktop(url: string, task?: HermesTask) {
  emit('before-desktop')
  history.replaceState({ ...history.state, returnToWorkspace: true, returnFromHermes: !!task }, '')
  location.assign(url)
}

function prepare(action: 'prepare' | 'takeover', task?: HermesTask) {
  const { innerWidth, innerHeight } = window
  const fit = (size: number) => Math.max(320, Math.min(2048, size))
  void send({ action, width: fit(Math.min(innerWidth, innerHeight)), height: fit(Math.max(innerWidth, innerHeight)) }, task)
}

function startLandscape() {
  if (status.value?.desktop?.adaptive !== true) return void send({ action: 'landscape' })
  // Undo pinch zoom while keeping the visible area in CSS pixels.
  const view = window.visualViewport
  const w = Math.round(view && view.width > 0 ? view.width * view.scale : window.innerWidth)
  const h = Math.round(view && view.height > 0 ? view.height * view.scale : window.innerHeight)
  void send({ action: 'landscape', width: Math.max(w, h), height: Math.min(w, h) })
}

function openHermes() {
  const task = props.hermesTask
  if (!task || !enabled.value || !panel.value || busy.value) return
  panel.value.showModal()
  if (task.target === 'session' || task.target === 'app') prepare('prepare', task)
  else void send()
}
defineExpose({ openHermes })

// Back navigation can restore the existing document or mount a new one.
function resumeWorkspace() {
  if (!panel.value || !history.state?.returnToWorkspace) return
  const { returnToWorkspace, returnFromHermes, ...state } = history.state
  history.replaceState(state, '')
  if (returnFromHermes) {
    panel.value.close()
    emit('return-from-hermes')
    return
  }
  if (!panel.value.open) panel.value.showModal()
  void send()
}
watch(panel, resumeWorkspace, { flush: 'post' })
window.addEventListener('pageshow', resumeWorkspace)

function close() {
  windows.value = undefined
}

onUnmounted(() => {
  window.removeEventListener('pageshow', resumeWorkspace)
  close()
  controller.abort()
})
</script>

<template>
  <button v-if="enabled" type="button" class="workspace-trigger" title="远程工作区" aria-label="远程工作区"
    aria-haspopup="dialog" @click="panel?.showModal(); send()">
    <Monitor :size="17" aria-hidden="true" />
  </button>
  <Teleport v-if="enabled" to="body">
    <dialog ref="panel" class="remote-workspace" aria-label="远程工作区" @close="close">
      <header>
        <h2>远程工作区</h2>
        <button type="button" aria-label="刷新工作区" :disabled="busy" @click="send()"><RefreshCw :size="16" /></button>
        <button type="button" aria-label="关闭工作区" @click="panel?.close()"><X :size="19" /></button>
      </header>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="busy || notice" role="status">{{ busy ? '正在处理…' : notice }}</p>
      <template v-if="status && !error">
        <p v-if="status.device">当前设备 · {{ status.device.label }}</p>
        <section v-if="status.platform === 'windows'">
          <h3>Windows 桌面</h3>
          <template v-if="status.running && status.url">
            <p v-if="status.local || status.device?.self">TailRemote 已就绪。请从另一台设备打开桌面。</p>
            <template v-else>
              <p>横屏版 TailRemote 会自动旋转画面。使用官方版时，请开启自动旋转并横放手机。</p>
              <p v-if="status.match && !status.canRestore">自适应会临时切换主屏到最接近手机比例的分辨率，可能留有少量黑边。最后一个连接结束后，TailRemote 会尝试恢复。</p>
              <p v-if="status.canRestore">当前主屏已有可恢复的显示设置。</p>
              <button v-if="status.match && !status.canRestore" type="button" class="primary" :disabled="busy"
                @click="openDesktop(status.url + '?orientation=landscape&fit=temporary')">
                自适应横屏 <ArrowUpRight :size="16" />
              </button>
              <button type="button" :disabled="busy" @click="openDesktop(status.url + '?orientation=landscape')">
                横屏打开桌面 <ArrowUpRight :size="16" />
              </button>
              <button type="button" :disabled="busy" @click="openDesktop(status.url)">原始桌面 <ArrowUpRight :size="16" /></button>
            </template>
          </template>
        </section>
        <section v-else-if="status.takeover?.active">
          <h3>电脑接管中</h3>
          <p>断开后自动恢复桌面，单次最长 2 小时。</p>
          <p v-if="status.takeover.reason">{{ status.takeover.reason }}</p>
          <p v-else-if="!status.takeover.canStop">请从接管设备或 Mac 本机恢复桌面。</p>
          <button type="button" class="primary" :disabled="busy || !status.takeover.canStop"
            @click="send({ action: 'release' })">恢复桌面</button>
        </section>
        <template v-else>
          <section v-if="status.desktop">
            <h3>横屏使用电脑</h3>
            <p v-if="status.desktop.adaptive === true">按手机可用区域的横屏比例镜像 Mac 桌面，并调整窗口以适配屏幕。接管会影响本机显示，断开后自动恢复，单次最长 2 小时。</p>
            <template v-else>
              <p>支持横屏的远程端会请求系统横屏。使用官方版时，请开启自动旋转并横放手机。</p>
              <p v-if="status.desktop.landscape">主屏将临时切换到 {{ status.desktop.landscape.width }} × {{ status.desktop.landscape.height }}，不强制调整窗口。断开后自动恢复，单次最长 2 小时。</p>
              <p v-if="status.desktop.reason">{{ status.desktop.reason }}</p>
            </template>
            <button v-if="(status.desktop.adaptive === true || status.desktop.landscape) && status.installed && !status.local" type="button" class="primary"
              :disabled="busy" @click="startLandscape">横屏接管电脑 <ArrowUpRight :size="16" /></button>
            <button type="button" :disabled="busy || !status.desktop.url" @click="openDesktop(status.desktop.url)">
              原始桌面 · {{ status.desktop.width }} × {{ status.desktop.height }} <ArrowUpRight :size="16" />
            </button>
          </section>
          <component :is="status.desktop ? 'details' : 'div'" v-if="status.takeover || status.installed" :open="!!notice && !!status.url">
            <summary v-if="status.desktop">竖屏选项</summary>
            <section v-if="status.takeover">
              <h3>{{ status.desktop ? '竖屏接管电脑' : '接管电脑' }}</h3>
              <p v-if="status.installed">接管会镜像 Mac 桌面并调整窗口，影响本机显示。过宽的窗口可能需要在 TailRemote 中缩放。断开后自动恢复，单次最长 2 小时。</p>
              <p v-if="status.takeover.reason">{{ status.takeover.reason }}</p>
              <p v-else-if="!status.installed">请先在 Mac 上安装 TailRemote。</p>
              <p v-else-if="status.takeover.needsPermission">请在这台 Mac 上完成授权，然后刷新工作区。</p>
              <button v-if="status.installed && status.local && status.takeover.needsPermission" type="button"
                :disabled="busy" @click="send({ action: 'authorizeTakeover' })">在本机授权</button>
              <p v-else-if="status.local">请从手机或其他设备发起接管。</p>
              <button v-else type="button" class="primary"
                :disabled="busy || !status.installed || !status.takeover.available || status.takeover.needsPermission"
                @click="prepare('takeover')">接管电脑 <ArrowUpRight :size="16" /></button>
            </section>
            <section v-if="status.installed">
              <h3>Mac 虚拟屏幕</h3>
              <p v-if="status.display">{{ status.display.width }} × {{ status.display.height }}</p>
              <p v-else>{{ status.running ? '尚未准备虚拟屏幕' : '准备竖屏时将启动 TailRemote。' }}</p>
              <button v-if="!status.display" type="button" class="primary" :disabled="busy" @click="prepare('prepare')">
                准备竖屏
              </button>
              <template v-if="status.display && status.running">
                <a v-if="status.url && !busy" class="primary" :href="status.url" target="_blank" rel="noopener noreferrer">
                  打开 TailRemote <ArrowUpRight :size="16" />
                </a>
                <p v-else-if="!busy">暂无可用的 TailRemote 连接地址。</p>
                <h3>在虚拟屏幕新建窗口</h3>
                <div class="apps">
                  <button v-for="(name, app) in apps" :key="app" type="button" :disabled="busy"
                    @click="send({ action: 'open', app })">{{ name }}</button>
                </div>
                <button type="button" :disabled="busy" @click="send({ action: 'windows' })">查看可移动窗口</button>
                <p v-if="windows?.length === 0">没有可移动的窗口。</p>
                <div v-for="item in windows" :key="item.app + item.id" class="row">
                  <span>{{ apps[item.app] }} · {{ item.title || '未命名窗口' }}</span>
                  <button type="button" :disabled="busy" @click="send({
                    action: 'move', app: item.app, id: item.id, target: item.onDisplay ? 'main' : 'virtual',
                  })">{{ item.onDisplay ? '移回主屏' : '移到竖屏' }}</button>
                </div>
              </template>
            </section>
          </component>
        </template>
        <section v-if="status.local">
          <h3>同账号设备</h3>
          <p>同一 Tailscale 账号的设备默认可用。停用会阻止该设备通过 TailAgent 使用远程工作区，TailRemote 直连权限需单独管理。</p>
          <div v-for="device in status.devices" :key="device.id" class="row">
            <span>{{ device.label }} · {{ device.id.slice(0, 8) }}{{ device.disabled ? ' · 已停用' : '' }}</span>
            <button type="button" :disabled="busy" @click="send({ action: device.disabled ? 'enable' : 'revoke', id: device.id })">{{ device.disabled ? '重新启用' : '停用' }}</button>
          </div>
        </section>
      </template>
    </dialog>
  </Teleport>
</template>

<style scoped>
.workspace-trigger, .remote-workspace button, .remote-workspace a {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border: 0; border-radius: 99px; color: var(--ink); background: var(--control);
  font: inherit; cursor: pointer; text-decoration: none; padding: 0 14px; min-height: 40px;
}
.workspace-trigger, .remote-workspace header button {
  flex: none; width: 32px; min-height: 34px; padding: 0; color: var(--muted); background: transparent;
}
.workspace-trigger:hover, .remote-workspace button:hover, .remote-workspace a:hover { background: var(--control-hover); }
.remote-workspace .primary, .remote-workspace .primary:hover { background: var(--accent); color: var(--on-accent); }
.remote-workspace button:disabled { opacity: .55; cursor: default; }
.remote-workspace {
  box-sizing: border-box; margin: auto; width: min(420px, 94vw); max-height: 90dvh;
  padding: 20px; border-radius: 22px; border: 1px solid var(--line); overflow-wrap: anywhere;
  color: var(--ink); background: var(--raised); font-size: 14px; line-height: 1.5; overscroll-behavior: contain;
}
.remote-workspace::backdrop { background: #0005; }
header, .row, .apps { display: flex; align-items: center; gap: 8px; }
.row { justify-content: space-between; }
.row button { flex: none; }
.apps { flex-wrap: wrap; }
.apps button { flex: auto; }
h2 { margin: 0 auto 0 0; font-size: 17px; }
h3 { margin: 0; font-size: 15px; }
h3:not(:first-child) { margin-top: 10px; }
p { margin: 8px 0 0; color: var(--muted); }
section { display: grid; gap: 10px; margin-top: 16px; border-top: 1px solid var(--line); padding-top: 16px; }
section p { margin: 0; }
summary { margin-top: 16px; padding: 12px 0; border-top: 1px solid var(--line); font-weight: 600; cursor: pointer; }
summary + section { margin-top: 0; border-top: 0; padding-top: 0; }
@media (max-width: 640px) {
  .remote-workspace { width: 100%; max-width: 100%; margin: auto 0 0; border-radius: 22px 22px 0 0; padding-bottom: calc(20px + env(safe-area-inset-bottom)); }
}
</style>
