<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, CircleAlert, CircleCheck, Copy, Minus, RefreshCw, Smartphone, X } from 'lucide-vue-next'
import { connectQr } from './connectQr'

type Result = { runtime:string; assistant:string; network:string; https:string; url?:string }
const windows = document.documentElement.hasAttribute('data-windows')
const dialog = ref<HTMLDialogElement>()
const result = ref<Result>()
const busy = ref(false)
const message = ref('')
const copyText = ref('复制地址')
const address = ref<HTMLInputElement>()
let expiry = 0
let controller:AbortController | undefined
const assistantTips:Record<string,string> = {
  'read-only':'桌面处于共享模式，可以查看会话。请保留现有写锁。',
  offline:'请确认桌面应用已打开并登录。如果正在使用 Web 主控，请先检查主控状态。',
  handoff:'正在交接控制权，完成后请重新检查。',
  'sign-in':'请先在电脑上登录 Codex。',
  unavailable:'请在同一桌面运行 npm run doctor，核对应用版本与登录状态。',
}
const networkTips:Record<string,string> = {
  missing:'未找到 Tailscale 命令行工具。请在电脑上安装 Tailscale 并登录。',
  unavailable:'无法读取 Tailscale 状态。请核对客户端权限，运行 tailscale status 和 tailscale serve status。',
  offline:'电脑未连接私网。请登录 Tailscale 并开启连接。',
  dns:'请启用 MagicDNS，检查本机的 .ts.net 名称能否解析。',
  identity:'请使用本人账号登录 Tailscale，并确认电脑使用用户身份，没有设备标签。',
  local:windows ? '当前仅本机可用。确认 10443 空闲并限制访问后，停止本机服务，用 npm.cmd start -- --tailscale 重新启动。'
    : '当前仅本机可用。请按 README 的 Mac 远程访问步骤设置 MOBILE_TAILNET_HOST 后重启。',
  mismatch:'主机名与当前设备不符。请重新核对 Tailscale 账号和本机 DNS 名称，再按 README 启动私网入口。',
  'serve-missing':windows ? '未发现 HTTPS 路由。请检查启动终端是否需要启用 Serve，确认 10443 空闲后用 --tailscale 启动。'
    : '请用 tailscale serve status 确认 10443 空闲。限制访问后，按 README 配置 HTTPS 路由到 http://127.0.0.1:' + location.port + '。',
  conflict:'10443 的路由不匹配。用 tailscale serve status 核对根路径是否独占并指向 http://127.0.0.1:' + location.port + '。请保留其他服务的路由。',
  occupied:'无法确认 10443 和本机 ' + location.port + ' 可用。请用 tailscale serve status 核对已有路由，避免重复启动或覆盖其他服务。',
  funnel:'检测到 10443 已启用 Funnel。请立即检查公网暴露范围，关闭该端口的公网访问后再试。',
  tls:'HTTPS 证书未通过验证。请检查 Tailscale 的 HTTPS 设置和系统时间，确认证书签发后重试。',
  unreachable:'电脑无法访问自己的 HTTPS 入口。请核对 Serve 状态和 10443 访问权限，等待首次签发证书后重试。',
  'wrong-service':'HTTPS 未返回当前 TailAgent 首页。请核对 Serve 转发目标并检查网页服务是否已启动。',
}
const checks = computed(() => {
  const r = result.value
  if (!r) return []
  const route = ['ready','local','serve-missing','conflict','occupied','funnel','mismatch'].includes(r.network)
  return [
    { label:'Node.js', code:r.runtime, tip:r.runtime==='unsupported'?'目前支持 Windows 和 macOS。':
      windows?'请使用带 SQLite 和 Zstandard 的 Node.js 22.22.0。':'请安装 Node.js 20.19 或更高版本。' },
    { label:'Codex', code:r.assistant, tip:assistantTips[r.assistant] },
    { label:'Tailscale', code:route?'ready':r.network, tip:networkTips[r.network] },
    { label:'Serve · 10443', code:route?r.network:'unchecked', tip:networkTips[r.network] },
    { label:'HTTPS 首页', code:r.https, tip:networkTips[r.https] },
  ]
})
const qr = computed(() => {
  const r = result.value
  if (r?.network!=='ready' || r.https!=='ready' || !r.url) return
  try {
    const cells = connectQr(r.url)
    const path = cells.map((row,y) => row.map((dark,x) => dark?'M'+x+' '+y+'h1v1h-1z':'').join('')).join('')
    return { path, url:r.url, size:cells.length+8 }
  } catch { return }
})
function reset() {
  clearTimeout(expiry)
  controller?.abort()
  controller = undefined
  busy.value = false
  result.value = undefined
  copyText.value = '复制地址'
}
async function check() {
  reset()
  message.value = ''
  busy.value = true
  const active = controller = new AbortController()
  const timeout = window.setTimeout(() => active.abort(), 18000)
  try {
    const response = await fetch('/api/first-connection', { headers:{'X-Mobile-Request':'1'}, cache:'no-store',
      redirect:'error', signal:active.signal })
    if (!response.ok) throw Error()
    const state = await response.json()
    if (controller!==active) return
    result.value = state
    if (state.https==='ready' && !qr.value) throw Error()
    if (qr.value) expiry = window.setTimeout(() => {
      reset()
      message.value = '检查结果已过期，请重新检查后扫码。'
    }, 60000)
  } catch {
    if (controller!==active) return
    result.value = undefined
    message.value = '未能完成检查。请在运行 TailAgent 的电脑上打开本机入口，确认服务已更新并启动。'
  } finally {
    clearTimeout(timeout)
    if (controller===active) busy.value = false
  }
}
async function copy() {
  const current = qr.value
  if (!current) return
  try {
    await navigator.clipboard.writeText(current.url)
    if (current===qr.value) copyText.value = '已复制'
  } catch {
    if (current!==qr.value) return
    address.value?.select()
    copyText.value = '请手动复制'
  }
}
function openLink() {
  if (location.hash!=='#connect') return
  history.replaceState(history.state,'',location.pathname+location.search)
  dialog.value?.showModal()
  void check()
}
onMounted(() => {
  window.addEventListener('hashchange',openLink)
  openLink()
})
onBeforeUnmount(() => {
  window.removeEventListener('hashchange',openLink)
  reset()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="connect-title" class="first-connection" @close="reset">
    <header>
      <Smartphone :size="21" />
      <h2 id="connect-title">连接手机</h2>
      <button type="button" class="icon-button" aria-label="关闭连接手机" @click="dialog?.close()"><X :size="19" /></button>
    </header>
    <div class="steps" :class="{ verified:qr }">
      <section>
        <h3>{{ windows?'Windows':'Mac' }} · 本机检查</h3>
        <div aria-live="polite">
          <p v-if="busy">正在检查运行环境与私网入口…</p>
          <p v-else-if="message">{{ message }}</p>
          <div v-for="row in checks" :key="row.label" class="check-row">
            <span>{{ row.label }}</span>
            <span v-if="row.code==='ready'" class="ok"><CircleCheck :size="15" />通过</span>
            <span v-else-if="row.code==='unchecked'"><Minus :size="15" />待检查</span>
            <template v-else>
              <span class="issue"><CircleAlert :size="15" />{{ row.code==='read-only'?'只读':'需处理' }}</span>
              <p>{{ row.tip || '请核对本机状态后重试。' }}</p>
            </template>
          </div>
        </div>
        <button type="button" class="refresh" :disabled="busy" @click="check"><RefreshCw :size="15" />重新检查</button>
      </section>
      <section v-if="qr" class="scan">
        <h3>手机连接同一私网后扫码</h3>
        <svg :viewBox="'-4 -4 '+qr.size+' '+qr.size" role="img" aria-label="手机私网入口二维码" shape-rendering="crispEdges">
          <rect x="-4" y="-4" :width="qr.size" :height="qr.size" fill="white" />
          <path :d="qr.path" fill="black" />
        </svg>
        <div class="address">
          <input ref="address" aria-label="私网地址" readonly :value="qr.url" @focus="address?.select()" />
          <button type="button" @click="copy"><Check v-if="copyText==='已复制'" :size="14" /><Copy v-else :size="14" />{{ copyText }}</button>
        </div>
        <p>用本人账号登录 Tailscale，在浏览器打开后选择会话。列表为空时，先在桌面创建一条会话。</p>
      </section>
    </div>
    <footer>应用没有登录保护。仅允许自己的设备访问 10443。手机权限需另行核对。{{ qr?'二维码一分钟后隐藏。':'' }}</footer>
  </dialog>
</template>

<style scoped>
.first-connection { width: min(440px, 94vw); max-width: none; max-height: 90dvh; border: 1px solid var(--edge); color: var(--ink);
  border-radius: 20px; background: var(--raised); padding: 0; box-shadow: 0 18px 70px #001b2438; }
.first-connection:has(.verified) { width: min(690px, 94vw); }
.first-connection::backdrop { background: #071e2466; }
header, button, .check-row span, .address { display: flex; align-items: center; gap: 7px; }
header { padding: 14px 16px 14px 24px; border-bottom: 1px solid var(--line); color: var(--green); }
h2, h3 { margin: 0; color: var(--ink); }
h2 { font-size: 18px; flex: 1; }
h3 { font-size: 15px; margin-bottom: 12px; }
.steps { display: grid; gap: 26px; padding: 22px 24px; }
.verified { grid-template-columns: minmax(0, 1fr) minmax(0, 1.24fr); }
section { min-width: 0; }
.check-row { display: grid; grid-template-columns: 1fr auto; font-size: 14px; padding: 11px 0; border-bottom: 1px solid var(--line); }
.check-row span+span { color: var(--muted); font-size: 13px; }
.check-row .ok, .address button { color: var(--green); }
.check-row .issue { color: #a55013; }
:root[data-theme="dark"] .check-row .issue { color: #ffb273; }
p, footer { color: var(--muted); margin: 8px 0 0; font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; grid-column: 1/-1; }
button { border: 0; font-size: 13px; background: transparent; }
.refresh { border-radius: 10px; margin-top: 20px; min-height: 38px; padding: 0 14px; color: var(--on-accent); background: var(--accent); }
.refresh:disabled { opacity: .55; }
.scan { background: var(--surface); padding: 16px; border-radius: 14px; text-align: center; }
.scan > svg { display: block; width: min(228px, 100%); margin: auto; }
.scan p { text-align: left; }
.address { border: 1px solid var(--edge); border-radius: 8px; padding: 0 6px; background: var(--base); margin-top: 10px; }
.address input { flex: 1; min-width: 0; border: 0; color: var(--ink); font-size: 12px; background: transparent; text-overflow: ellipsis; }
.address button { min-height: 36px; padding: 0 2px; white-space: nowrap; gap: 4px; }
footer { margin: 0; border-top: 1px solid var(--line); padding: 14px 24px; }
@media (max-width: 640px) { .verified { grid-template-columns: 1fr; } .steps { padding: 16px; gap: 16px; } }
</style>
