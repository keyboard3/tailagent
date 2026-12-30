import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { Reply } from './useReplies'

export const pushThreadId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const storageKey = 'codex-mobile:push:v1'
const tagPrefix = 'reply-'

type Status = 'checking' | 'on' | 'off' | 'repair'
type Action = 'subscribe' | 'sync' | 'unsubscribe' | 'test'
type Identity = { turnId: string; itemId: string }

function readSetting() {
  try { return localStorage.getItem(storageKey) }
  catch { return null }
}

function identity(data: Partial<Identity> | undefined): Identity | undefined {
  if (typeof data?.turnId === 'string' && typeof data.itemId === 'string') {
    return { turnId: data.turnId, itemId: data.itemId }
  }
}

class PushRequestError extends Error {
  constructor(readonly status: number, readonly reason?: string) { super('Push request failed') }
}

// Never display a provider's raw exception: it can contain a subscription URL.
function activationError(cause: unknown, registering: boolean, host: string) {
  if (Notification.permission === 'denied') return '系统通知权限已关闭。请在浏览器或系统设置中允许通知后重试。'
  if (cause instanceof PushRequestError) {
    if (cause.reason === 'provider') return '此浏览器的推送服务暂不支持（P3-provider）。'
    if (cause.reason === 'expired') return '设备订阅已过期，请重新开启（P3-expired）。'
    if (cause.status === 403) return host === 'Mac'
      ? 'Mac 拒绝了当前来源，请从原私网地址打开（P3-403）。'
      : `${host}拒绝了通知请求。请核对当前账号和私网连接后重试（P3-403）。`
    if (cause.status === 409) return '订阅信息不匹配，请先关闭再重新开启（P3-409）。'
    if (cause.status === 429) return '已达到订阅设备上限（P3-429）。'
    return `${host}未保存订阅（P3-${cause.status}）。请检查私网连接后重试。`
  }
  if (registering) return `设备已订阅，但未确认${host}已保存。请检查私网连接后重试（P3-network）。`
  const name = cause instanceof Error ? cause.name : ''
  if (name === 'InvalidStateError') return '浏览器订阅状态需要刷新，请再点一次开启（P2-state）。'
  if (name === 'NotAllowedError') return '浏览器未允许推送。请检查系统通知权限并从主屏幕打开（P2-permission）。'
  if (name === 'NotSupportedError') return '当前浏览器不支持此推送方式（P2-support）。'
  if (name === 'InvalidAccessError') return '浏览器未接受推送公钥，请刷新页面后重试（P2-key）。'
  if (name === 'AbortError' && cause instanceof Error) {
    // Chromium groups multiple registration statuses under AbortError.
    const reason = cause.message.toLowerCase()
    if (reason.includes('push service not available')) return '浏览器的推送服务不可用。请检查浏览器是否支持系统推送（P2-unavailable）。'
    if (reason.includes('push service error')) return '手机推送服务注册失败。若使用 Android Chrome，请检查 Google Play 服务是否启用且能联网（P2-service）。'
    if (reason.includes('storage error') || reason.includes('storage corrupt')) return '浏览器无法读写推送订阅。请检查手机剩余空间和站点存储权限（P2-storage）。'
    if (reason.includes('registration limit')) return '浏览器已达到推送订阅上限，请检查其他网站的通知订阅（P2-limit）。'
    if (reason.includes('no service worker') || reason.includes('no active service worker')) return '浏览器后台服务未就绪。请重新打开应用后再试（P2-worker）。'
    if (reason.includes('could not retrieve the public key')) return '浏览器无法取得推送订阅公钥（P2-key）。'
    if (reason.includes('could not connect to push server')) return '手机无法连接推送服务器。请切换 Wi-Fi 或移动网络后重试（P2-network）。'
  }
  if (name === 'NetworkError') return '注册推送时发生网络错误，请切换网络后重试（P2-network）。'
  const allowed = Notification.permission === 'granted' ? '权限已允许，' : ''
  return name === 'AbortError'
    ? `${allowed}浏览器中止了推送注册，未提供可识别的原因（P2-abort）。`
    : `${allowed}浏览器未能建立推送订阅（P2-device）。`
}

