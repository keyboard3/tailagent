// Run after npm run build. The Relay API and device subscription are simulated on loopback.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { generateVAPIDKeys } from 'web-push'
import { createWebAssets } from '../src/web-assets.mjs'

const asset = createWebAssets({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), windows: true })
const generation = randomUUID()
const scope = 'a'.repeat(43)
const requestId = randomUUID()
const questionId = randomUUID()
const thread = {
  id: randomUUID(), title: '仍可从站内处理', project: '模拟项目', updatedAt: Date.now() / 1000,
  running: true, attention: 'waitingApproval', attentionTarget: requestId,
}
const keys = generateVAPIDKeys()
const endpoint = 'https://push.invalid/device'
const calls = [], errors = []
let mode = 'phone'
let binding
let allowed = true
let missingRequests = false
const writes = []
const turn = randomUUID()

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://localhost').pathname
    if (!path.startsWith('/api/')) {
      const { status, headers, body } = await asset(path)
      response.writeHead(status, headers)
      response.end(body)
      return
    }
    if (path === '/api/push') {
      const headers = request.headers
      const channel = headers['x-owner-generation'] ? 'phone' : 'desktop'
      const expected = channel === 'phone' ? generation : scope
      const actual = channel === 'phone' ? headers['x-owner-generation'] : headers['x-mobile-scope']
      assert.equal(actual, expected)
      assert.equal(channel, mode)
      if (channel === 'phone' || request.method === 'POST') assert.equal(headers['x-mobile-request'], '1')
      if (request.method === 'GET') {
        calls.push({ channel, action: 'get' })
        return json(response, { publicKey: keys.publicKey })
      }
      assert.equal(request.method, 'POST')
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(body.subscription.endpoint, endpoint)
      if (channel === 'phone') assert.ok(!('seen' in body))
      calls.push({ channel, action: body.action })
      if (body.action === 'subscribe') binding = channel
      if (body.action === 'unsubscribe') binding = undefined
      if (body.action === 'test') {
        assert.equal(binding, channel)
        assert.ok(!('seen' in body))
        if (channel === 'desktop') return json(response, { reason: 'network', message: endpoint }, 503)
        return json(response, { sent: true })
      }
      return json(response, { subscribed: binding === channel })
    }
    if (request.method !== 'GET') writes.push(path)
    if (path === '/api/owner/threads' && !allowed) return json(response, {}, 403)
    if (path === '/api/owner/threads/' + thread.id) {
      assert.ok(allowed)
      return json(response, { turns: [{ id: turn, status: 'inProgress', items: [] }], activeId: turn,
        waitingStatus: 'waitingBoth',
        requests: missingRequests ? [] : [{ id: requestId, kind: 'approval', title: '待核对请求', detail: '需要确认' },
          { id: questionId, kind: 'question', title: '确认平台', questions: [{ id:'platform', question:'选择哪个平台？' }] }], settings: {} })
    }
    if (path.endsWith('/live')) {
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      return response.end('{"type":"ready"}\n')
    }
    if (path.endsWith('/events') || path === '/api/list-events') {
      response.writeHead(204)
      return response.end()
    }
    const ownerStatus = { mode, host: 'Windows', generation, scope, paired: true, trusted: true,
      workspace: mode === 'phone', activityRevision: 1 }
    const payload = {
      '/api/owner/status': ownerStatus,
      '/api/owner/threads': { threads: [thread], activityRevision: 1 },
      '/api/owner/models': { models: [] },
      '/api/owner/account': { limits: [] },
      '/api/owner/devices': { devices: [], directConnect: false },
      '/api/scope': { scope },
      '/api/threads': { scope, threads: [], projects: [], nextCursor: null },
      '/api/projects': { scope, projects: [] },
      '/api/replies': { scope, replies: [], now: Date.now() },
    }[path]
    return json(response, payload ?? { message: '未模拟此接口' }, payload ? 200 : 404)
  } catch (error) {
    errors.push(error)
    return json(response, { message: '模拟接口检查失败' }, 500)
  }
})

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const waitForPush = (page, action) => page.waitForResponse(response => {
  if (!response.url().endsWith('/api/push')) return false
  const request = response.request()
  return action === 'get' ? request.method() === 'GET' : request.postDataJSON()?.action === action
})

