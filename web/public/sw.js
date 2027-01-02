// Network requests always go directly to the application. Never cache thread data.
const threadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const hermesDestination = /^hermes\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/[\w-]{43}$/
const inboxTitles = new Map([
  ['waitingAnswer', '有待回答的问题'],
  ['waitingApproval', '有待审批的请求'],
  ['waitingBoth', '有待回答和待审批的请求'],
])

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

async function windows() {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return clients.filter(client => {
    const url = new URL(client.url)
    return url.origin === self.location.origin && url.pathname === '/'
  })
}

self.addEventListener('push', event => {
  let data
  try { data = event.data?.json() } catch { return }
  if (data?.kind === 'hermes') {
    if (typeof data.destination !== 'string' || !hermesDestination.test(data.destination)) return
    event.waitUntil(self.registration.showNotification('Hermes 有新动态', {
      body: '打开 TailAgent 查看最新状态。', icon: '/icon-192.png?v=2',
      tag: data.destination, data: { destination: data.destination },
    }))
    return
  }
  if (data?.kind === 'test') {
    event.waitUntil(self.registration.showNotification('TailAgent 测试通知', {
      body: '这台设备可以接收通知。', icon: '/icon-192.png?v=2', tag: 'tailagent-test',
    }))
    return
  }
  const link = typeof data?.destination === 'string' && /^[\w.:/-]{1,512}$/.test(data.destination)
    ? { destination: data.destination } : {}
  const details = typeof data?.details?.title === 'string' && data.details.title ? data.details : null
  const heading = label => details ? 'Codex · ' + label + ' · ' + details.title : label
  const content = fallback => details ? { body: details.text || fallback } : {}
  const taskTitle = new Map([
    ['longRunning', '任务仍在运行'],
    ['failed', '任务失败'],
    ['interrupted', '任务已中断'],
  ]).get(data?.kind)
  if (taskTitle && typeof data.threadId === 'string' && threadIdPattern.test(data.threadId)) {
    event.waitUntil(self.registration.showNotification(heading(taskTitle), {
      ...content(data.kind === 'failed' ? '打开会话查看失败原因。' :
        data.kind === 'interrupted' ? '打开会话，确认是否需要继续。' : '任务尚未结束，点击查看进度。'),
      icon: '/icon-192.png?v=2', tag: 'task-' + data.threadId, renotify: true,
      data: { threadId: data.threadId, ...link },
    }))
    return
  }
  if (data?.kind !== undefined || data?.eventId !== undefined) {
    const title = inboxTitles.get(data.kind)
    const { eventId } = data
    if (!title || typeof eventId !== 'string' || !threadIdPattern.test(eventId)) return
    event.waitUntil((async () => {
      await self.registration.showNotification(heading(title), {
        ...content(data.kind === 'waitingAnswer' ? '打开待办查看问题并回答。' :
          data.kind === 'waitingBoth' ? '打开待办回答问题并核对审批请求。' : '打开待办核对请求，再决定是否批准。'),
        icon: '/icon-192.png?v=2',
        tag: 'inbox-' + eventId,
        data: { eventId, ...link },
      })
      for (const client of await windows()) client.postMessage({ type: 'inbox-arrived' })
    })())
    return
  }
  if (typeof data?.threadId !== 'string' || !threadIdPattern.test(data.threadId)) return
  const threadId = data.threadId
  event.waitUntil((async () => {
    // Visible notifications are required even when a tab is open.
    await self.registration.showNotification(heading('有新回复'), {
      ...content('点击查看最新回复。'),
      icon: '/icon-192.png?v=2',
      tag: 'reply-' + threadId,
      data: { threadId, turnId: data.turnId, itemId: data.itemId, ...link },
    })
    if (Number.isSafeInteger(data.count) && data.count > 0 && self.navigator.setAppBadge) {
      try { await self.navigator.setAppBadge(data.count) } catch { /* OS controls badges. */ }
    }
    for (const client of await windows()) client.postMessage({ type: 'reply-arrived', threadId, turnId: data.turnId, itemId: data.itemId })
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const { eventId, threadId, destination } = event.notification.data ?? {}
  const direct = typeof destination === 'string' && /^[\w.:/-]{1,512}$/.test(destination)
  const inbox = eventId !== undefined
  const id = inbox ? eventId : threadId
  if (!(direct && hermesDestination.test(destination)) && (typeof id !== 'string' || !threadIdPattern.test(id))) return
  event.waitUntil((async () => {
    const [client] = await windows()
    if (client) {
      try {
        await client.focus()
        client.postMessage(direct ? { type: 'open-notice', destination } : inbox ? { type: 'open-inbox' } : { type: 'open-reply', threadId })
        return
      } catch { /* The old window may have closed. */ }
    }
    await self.clients.openWindow(new URL(direct ? '/#notice=' + destination : inbox ? '/#inbox' : '/#reply=' + threadId, self.location.origin).href)
  })())
})