function testError(cause: unknown, host: string) {
  if (cause instanceof PushRequestError) {
    switch (cause.reason) {
      case 'expired': return '设备订阅已过期，请关闭系统通知后重新开启。'
      case 'provider': return '此浏览器的推送服务暂不支持。'
      case 'network': return `${host}暂时无法连接推送服务，请检查出站网络后重试。`
      case 'limited': return '发送测试通知过于频繁，请稍后再试。'
      case 'unbound': return '当前设备的通知订阅未绑定，请关闭系统通知后重新开启。'
      case 'rejected': return '推送服务拒绝了测试通知，请稍后再试。'
      case 'proxy': return `${host}的推送代理配置有误，请检查代理设置后重试。`
    }
    if (cause.status === 403) return `${host}拒绝了测试通知请求，请核对当前账号和连接后重试。`
    return `测试通知发送失败（HTTP ${cause.status}），请稍后再试。`
  }
  return `未能确认测试通知已发送，请检查与${host}的连接后重试。`
}

async function activeRegistration() {
  await navigator.serviceWorker.register('/sw.js')
  const registration = await navigator.serviceWorker.ready
  const worker = registration.active
  if (!worker) throw new Error('Missing service worker')
  if (worker.state !== 'activated') {
    await new Promise<void>((resolve, reject) => {
      const check = () => {
        if (worker.state !== 'activated' && worker.state !== 'redundant') return
        worker.removeEventListener('statechange', check)
        if (worker.state === 'activated') resolve()
        else reject(new Error('Worker replaced'))
      }
      worker.addEventListener('statechange', check)
      check()
    })
  }
  return registration
}

async function subscribeDevice(manager: PushManager, key: Uint8Array<ArrayBuffer>) {
  const options = { userVisibleOnly: true, applicationServerKey: key }
  try {
    return await manager.subscribe(options)
  } catch (error) {
    if (Notification.permission !== 'granted') throw error
    // Some browsers finish creating the endpoint after the permission prompt closes.
    const existing = await manager.getSubscription().catch(() => null)
    if (existing) return existing
    if (!(error instanceof Error) || !['AbortError', 'NetworkError'].includes(error.name)) throw error
    await new Promise(resolve => setTimeout(resolve, 700))
    return await manager.getSubscription() ?? await manager.subscribe(options)
  }
}

async function pushRequest<T>(options?: RequestInit): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const response = await fetch('/api/push', { ...options, cache: 'no-store', signal: controller.signal })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new PushRequestError(response.status, body?.reason)
    }
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

