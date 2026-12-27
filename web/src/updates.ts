import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

// Compare the entry files actually loaded in this tab with the no-store shell.
// A CSS-only update counts, even if the script name stays the same.
function versionOf(html: string) {
  const js = /<script\b[^>]*\bsrc="\/assets\/index-([\w-]{8,32})\.js"/.exec(html)?.[1]
  const css = /<link\b[^>]*\bhref="\/assets\/index-([\w-]{8,32})\.css"/.exec(html)?.[1]
  return js && css ? js + '.' + css : ''
}
export const currentBuild = versionOf(document.head.innerHTML)
const available = ref('')
const dismissed = ref('')
const checking = ref(false)
const result = ref('')
let lastCheck = 0
let inflight: Promise<boolean> | undefined

function checkBuild() {
  if (inflight) return inflight
  checking.value = true
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  inflight = (async () => {
    try {
      const response = await fetch('/', {
        cache: 'no-store', redirect: 'error', signal: controller.signal,
      })
      const build = response.ok && versionOf(await response.text())
      if (!build || !currentBuild) throw new Error()
      available.value = build === currentBuild ? '' : build
      result.value = available.value ? '发现新版本' : '已是最新版本'
      return true
    } catch {
      result.value = '暂时无法检查，请稍后重试'
      return false
    } finally {
      clearTimeout(timeout)
      checking.value = false
      lastCheck = Date.now()
      inflight = undefined
    }
  })()
  return inflight
}

export type Bookmark = { anchor: string; offset: number }
export type Resume = { id: string; project?: string; bookmark?: Bookmark }
const key = 'mobidesk:pending-ui-update'

// Only the account-validated App can consume a single-use update marker.
// Never persist the transcript, project name, or a copy of the user's draft.
export function takeResume(scope: string): Resume | undefined {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    sessionStorage.removeItem(key)
    const data = JSON.parse(raw)
    if (data.scope !== scope || data.build !== currentBuild || !(data.expires > Date.now()) ||
        typeof data.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.id)) return
    const project = typeof data.project === 'string' && /^[\w-]{22}$/.test(data.project) ? data.project : undefined
    const mark = data.bookmark
    const bookmark = typeof mark?.anchor === 'string' && mark.anchor.length <= 2048 && Number.isFinite(mark.offset)
      ? { anchor: mark.anchor, offset: mark.offset } : undefined
    return { id: data.id, project, bookmark }
  } catch { return }
}

export function useUpdates(scope: string | undefined, capture: () => Resume | string | undefined) {
  const updating = ref(false)
  const warning = ref('')
  const showUpdate = computed(() => !!available.value && available.value !== dismissed.value)
  let active = false
  let timer: ReturnType<typeof setInterval>
  let initial: ReturnType<typeof setTimeout>
  function background() {
    if (active && !document.hidden && navigator.onLine && Date.now() - lastCheck > 15_000) void checkBuild()
  }
  onMounted(() => {
    if (!scope || !currentBuild) return
    active = true
    // Keep the version probe off the initial list request's critical path.
    initial = setTimeout(background, 3500)
    timer = setInterval(background, 90_000)
    document.addEventListener('visibilitychange', background)
    window.addEventListener('pageshow', background)
    window.addEventListener('online', background)
    window.addEventListener('focus', background)
  })
  onBeforeUnmount(() => {
    active = false
    clearTimeout(initial)
    clearInterval(timer)
    document.removeEventListener('visibilitychange', background)
    window.removeEventListener('pageshow', background)
    window.removeEventListener('online', background)
    window.removeEventListener('focus', background)
  })
  async function update() {
    if (!scope || updating.value || !available.value) return
    warning.value = ''
    dismissed.value = ''
    updating.value = true
    try {
      if (!await checkBuild()) { warning.value = result.value; return }
      if (!active || document.hidden || !available.value) return
      // Capture after the async check so late keystrokes and sends aren't lost.
      const state = capture()
      if (typeof state === 'string') { warning.value = state; return }
      if (state) {
        sessionStorage.setItem(key, JSON.stringify({
          ...state, scope, build: available.value, expires: Date.now() + 300_000,
        }))
      } else sessionStorage.removeItem(key)
      location.reload()
    } catch {
      warning.value = '无法保存阅读位置，已暂停更新'
    } finally { updating.value = false }
  }
  function dismiss() { dismissed.value = available.value; warning.value = '' }
  return { available, checking, result, checkBuild, showUpdate, warning, updating, update, dismiss }
}
