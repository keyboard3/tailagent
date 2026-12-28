<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronRight, CircleUserRound, RefreshCw, X } from 'lucide-vue-next'
import InboxPush from './InboxPush.vue'

type Window = {
  kind: 'primary' | 'secondary'
  durationMins: number | null
  remainingPercent: number | null
  resetsAt: number | null
}
type Account = {
  name: string | null
  email: string | null
  plan: string | null
  workspace: string | null
  limits: { name: string | null; windows: Window[] }[]
}
const props = defineProps<{
  api: (path: string, body?: Record<string, unknown>) => Promise<unknown>
  visible: boolean
  thread?: string
  host?: string
  shared?: boolean
  pushScope?:string
  pushGeneration?: string
  lastSend?: { total: number; relay?: number; first?: number }
}>()

const account = ref<Account>()
const loading = ref(false)
const failed = ref(false)
const dialog = ref<HTMLDialogElement>()
const opener = ref<HTMLButtonElement>()
const open = ref(false)
const tools = ref('')
let probe=0
watch(()=>props.thread,()=>{probe++;tools.value=''})
async function inspectTools(){
  if(!props.thread)return
  const id=++probe
  tools.value='正在检查…'
  try{
    const result=await props.api('/threads/'+encodeURIComponent(props.thread)+'/browser-tools') as {state:string;count:number}
    if(id!==probe)return
    tools.value=result.state==='available'?'发现 '+result.count+' 个浏览器工具。尚未验证登录状态和页面访问权限。':
      result.state==='missing'?'当前会话没有报告可操作浏览器的 MCP 工具。':'暂时无法确认当前会话的 MCP 工具。'
  }catch{if(id===probe)tools.value='无法检查，请确认目标电脑已更新并已加载此会话。'}
}
let request = 0

const displayPlans: Record<string, string> = {
  free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max',
  team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu',
  edu_plus: 'Edu Plus', edu_pro: 'Edu Pro',
}
const plan = computed(() => account.value?.plan && (displayPlans[account.value.plan] ?? account.value.plan))
const login = computed(() => {
  const email = account.value?.email?.trim()
  if (email && !email.includes('•••')) return email
  const name = account.value?.name?.trim()
  return name && !name.includes('@') && !name.includes('•••') ? name : ''
})
const dates = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function windowLabel(window: Window) {
  const minutes = window.durationMins
  if (!minutes) return window.kind === 'primary' ? '主要用量窗口' : '次要用量窗口'
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天窗口'
  if (minutes % 60 === 0) return minutes / 60 + ' 小时窗口'
  return minutes + ' 分钟窗口'
}

async function refresh() {
  if (!props.visible || loading.value) return
  const current = ++request
  failed.value = false
  loading.value = true
  try {
    const result = await props.api('/account') as Account
    if (current === request) account.value = result
  } catch {
    if (current === request) {
      account.value = undefined
      failed.value = true
    }
  } finally {
    if (current === request) loading.value = false
  }
}

function show() {
  if (!props.visible || !dialog.value || dialog.value.open) return
  dialog.value.showModal()
  open.value = true
}

function closed() {
  open.value = false
  if (props.visible) opener.value?.focus({ preventScroll: true })
}

function dismissBackdrop(event: MouseEvent) {
  const bounds = dialog.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom)) dialog.value?.close()
}

watch(() => props.visible, visible => {
  if (visible) {
    void refresh()
  } else {
    ++request
    loading.value = false
    failed.value = false
    account.value = undefined
    dialog.value?.close()
  }
}, { immediate: true })
onBeforeUnmount(() => { ++request })
</script>