export function usePush(options: {
  settingsOpen: Ref<boolean>
  headers?: Record<string, string>
  host?: string
  replyFeed?: {
    replies: Ref<Reply[]>
    unreadReplies: Ref<Reply[]>
    feedRevision: Ref<number>
    pollReplies: () => Promise<boolean> | undefined
    refreshAfterPush: () => Promise<boolean | undefined>
    openReply: (id: string) => void
  }
}) {
  const { settingsOpen, replyFeed, host = 'Mac' } = options
  const supported = window.isSecureContext && 'serviceWorker' in navigator &&
    'PushManager' in window && 'Notification' in window && typeof ServiceWorkerRegistration !== 'undefined' &&
    'showNotification' in ServiceWorkerRegistration.prototype
  const enabled = ref(readSetting() === 'on')
  const status = ref<Status>(enabled.value ? 'checking' : 'off')
  const busy = ref(false)
  const error = ref('')
  const testing = ref(false)
  const testMessage = ref('')
  const preparation = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  let registration: ServiceWorkerRegistration | undefined
  let serverKey: Uint8Array<ArrayBuffer> | undefined
  let subscription: PushSubscription | null = null
  let lastSync: string | undefined
  let syncing: Promise<void> | undefined
  let syncQueued = false
  const closing = ref(readSetting() === 'closing')
  let mounted = false
  const expected = new Map<string, { identity?: Identity; revision: number }>()

  const snapshot = computed(() => {
    if (!replyFeed) return []
    const unread = new Set(replyFeed.unreadReplies.value)
    return replyFeed.replies.value.map(reply => ({
      threadId: reply.thread.id, turnId: reply.turnId, itemId: reply.itemId, at: reply.at, unread: unread.has(reply),
    }))
  })
  const seen = computed(() => snapshot.value.slice(0, 24))
  const settingMessage = computed(() => {
    if (!supported) return '当前环境不支持系统通知。iPhone 或 iPad 可从主屏幕上的应用图标打开后再试。'
    if (error.value) return error.value
    if (busy.value) return closing.value ? '正在关闭系统通知…' : '正在开启系统通知…'
    if (status.value === 'checking') return '正在检查此设备的通知订阅…'
    if (status.value === 'on') return replyFeed
      ? '系统通知已开启。支持数字角标的设备会显示未读会话数。部分 Android 设备只显示通知点。'
      : '此设备已开启待办通知。'
    if (status.value === 'repair') return '此设备的通知订阅需要重新开启。'
    if (preparation.value === 'loading') return '正在准备系统通知…'
    return '系统通知已关闭。'
  })
  const showEnable = computed(() => supported && !closing.value && (status.value === 'off' || status.value === 'repair'))
  const showDisable = computed(() => supported && (closing.value || (enabled.value && !busy.value)))
  const showTest = computed(() => supported && enabled.value && status.value === 'on')
  const message = computed(() => showTest.value && testMessage.value
    ? `${settingMessage.value} ${testMessage.value}` : settingMessage.value)

  function saveSetting(value?: 'on' | 'closing') {
    enabled.value = value === 'on'
    try {
      if (value) localStorage.setItem(storageKey, value)
      else localStorage.removeItem(storageKey)
    } catch { /* Use the setting in memory for this page. */ }
  }

  const details = ref(false)
  async function toggleDetails() {
    if (!subscription || !showTest.value || busy.value || testing.value) return
    const target = subscription
    const next = !details.value
    testing.value = true
    try {
      await syncing
      const result = await post('sync', target, undefined, next)
      if (!result.subscribed || (result.details === true) !== next) throw new Error()
      details.value = next
      testMessage.value = next ? '此设备的锁屏将显示通知详情。' : '此设备已关闭通知详情。'
    } catch {
      testMessage.value = '无法确认通知详情设置，请刷新后核对。'
    } finally {
      testing.value = false
    }
  }

  function post<T = { subscribed: boolean; details?: boolean }>(action: Action, current: PushSubscription, rows?: typeof seen.value, details?: boolean) {
    return pushRequest<T>({
      method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json', 'X-Mobile-Request': '1' },
      body: JSON.stringify({ action, subscription: current.toJSON(), seen: rows, details }),
    })
  }

  async function sendTest() {
    if (!showTest.value || busy.value || testing.value || !subscription) return
    if (Notification.permission !== 'granted') {
      testMessage.value = '系统通知权限已关闭。请在浏览器或系统设置中允许通知后重试。'
      return
    }
    const current = subscription
    testing.value = true
    testMessage.value = '正在发送测试通知…'
    try {
      const result = await post<{ sent: boolean }>('test', current)
      if (result.sent !== true) throw new Error('Push test was not accepted')
      if (current === subscription && showTest.value) {
        testMessage.value = '推送服务已接受测试通知，请查看此设备的通知中心。'
      }
    } catch (cause) {
      if (current === subscription && showTest.value) testMessage.value = testError(cause, host)
    } finally {
      testing.value = false
    }
  }

  async function prepare() {
    if (!supported || !showEnable.value || preparation.value === 'ready' || preparation.value === 'loading') return
    if (Notification.permission === 'denied') {
      error.value = '系统通知权限已关闭。请在浏览器或系统设置中允许通知后重试。'
      preparation.value = 'failed'
      return
    }
    preparation.value = 'loading'
    error.value = ''
    try {
      const { publicKey } = await pushRequest<{ publicKey: string }>({ headers: options.headers })
      const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/')
      const key = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0))
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        registration = await Promise.race([
          activeRegistration(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Worker activation timed out')), 15_000) }),
        ])
      } finally {
        clearTimeout(timer)
      }
      const current = await registration.pushManager.getSubscription()
      if (!closing.value) subscription = current
      serverKey = key
      preparation.value = 'ready'
    } catch {
      preparation.value = 'failed'
      error.value = '暂时无法准备系统通知。请检查连接后重试。'
    }
  }

  async function enable() {
    if (busy.value || !showEnable.value) return
    if (!registration || !serverKey || preparation.value !== 'ready') {
      await prepare()
      return
    }
    busy.value = true
    error.value = ''
    let registering = false
    try {
      const key = serverKey
      if (subscription?.expirationTime && subscription.expirationTime <= Date.now()) {
        await subscription.unsubscribe()
        subscription = null
        error.value = '已清理过期订阅，请再点一次开启。'
        return
      }
      // Call subscribe in the tap handler to retain the browser's user activation.
      subscription ??= await subscribeDevice(registration.pushManager, key)
      const previousKey = subscription?.options?.applicationServerKey
      if (subscription && previousKey) {
        const bytes = new Uint8Array(previousKey)
        if (bytes.length !== key.length || bytes.some((byte, index) => byte !== key[index])) {
          const previous = subscription
          await previous.unsubscribe()
          subscription = null
          await post('unsubscribe', previous).catch(() => { /* The old endpoint can no longer deliver push. */ })
          error.value = '通知服务已更新，请再次点击开启系统通知。'
          return
        }
      }
      registering = true
      saveSetting('on')
      await syncing
      const rows = replyFeed && (replyFeed.feedRevision.value ? seen.value : [])
      const result = await post('subscribe', subscription, rows)
      details.value = result.details === true
      if (!result.subscribed) throw new PushRequestError(400, 'expired')
      if (replyFeed && !replyFeed.feedRevision.value) void replyFeed.pollReplies()
      lastSync = JSON.stringify(rows)
      status.value = 'on'
    } catch (cause) {
      status.value = enabled.value ? 'repair' : 'off'
      error.value = activationError(cause, registering, host)
      if (!registering && cause instanceof Error &&
          (cause.name === 'InvalidStateError' || registration?.active?.state !== 'activated')) {
        preparation.value = 'idle'
        await prepare()
        if (!error.value) error.value = activationError(cause, false, host)
      }
    } finally {
      busy.value = false
      requestSync()
      requestSurfaceUpdate()
    }
  }

  async function disable() {
    if (busy.value || testing.value) return
    busy.value = true
    closing.value = true
    saveSetting('closing')
    status.value = 'off'
    error.value = ''
    lastSync = undefined
    expected.clear()
    requestSurfaceUpdate()
    try {
      await syncing
      registration ??= await navigator.serviceWorker.getRegistration('/')
      subscription ??= await registration?.pushManager.getSubscription() ?? null
      if (subscription) {
        const current = subscription
        await current.unsubscribe()
        subscription = null
        await post('unsubscribe', current).catch(() => { /* The expired endpoint can no longer deliver push. */ })
      }
      saveSetting()
      closing.value = false
    } catch {
      error.value = '暂时无法关闭设备上的通知订阅，请重试。'
    } finally {
      busy.value = false
      if (settingsOpen.value) void prepare()
      requestSurfaceUpdate()
    }
  }

  async function sync() {
    try {
      if (status.value === 'checking') {
        registration ??= await navigator.serviceWorker.getRegistration('/')
        void registration?.update().catch(() => { /* An installed worker remains usable. */ })
        subscription = await registration?.pushManager.getSubscription() ?? null
        if (!subscription || Notification.permission !== 'granted') {
          status.value = 'repair'
          return
        }
      }
      if (!enabled.value || !subscription) return
      const rows = replyFeed && seen.value
      const key = JSON.stringify(rows)
      if (status.value === 'on' && key === lastSync) return
      const result = await post('sync', subscription, rows)
      if (!testing.value) details.value = result.details === true
      if (!enabled.value) return
      status.value = result.subscribed ? 'on' : 'repair'
      if (result.subscribed) lastSync = key
      else preparation.value = 'idle'
      error.value = ''
    } catch {
      if (enabled.value) error.value = '暂时无法同步通知，将在连接恢复后重试。'
    }
  }

  function requestSync() {
    if (!supported || !mounted || !enabled.value || status.value === 'repair' || (replyFeed && !replyFeed.feedRevision.value) ||
        !navigator.onLine || document.visibilityState !== 'visible') return
    if (syncing || busy.value) {
      syncQueued = true
      return
    }
    syncQueued = false
    syncing = sync().finally(() => {
      syncing = undefined
      if (settingsOpen.value) void prepare()
      if (syncQueued) requestSync()
    })
  }

  let updatingSurface = false
  let surfaceQueued = false

  async function updateSurface() {
    if (!replyFeed) return
    const worker = registration ?? await navigator.serviceWorker.getRegistration('/').catch(() => undefined)
    const notifications = await worker?.getNotifications?.().catch(() => [])
    const rows = new Map(snapshot.value.map(row => [row.threadId, row]))
    for (const notice of notifications ?? []) {
      if (!notice.tag.startsWith(tagPrefix)) continue
      const row = rows.get(notice.tag.slice(tagPrefix.length))
      const version = identity(notice.data)
      if (!enabled.value || (row && !row.unread && (version
        ? row.turnId === version.turnId && row.itemId === version.itemId
        : !expected.has(row.threadId)))) notice.close()
    }
    if (!enabled.value) {
      if (navigator.clearAppBadge) await navigator.clearAppBadge()
      else await navigator.setAppBadge?.(0)
      return
    }
    for (const [id, arrival] of expected) {
      const row = rows.get(id)
      const matches = row && arrival.identity && row.turnId === arrival.identity.turnId && row.itemId === arrival.identity.itemId
      // Keep the worker's badge while the feed catches up. The next periodic refresh can still recalibrate it.
      if (matches || replyFeed.feedRevision.value >= arrival.revision + 2) expected.delete(id)
    }
    if (expected.size || !replyFeed.feedRevision.value) return
    const count = replyFeed.unreadReplies.value.length
    if (count) await navigator.setAppBadge?.(count)
    else if (navigator.clearAppBadge) await navigator.clearAppBadge()
    else await navigator.setAppBadge?.(0)
  }

  function requestSurfaceUpdate() {
    if (!replyFeed || !mounted || !('serviceWorker' in navigator) || (enabled.value && !replyFeed.feedRevision.value)) return
    if (updatingSurface) {
      surfaceQueued = true
      return
    }
    surfaceQueued = false
    updatingSurface = true
    void updateSurface().catch(() => { /* The OS controls notification and badge availability. */ }).finally(() => {
      updatingSurface = false
      if (surfaceQueued) requestSurfaceUpdate()
    })
  }

  function onMessage(event: MessageEvent) {
    if (!replyFeed || (event.origin && event.origin !== location.origin)) return
    const data = event.data
    if (!data || typeof data.threadId !== 'string' || !pushThreadId.test(data.threadId)) return
    if (data.type === 'open-reply') replyFeed.openReply(data.threadId)
    if (data.type === 'reply-arrived') {
      expected.set(data.threadId, { identity: identity(data), revision: replyFeed.feedRevision.value })
      void replyFeed.refreshAfterPush()
      requestSurfaceUpdate()
    }
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== storageKey || busy.value) return
    const value = readSetting() === 'on'
    if (value === enabled.value) return
    enabled.value = value
    status.value = value ? 'checking' : 'off'
    lastSync = undefined
    if (!value) {
      subscription = null
      expected.clear()
      preparation.value = 'idle'
      if (settingsOpen.value) void prepare()
    }
    requestSync()
    requestSurfaceUpdate()
  }

  function checkCurrentMode() {
    if (options.headers && status.value === 'on') lastSync = undefined
    requestSync()
  }

  watch(settingsOpen, open => {
    if (!open) return
    checkCurrentMode()
    void prepare()
  })
  watch(showTest, visible => { if (!visible) testMessage.value = '' })
  if (replyFeed) watch([seen, replyFeed.feedRevision], () => { requestSync(); requestSurfaceUpdate() })
  onMounted(() => {
    mounted = true
    if (replyFeed) navigator.serviceWorker?.addEventListener('message', onMessage)
    window.addEventListener('storage', onStorage)
    window.addEventListener('online', checkCurrentMode)
    document.addEventListener('visibilitychange', checkCurrentMode)
    if (supported && closing.value) void disable()
    requestSync()
    requestSurfaceUpdate()
  })
  onBeforeUnmount(() => {
    mounted = false
    if (replyFeed) navigator.serviceWorker?.removeEventListener('message', onMessage)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('online', checkCurrentMode)
    document.removeEventListener('visibilitychange', checkCurrentMode)
  })

  return { busy, message, preparation, showEnable, showDisable, showTest, testing, enable, disable, sendTest, details, toggleDetails }
}
