// Network requests always go directly to the application. Never cache thread data.
const threadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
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
  if (data?.kind === 'test') {
    event.waitUntil(self.registration.showNotification('TailAgent 测试通知', {
      body: '这台设备可以接收通知。', icon: '/icon-192.png?v=2', tag: 'tailagent-test',
    }))
    return
  }
  const taskTitle = new Map([
    ['longRunning', '任务仍在运行'],
    ['failed', '任务失败'],
    ['interrupted', '任务已中断'],
  ]).get(data?.kind)
  if (taskTitle && typeof data.threadId === 'string' && threadIdPattern.test(data.threadId)) {
    event.waitUntil(self.registration.showNotification(taskTitle, {
      icon: '/icon-192.png?v=2', tag: 'task-' + data.threadId, renotify: true,
      data: { threadId: data.threadId },
    }))
    return
  }
  if (data?.kind !== undefined || data?.eventId !== undefined) {
    const title = inboxTitles.get(data.kind)
    const { eventId } = data
    if (!title || typeof eventId !== 'string' || !threadIdPattern.test(eventId)) return
    event.waitUntil((async () => {
      await self.registration.showNotification(title, {
        icon: '/icon-192.png?v=2',
        tag: 'inbox-' + eventId,
        data: { eventId },
      })
      for (const client of await windows()) client.postMessage({ type: 'inbox-arrived' })
    })())
    return
  }
  if (typeof data?.threadId !== 'string' || !threadIdPattern.test(data.threadId)) return
  const threadId = data.threadId
  event.waitUntil((async () => {
    // Visible notifications are required even when a tab is open.
    await self.registration.showNotification('有新回复', {
      icon: '/icon-192.png?v=2',
      tag: 'reply-' + threadId,
      data: { threadId, turnId: data.turnId, itemId: data.itemId },
    })
    if (Number.isSafeInteger(data.count) && data.count > 0 && self.navigator.setAppBadge) {
      try { await self.navigator.setAppBadge(data.count) } catch { /* OS controls badges. */ }
    }
    for (const client of await windows()) client.postMessage({ type: 'reply-arrived', threadId, turnId: data.turnId, itemId: data.itemId })
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const { eventId, threadId } = event.notification.data ?? {}
  const inbox = eventId !== undefined
  const id = inbox ? eventId : threadId
  if (typeof id !== 'string' || !threadIdPattern.test(id)) return
  event.waitUntil((async () => {
    const [client] = await windows()
    if (client) {
      try {
        await client.focus()
        client.postMessage(inbox ? { type: 'open-inbox' } : { type: 'open-reply', threadId })
        return
      } catch { /* The old window may have closed. */ }
    }
    await self.clients.openWindow(new URL(inbox ? '/#inbox' : '/#reply=' + threadId, self.location.origin).href)
  })())
})