<template>
  <footer v-if="visible" class="account-footer">
    <slot />
    <button ref="opener" class="account-trigger" type="button" aria-haspopup="dialog"
      :aria-expanded="open" @click="show">
      <span class="account-icon"><CircleUserRound :size="19" aria-hidden="true" /></span>
      <span class="account-summary">
        <strong>{{ login || 'Codex 账号' }}</strong>
        <small>{{ plan || '账号与用量' }}</small>
      </span>
      <ChevronRight class="account-chevron" :size="16" aria-hidden="true" />
    </button>
  </footer>

  <Teleport to="body">
    <dialog ref="dialog" class="account-panel" aria-label="Codex 账号与用量"
      @close="closed" @click.self="dismissBackdrop">
      <header class="account-header">
        <h2>Codex 账号与用量</h2>
        <button class="account-close" type="button" aria-label="关闭账号与用量" autofocus @click="dialog?.close()">
          <X :size="19" aria-hidden="true" />
        </button>
      </header>
      <div class="account-content">
        <dl class="account-fields">
          <div><dt>登录账号</dt><dd dir="auto">{{ login || (loading ? '读取中…' : '未提供账号信息') }}</dd></div>
          <div><dt>套餐</dt><dd>{{ plan || '不可用' }}</dd></div>
          <div><dt>工作区</dt><dd>{{ account?.workspace || '不可用' }}</dd></div>
        </dl>

        <InboxPush :scope="pushScope" v-if="pushGeneration" :key="pushGeneration" :generation="pushGeneration" :host="host" :open="open" />
        <section aria-label="浏览器工具">
          <div class="usage-header"><h3>{{ host }} · 浏览器工具</h3>
            <button v-if="thread" type="button" class="account-refresh" :disabled="tools==='正在检查…'" @click="inspectTools">检查当前会话</button>
          </div>
          <p class="usage-note">这里只检查 Codex 已加载的 MCP 工具，无法确认原生 Computer Use 是否已连接。</p>
          <p v-if="tools || !thread" class="usage-note" role="status">{{ tools || '请先打开一个 Codex 会话。' }}</p>
        </section>
        <details v-if="lastSend" class="usage-note send-times">
          <summary>上次发送耗时 · {{ lastSend.total }} 毫秒</summary>
          <p v-if="lastSend.relay != null">其中 Relay 处理 {{ lastSend.relay }} 毫秒</p>
          <p v-if="lastSend.first != null">从点击到页面显示首条进度或回答约 {{ lastSend.first }} 毫秒</p>
        </details>
        <section aria-label="Codex 官方额度">
          <div class="usage-header">
            <h3>Codex 官方额度</h3>
            <button class="account-refresh" type="button" :aria-disabled="loading" @click="refresh">
              <RefreshCw :size="15" aria-hidden="true" />刷新
            </button>
          </div>
          <p v-if="loading" class="usage-note" role="status">正在读取账号与用量…</p>
          <p v-else-if="failed" class="usage-note" role="status">暂时无法读取账号与用量，请刷新重试。</p>
          <p v-else-if="!account?.limits?.length" class="usage-note">额度暂不可用</p>
          <div v-for="(bucket, index) in account?.limits ?? []" :key="index" class="usage-bucket">
            <h4 v-if="bucket.name || (account?.limits.length ?? 0) > 1">{{ bucket.name || '额度组 ' + (index + 1) }}</h4>
            <div v-for="window in bucket.windows" :key="window.kind" class="usage-window">
              <div class="usage-row">
                <strong>{{ windowLabel(window) }}</strong>
                <span>{{ window.remainingPercent == null ? '不可用' : '剩余 ' + window.remainingPercent + '%' }}</span>
              </div>
              <span v-if="window.remainingPercent != null" class="usage-track" aria-hidden="true">
                <span :style="{ inlineSize: window.remainingPercent + '%' }"></span>
              </span>
              <small>{{ window.resetsAt == null ? '重置时间不可用' : dates.format(window.resetsAt * 1000) + ' 重置' }}</small>
            </div>
          </div>
        </section>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.account-footer {
  display:flex;
  align-items:center;
  flex: none;
  margin-block-start: auto;
  padding: 7px 8px max(8px, env(safe-area-inset-bottom));
  border-block-start: 1px solid var(--line);
}
.account-trigger {
  min-width:0;
  display: flex;
  align-items: center;
  gap: 9px;
  min-block-size: 49px;
  inline-size: 100%;
  padding: 4px 8px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  text-align: start;
}
.account-icon {
  display: grid;
  flex: none;
  place-items: center;
  inline-size: 34px;
  block-size: 34px;
  border-radius: 50%;
  color: var(--green);
  background: var(--control-active);
}
.account-summary { display: grid; flex: 1; min-inline-size: 0; gap: 2px; }
.account-summary > * { white-space: normal; overflow-wrap: anywhere; }
.account-summary strong { font-size: 13px; }
.account-summary small, .account-chevron { color: var(--muted); }
.account-summary small { font-size: 11px; }
.account-chevron { flex: none; }
.account-panel {
  position: fixed;
  inset: auto 0 0;
  box-sizing: border-box;
  margin: 0 auto;
  inline-size: min(100%, 31rem);
  max-inline-size: 100%;
  max-block-size: 85vh;
  max-block-size: 85dvh;
  overflow: hidden;
  padding: 0 max(16px, env(safe-area-inset-right)) max(14px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  border: 1px solid var(--line);
  border-block-end: 0;
  border-radius: 24px 24px 0 0;
  background: var(--base);
  color: var(--ink);
  box-shadow: 0 -12px 42px #0003;
}
.account-panel[open] { display: flex; flex-direction: column; }
.account-panel::backdrop { background: #080c1259; }
@media (width > 700px) {
  .account-panel {
    inset: 0;
    margin: auto;
    border-block-end: 1px solid var(--line);
    border-radius: 22px;
    box-shadow: 0 12px 42px #0003;
  }
}
.account-header, .usage-header, .usage-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.account-header { flex: none; min-block-size: 61px; border-block-end: 1px solid var(--line); }
.account-header h2 { margin: 0; font-size: 17px; }
.account-close, .account-refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-block-size: 44px;
  min-inline-size: 44px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--muted);
}
.account-refresh[aria-disabled="true"] { opacity: .6; }
.account-content { min-block-size: 0; overflow-y: auto; overscroll-behavior: contain; }
.account-fields {
  display: grid;
  margin: 12px 0;
  padding: 3px 12px;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: var(--surface);
}
.account-fields div { display: grid; grid-template-columns: 4.5em minmax(0, 1fr); gap: 8px; padding-block: 9px; font-size: 13px; }
.account-fields div + div, .usage-bucket + .usage-bucket { border-block-start: 1px solid var(--line); }
.account-fields dt, .usage-window small, .usage-note { color: var(--muted); }
.account-fields dd { margin: 0; overflow-wrap: anywhere; }
.usage-header h3 { margin: 0; font-size: 14px; }
.usage-note { margin: 8px 0; font-size: 13px; }
.send-times summary { cursor: pointer; padding: 7px 0; }
.send-times p { margin: 4px 0; }
.usage-bucket h4 { margin: 10px 0 4px; overflow-wrap: anywhere; font-size: 13px; }
.usage-window { display: grid; gap: 6px; padding: 9px 2px; font-size: 13px; }
.usage-row { align-items: baseline; flex-wrap: wrap; }
.usage-row span { font-variant-numeric: tabular-nums; }
.usage-track { display: block; block-size: 6px; border-radius: 6px; background: var(--control-active); overflow: hidden; }
.usage-track span { display: block; block-size: 100%; border-radius: 6px; background: var(--green); }
@media (hover: hover) {
  .account-trigger:hover, .account-close:hover, .account-refresh:not([aria-disabled="true"]):hover { background: var(--control-hover); }
}
</style>