let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  browser = await chromium.launch({ channel: 'msedge' })
  const context = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 })
  await context.addInitScript(({ endpoint, publicKey }) => {
    const key = 'mock-inbox-subscription'
    function currentSubscription() {
      const stored = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (!stored) return null
      return {
        options: { applicationServerKey: new Uint8Array(stored).buffer },
        toJSON: () => ({ endpoint, keys: { auth: 'test-auth', p256dh: publicKey }, expirationTime: null }),
        unsubscribe: async () => { localStorage.removeItem(key); return true },
      }
    }
    Object.defineProperty(Notification, 'permission', { get: () => currentSubscription() ? 'granted' : 'default' })
    Notification.requestPermission = async () => 'granted'
    PushManager.prototype.getSubscription = async () => currentSubscription()
    PushManager.prototype.subscribe = async options => {
      if (!navigator.userActivation.isActive) throw Error('Missing user gesture')
      localStorage.setItem(key, JSON.stringify([...new Uint8Array(options.applicationServerKey)]))
      return currentSubscription()
    }
  }, { endpoint, publicKey: keys.publicKey })

  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', error => errors.push(error))
  const openAccount = async () => {
    await button(page, '设置与账号').tap()
    await button(page.getByRole('dialog', { name: '设置与账号' }), '账号与用量').tap()
  }
  const ownerSettings = page.getByRole('dialog', { name: 'Codex 账号与用量' })
  await page.goto(origin)
  const phoneGet = waitForPush(page, 'get')
  await openAccount()
  assert.ok((await phoneGet).ok())
  const toggle = ownerSettings.getByRole('switch', { name: '系统通知' })
  await toggle.waitFor()
  assert.equal(await toggle.isChecked(), false)
  const phoneTestButton = button(ownerSettings, '发送测试通知')
  assert.equal(await phoneTestButton.count(), 0)
  const ownerSubscribe = waitForPush(page, 'subscribe')
  await toggle.tap()
  assert.deepEqual(await (await ownerSubscribe).json(), { subscribed: true })
  await ownerSettings.locator('.push-disable').waitFor()
  assert.equal(await toggle.isChecked(), true)
  assert.equal(await phoneTestButton.count(), 0)
  await button(ownerSettings, '更多通知操作').tap()
  const phoneTest = waitForPush(page, 'test')
  await phoneTestButton.tap()
  assert.deepEqual(await (await phoneTest).json(), { sent: true })
  await ownerSettings.getByRole('status').filter({ hasText: '推送服务已接受测试通知' }).waitFor()

  mode = 'desktop'
  const desktopSync = waitForPush(page, 'sync')
  await page.reload()
  assert.deepEqual(await (await desktopSync).json(), { subscribed: false })
  const desktopGet = waitForPush(page, 'get')
  await page.locator('.sidebar-menu').tap()
  assert.ok((await desktopGet).ok())
  await page.locator('#push-status').filter({ hasText: '此设备的通知订阅需要重新开启。' }).waitFor()
  const desktopSubscribe = waitForPush(page, 'subscribe')
  await page.locator('.push-enable').tap()
  assert.deepEqual(await (await desktopSubscribe).json(), { subscribed: true })
  assert.equal(binding, 'desktop')
  const desktopTest = waitForPush(page, 'test')
  await page.locator('.push-more').tap()
  await page.locator('.push-test').tap()
  assert.equal((await desktopTest).status(), 503)
  const desktopTestStatus = page.locator('#push-status').filter({ hasText: '暂时无法连接推送服务' })
  await desktopTestStatus.waitFor()
  assert.ok(!(await desktopTestStatus.innerText()).includes(endpoint))

  mode = 'phone'
  const phoneSync = waitForPush(page, 'sync')
  await page.reload()
  assert.deepEqual(await (await phoneSync).json(), { subscribed: false })
  await openAccount()
  const unsubscribe = waitForPush(page, 'unsubscribe')
  await button(ownerSettings, '更多通知操作').tap()
  await button(ownerSettings, '关闭此设备的系统通知').tap()
  assert.deepEqual(await (await unsubscribe).json(), { subscribed: false })
  assert.equal(binding, undefined)
  assert.equal(await page.evaluate(() => localStorage.getItem('mock-inbox-subscription')), null)
  assert.equal(await phoneTestButton.count(), 0)
  await button(ownerSettings, '关闭账号与用量').tap()

  await page.locator('[data-thread-id="'+thread.id+'"] .phone-thread').first().tap()
  await button(page, '快速切换会话').tap()
  const inboxRow = page.locator('.quick-panel[open] .quick-row').filter({ hasText: thread.title })
  await inboxRow.getByText('手机可处理', { exact: true }).waitFor()
  await button(page, '关闭常用会话').tap()
  const landing = page.getByRole('dialog', { name: '通知待办' })
  // The popup must not show the cached title if access has since been revoked.
  allowed = false
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message',
    { data: { type: 'open-inbox' } })))
  await landing.getByText(/当前没有可查看的/).waitFor()
  assert.equal(await landing.getByText(thread.title).count(), 0)
  await button(landing, '关闭通知待办').tap()
  allowed = true
  await page.goto('about:blank')
  await page.goto(origin + '/#inbox')
  await landing.getByText(/待审批 · 手机可处理/).waitFor()
  assert.equal(new URL(page.url()).hash, '')
  await landing.getByText(thread.title).tap()
  await page.waitForFunction(id => document.activeElement?.dataset.requestId === id, requestId)
  const destination = [scope,thread.id,'waitingApproval',createHash('sha256').update(requestId).digest('hex')].join('/')
  assert.equal(await page.locator('.waiting-notice').count(),0)
  missingRequests=true
  await page.reload()
  const waiting=page.locator('.waiting-notice')
  await waiting.getByText('等待审批和回答').waitFor()
  assert.equal(await page.locator('.phone-request-actions').count(),0)
  missingRequests=false
  await waiting.getByRole('button',{name:'刷新状态'}).tap()
  await waiting.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'批准',exact:true}).waitFor()
  await page.goto('about:blank')
  await page.goto(origin + '/#notice=' + destination)
  await page.waitForFunction(id => document.activeElement?.dataset.requestId === id, requestId)
  assert.equal(new URL(page.url()).hash, '')
  assert.equal(await landing.isVisible(), false)
  const deliver = destination => page.evaluate(destination => navigator.serviceWorker.dispatchEvent(
    new MessageEvent('message', { data: { type: 'open-notice', destination } })), destination)
  await deliver(destination.replace(scope,'b'.repeat(43)))
  await landing.waitFor()
  await deliver(destination)
  await landing.waitFor({state:'hidden'})
  await page.waitForFunction(id => document.activeElement?.dataset.requestId === id, requestId)
  await deliver([scope,thread.id,'waitingAnswer',createHash('sha256').update(questionId).digest('hex')].join('/'))
  await page.waitForFunction(id => document.activeElement?.dataset.requestId === id, questionId)
  await deliver(destination.slice(0,-64)+'0'.repeat(64))
  await landing.waitFor()
  assert.deepEqual(writes, [])
  assert.ok(calls.some(call => call.channel === 'desktop' && call.action === 'get'))
  assert.deepEqual(errors, [])
  console.log('inbox push settings smoke passed')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
