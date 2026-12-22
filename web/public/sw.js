// Network requests always go directly to the application. Never cache thread data.
const threadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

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
  if (typeof data?.threadId !== 'string' || !threadIdPattern.test(data.threadId)) return
  const threadId = data.threadId
  event.waitUntil((async () => {
    // Visible notifications are required even when a tab is open.
    await self.registration.showNotification('有新回复', {
      icon: '/icon-192.png',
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
  const threadId = event.notification.data?.threadId
  if (typeof threadId !== 'string' || !threadIdPattern.test(threadId)) return
  event.waitUntil((async () => {
    const [client] = await windows()
    if (client) {
      try {
        await client.focus()
        client.postMessage({ type: 'open-reply', threadId })
        return
      } catch { /* The old window may have closed. */ }
    }
    await self.clients.openWindow(new URL('/#reply=' + threadId, self.location.origin).href)
  })())
})
