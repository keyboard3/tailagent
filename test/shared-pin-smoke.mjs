// Run after the web build. All browser requests terminate in this fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const assets = createWebAssets({ dist: resolve(process.env.TAILAGENT_TEST_DIST || 'dist'), windows: false })
const browser = await chromium.launch({ channel: 'chrome' })
const origin = 'https://mac.example.ts.net:10443'
const root = '/api/shared/workspace'
const pin = { id: randomUUID(), title: '共同置顶', pinned: true, project: 'demo', projectKey: 'demo', updatedAt: 1 }
const imagePath = root + '/threads/' + pin.id + '/images/' + 'i'.repeat(32)
const generatedPath = root + '/threads/' + pin.id + '/images/' + 'g'.repeat(32)
let showGenerated = false, releaseImage
const imageReady = new Promise(resolve => { releaseImage = resolve })
const personal = { id: randomUUID(), title: '个人对话', updatedAt: 2 }
const errors = []
let other = true
let writable = false, moved = false, unpinned = false, running = false, interrupted = true
const writes = []
const turn = randomUUID()
let unreadReply = { turnId: turn, itemId: 'old' }
const receipts = []
const sentTurn = randomUUID()
let sentItem, echoVisible = false
let session = false, liveReads = 0, approval = false
let omitted = false, unavailable = false
const approvalId = randomUUID()
let settings = { version: 'v1', model: 'first', reasoningEffort: 'low' }
const models = ['first', 'second'].map(id => ({ id, displayName: id, efforts: ['low', 'high'] }))
const sessionWrites = []
const additions = []
const own = { id: randomUUID(), title: '当前置顶', updatedAt: 3, pinned: true, canPin: true }
try {
  const page = await browser.newPage({ viewport: { width: 1250, height: 820 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  // Playwright's route.fulfill sends EOF immediately. Keep the authorized NDJSON
  // response open so the normal stream reader can paint deltas between snapshots.
  await page.addInitScript(path => {
    const fetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const response = await fetch(input, init)
      if (input !== path || !response.ok || !response.headers.get('content-type')?.includes('ndjson')) return response
      const ready = await response.arrayBuffer()
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(ready))
          window.pushFrame = frame => controller.enqueue(encoder.encode(JSON.stringify(frame) + '\n'))
          init.signal.addEventListener('abort', () => {
            window.pushFrame = undefined
            controller.close()
          }, { once: true })
        }
      }), { headers: response.headers })
    }
  }, root + '/threads/' + pin.id + '/live')
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const send = json => route.fulfill({ json })
    const scope = (other ? 'a' : 'b').repeat(43)
    const generation = (other ? 'c' : 'd').repeat(43)
    if (url.origin !== origin) return route.abort()
    if (!path.startsWith('/api/')) return route.fulfill(await assets(path))
    if (path === '/api/owner/status') return send({ sharedWorkspace: true, host: 'Mac', trusted: true, mode: 'desktop', generation })
    if (path === '/api/owner/devices') return send({ autoShared: true, devices: [] })
    if (path === '/api/shared/status') return send({ available: true })
    if (path === root + '/status') return send({ available: true, host: 'Mac', scope, generation })
    if ((path === imagePath || path === generatedPath) && session && other && url.searchParams.get('generation') === generation) {
      if (path === generatedPath) await imageReady
      return route.fulfill({ contentType: 'image/png', body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') })
    }
    if (req.headers()['x-owner-generation'] !== generation) return route.fulfill({ status: 409, json: {} })
    if (req.method() === 'POST' && path === root + '/threads/' + pin.id + '/read' && other && !unpinned) {
      const reply = req.postDataJSON()
      if (reply.itemId !== unreadReply?.itemId || reply.turnId !== unreadReply?.turnId) return send({ cleared: false })
      receipts.push(reply)
      unreadReply = undefined
      return send({ cleared: true })
    }
    if (req.method() === 'POST' && path === root + '/threads/' + pin.id && writable && other && !unpinned) {
      const body = req.postDataJSON()
      if (session && body.action !== 'pin') {
        sessionWrites.push(body)
        if (body.action === 'settings') {
          settings = { version: 'v2', model: body.model, reasoningEffort: body.effort }
          return send({ ...settings, effort: body.effort })
        }
        if (body.action === 'answer') approval = false
        if (body.action === 'interrupt') running = false
        if (body.action === 'steer') additions.push({ id: randomUUID(), kind: 'user', text: body.text, clientId: body.clientId })
        return send({ state: 'accepted' })
      }
      writes.push(body)
      if (body.action === 'rename') pin.title = body.name
      if (body.action === 'reorder') moved = body.beforeThreadId === null
      if (body.action === 'pin') unpinned = !body.pinned
      if (body.action === 'resume') {
        interrupted = false
        return send({ state: 'accepted' })
      }
      if (body.action === 'send') {
        running = true
        sentItem = { id: randomUUID(), kind: 'user', text: body.text, clientId: body.clientId }
        return send({ state: 'accepted', turnId: sentTurn })
      }
      return send({ state: 'confirmed', name: pin.title })
    }
    if (req.method() === 'GET') {
      if (path === root + '/threads') {
        const foreign = { ...pin, running, unreadReply, sharedPin: true, canPin: writable, sharedPinWritable: writable, sharedPinSession: session }
        const pins = !writable ? [foreign] : unpinned || omitted ? [own] : moved ? [own, foreign] : [foreign, own]
        return send({ canReorderPins: other && writable && !unpinned, threads: other ? [personal, ...pins] : [{ ...pin, canPin: true }] })
      }
      if (path === root + '/threads/' + personal.id) return send({
        settings: {}, requests: [], turns: [{ id: 'personal', status: 'completed', items: [{ id: 'text', kind: 'answer', text: '个人历史' }] }]
      })
      if (path === root + '/threads/' + personal.id + '/live') return send({})
      if (path === root + '/threads/' + pin.id + '/live' && session && other) {
        liveReads++
        return route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      }
      if (path === root + '/threads/' + pin.id && other && (unpinned || unavailable)) {
        return route.fulfill({ status: unpinned ? 404 : 503, json: { message: '单会话核验失败' } })
      }
      if (path === root + '/threads/' + pin.id) return send({
        unreadReply,
        sharedPinSession: session && other,
        sharedPin: other, sharedPinWritable: other && writable, fullAccess: other && writable,
        activeId: other && writable && running ? sentTurn : null,
        blocked: other && !session && running ? '请等待当前轮次完成。' : other && !writable ? '其他账号的置顶会话仅供查看。' : '', settings: session ? settings : {},
        requests: approval ? [{ id: approvalId, kind: 'approval', title: '测试审批', detail: '模拟操作' }] : [],
        turns: [{ id: turn, status: interrupted && !unreadReply ? 'interrupted' : 'completed', editItemId: 'user', items: [
          { id: 'user', kind: 'user', text: '请求内容', images: session && other
            ? [{ url: imagePath + '?generation=' + generation, alt: '共享图片' }] : [] },
          { id: 'answer', kind: 'answer', text: '置顶历史' }
        ] }, ...(echoVisible ? [{
          id: sentTurn, status: running ? 'inProgress' : 'completed',
          editItemId: sentItem?.id,
          items: running ? [sentItem, ...additions] : [sentItem, ...additions,
            { id: 'done', kind: 'answer', text: '本轮完成', automation: session && unreadReply?.itemId === 'done' },
            ...(showGenerated ? [{ id: 'generated', kind: 'answer', text: '',
              images: [{ url: generatedPath + '?generation=' + generation, alt: '生成结果' }] }] : [])]
        }] : [])]
      })
      if (!other && path.endsWith('/live')) return send({})
      if (path === root + '/models' || path === root + '/account') return send({ models, limits: [] })
    }
    errors.push(req.method() + ' ' + path)
    return route.fulfill({ status: 404, json: {} })
  })
  running = true
  await page.goto(origin)
  const row = page.locator('[data-group="已置顶"] [data-thread-id="' + pin.id + '"]')
  await row.getByText('其他账号 · 只读').waitFor()
  const spinner = row.locator('.pin-state.phone-spin')
  await spinner.waitFor()
  running = false
  await spinner.waitFor({ state: 'detached' })
  running = true
  await spinner.waitFor()
  running = false
  await spinner.waitFor({ state: 'detached' })
  await row.locator('.unread-dot').waitFor()
  await page.locator('[data-group="未读回复"]').getByText(pin.title).waitFor()
  await page.getByRole('button', { name: '切换设备', exact: true }).click()
  await page.getByRole('button', { name: '全部设备', exact: true }).click()
  const combined = page.getByRole('navigation', { name: '全部设备会话' })
  await combined.locator('[data-group="未读回复"]').getByText(pin.title).waitFor()
  await combined.getByText(personal.title, { exact: true }).click()
  await page.getByText('个人历史').waitFor()
  await page.setViewportSize({ width: 390, height: 840 })
  await page.locator('.phone-menu .reply-count').waitFor()
  assert.equal(await page.locator('.quick-trigger .reply-count').innerText(), '1')
  assert.equal(await page.locator('.reply-alert').count(), 0)
  await page.locator('.quick-trigger').click()
  await page.locator('.quick-row').getByText(pin.title, { exact: false }).waitFor()
  await page.getByRole('button', { name: '关闭常用会话' }).click()
  unreadReply = { turnId: turn, itemId: 'reading' }
  const pushReply = () => page.evaluate(data => navigator.serviceWorker.dispatchEvent(
    new MessageEvent('message', { origin: location.origin, data })), { type: 'reply-arrived', threadId: pin.id, ...unreadReply })
  await page.getByText('个人历史').hover()
  await page.mouse.wheel(0, 120)
  await page.locator('.phone-reading').waitFor()
  await pushReply()
  await page.locator('.phone-reading .reading-reply').waitFor()
  assert.equal(await page.locator('dialog[open], .reply-alert').count(), 0)
  await page.locator('.reading-reply').waitFor({ state: 'detached' })
  await page.locator('.phone-reading').waitFor()
  await page.getByText('个人历史').click()
  await page.locator('.quick-trigger .reply-count').waitFor()
  unreadReply = { turnId: turn, itemId: 'answer' }
  await pushReply()
  await page.locator('.reply-alert').getByText('新回复 · ' + pin.title).click()
  await page.getByText('置顶历史').waitFor()
  await page.locator('.reply-count').waitFor({ state: 'detached' })
  assert.deepEqual(receipts, [{ turnId: turn, itemId: 'answer' }])
  await page.setViewportSize({ width: 1250, height: 820 })
  await row.locator('.unread-dot').waitFor({ state: 'detached' })
  await combined.getByText(personal.title, { exact: true }).click()
  await page.getByText('个人历史').waitFor()
  await page.evaluate(destination => { location.hash = 'notice=' + destination },
    ['a'.repeat(43), pin.id, 'reply', turn, 'answer', Date.now()].join('/'))
  await page.getByText('置顶历史').waitFor()
  assert.equal(await page.getByRole('dialog', { name: '通知待办' }).count(), 0)
  await page.getByText('其他账号的置顶会话仅供查看。').waitFor()
  running = true
  await spinner.waitFor({ timeout: 20000 })
  running = false
  await spinner.waitFor({ state: 'detached', timeout: 20000 })
  assert.equal(await page.locator('.phone-composer, .pin-button, .phone-folder').count(), 0)
  // A system notification targets the local workspace. Return to the combined list.
  await page.getByRole('button', { name: '切换设备', exact: true }).click()
  await page.getByRole('button', { name: '全部设备', exact: true }).click()
  await combined.getByText(personal.title, { exact: true }).waitFor()
  writable = true
  const refresh = page.getByRole('button', { name: '重新同步会话' })
  await refresh.click()
  await page.getByPlaceholder('给 Codex 发消息…', { exact: true }).waitFor()
  assert.equal(await page.getByText(/使用当前登录的 Codex 连接/).count(), 0)
  await page.getByText('完整访问', { exact: true }).waitFor()
  assert.equal(await page.locator('.phone-model-options, .phone-composer input[type=file]').count(), 0)
  const move = async label => {
    await row.locator('.pin-menu').click()
    await page.getByRole('button', { name: label, exact: true }).click()
  }
  await page.getByRole('button', { name: '恢复执行' }).click()
  await page.getByRole('button', { name: '发送消息', exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 840 })
  await page.getByRole('button', { name: '最近会话', exact: true }).click()
  await move('下移一位')
  await combined.locator('[data-group="已置顶"] .pinned-row .phone-thread').first().getByText(own.title).waitFor()
  await move('上移一位')
  await combined.locator('[data-group="已置顶"] .pinned-row .phone-thread').first().getByText(pin.title).waitFor()
  await page.setViewportSize({ width: 1250, height: 820 })
  await page.getByRole('button', { name: '重命名会话' }).click()
  await page.getByRole('textbox', { name: '重命名会话' }).fill('跨账号改名')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await row.locator('.phone-thread').getByText('跨账号改名').waitFor()
  await page.getByLabel('会话草稿').fill('接着做')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await page.getByText('请等待当前轮次完成。').waitFor()
  const pending = page.getByText('已受理，等待会话显示', { exact: true })
  await pending.waitFor()
  assert.ok(sentItem.clientId)
  assert.equal(await page.locator('.phone-local .phone-echo').innerText(), '接着做')
  // Let normal polling pick up the delayed user item, without a manual refresh.
  echoVisible = true
  await page.locator('[data-message="' + sentItem.id + '"]').waitFor()
  assert.equal(await pending.count(), 0)
  assert.equal(await page.locator('.phone-local').count(), 0)
  const bubbles = page.locator('.phone-user-bubble').filter({ hasText: '接着做' })
  assert.equal(await bubbles.count(), 1)
  await page.getByLabel('会话草稿').fill('下一轮')
  assert.equal(await page.locator('.phone-stop, .rename').count(), 0)
  assert.equal(await page.locator('.phone-send').isDisabled(), true)
  running = false
  await page.getByText('本轮完成', { exact: true }).waitFor()
  await page.locator('.phone-send:enabled').waitFor()
  assert.equal(await bubbles.count(), 1)
  assert.equal(await pending.count(), 0)
  assert.equal(writes.filter(body => body.action === 'send' || body.action === 'steer').length, 1)
  // An explicit session grant unlocks the same controls as a normal conversation.
  session = true
  await page.getByLabel('会话草稿').fill('')
  await refresh.click()
  await page.getByRole('button', { name: '添加附件' }).waitFor()
  await page.getByAltText('共享图片').evaluate(image => image.decode())
  showGenerated = true
  unreadReply = { turnId: sentTurn, itemId: 'generated' }
  const readImage = page.waitForResponse(res => res.url().endsWith('/threads/' + pin.id + '/read'))
  await pushReply()
  const generated = page.getByAltText('生成结果')
  await generated.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(receipts.length, 1, 'a visible placeholder is not a read receipt')
  releaseImage()
  await generated.evaluate(image => image.decode())
  await readImage
  assert.deepEqual(receipts[1], { turnId: sentTurn, itemId: 'generated' })
  showGenerated = false
  unreadReply = { turnId: sentTurn, itemId: 'done' }
  const readAutomation = page.waitForResponse(res => res.url().endsWith('/threads/' + pin.id + '/read'))
  await pushReply()
  await page.getByText('本轮完成', { exact: true }).scrollIntoViewIfNeeded()
  await readAutomation
  assert.deepEqual(receipts[2], { turnId: sentTurn, itemId: 'done' })
  await page.getByRole('button', { name: '复制会话为 Markdown' }).waitFor()
  await page.getByRole('button', { name: '编辑消息', exact: true }).click()
  assert.equal(await page.getByLabel('编辑消息正文').inputValue(), '接着做')
  await page.locator('.editor').getByText('取消', { exact: true }).click()
  await page.getByLabel('附件文件').setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture') })
  await page.getByRole('button', { name: '移除 sample.txt' }).click()
  await page.locator('.model-trigger').click()
  await page.locator('.picker-option').getByText('second').click()
  await page.getByRole('button', { name: '模型，second' }).waitFor()
  assert.ok(liveReads > 0)
  running = approval = true
  await refresh.click()
  await page.getByRole('button', { name: '批准', exact: true }).click()
  await page.waitForFunction(() => !!window.pushFrame)
  // Neither chunk is present in the history fixture.
  const frame = { type: 'delta', turn: sentTurn, item: 'partial', kind: 'answer', offset: 0, text: '正在整理' }
  await page.evaluate(frame => window.pushFrame(frame), frame)
  const partial = page.locator('.phone-streaming[data-message="partial"]')
  await partial.getByText('正在整理', { exact: true }).waitFor()
  await page.evaluate(frame => window.pushFrame(frame), { ...frame, offset: frame.text.length, text: '共享资料' })
  await partial.getByText('正在整理共享资料', { exact: true }).waitFor()
  await page.getByLabel('会话草稿').fill('补充要求')
  await page.getByRole('button', { name: '追加给当前轮次' }).click()
  await page.locator('[data-message] .phone-user-bubble').getByText('补充要求').waitFor()
  await page.getByRole('button', { name: '停止当前轮次' }).click()
  await page.getByText('本轮完成', { exact: true }).waitFor()
  assert.deepEqual(sessionWrites.map(body => body.action), ['settings', 'answer', 'steer', 'interrupt'])
  assert.equal(sessionWrites[0].model, 'second')
  assert.equal(sessionWrites[1].requestId, approvalId)
  assert.equal(sessionWrites[2].text, '补充要求')
  assert.ok(sessionWrites.every(body => body.expectedTurnId === sentTurn))
  // An incomplete list cannot revoke a deep pin. Suspend until a fresh
  // per-thread response is available, then stay connected across refreshes.
  omitted = unavailable = true
  await refresh.click()
  await row.waitFor({ state: 'detached' })
  await page.getByText('单会话核验失败').waitFor()
  assert.equal(await page.getByText('置顶历史').count(), 0)
  assert.equal(await page.locator('.phone-composer').count(), 0)
  assert.equal(await page.evaluate(() => !!window.pushFrame), false)
  unavailable = false
  await refresh.click()
  await page.getByText('置顶历史').waitFor()
  await page.waitForFunction(() => !!window.pushFrame)
  const beforeRepeat = liveReads
  await refresh.click()
  await page.locator('.model-trigger:enabled').waitFor()
  assert.equal(liveReads, beforeRepeat)
  assert.equal(await page.evaluate(() => !!window.pushFrame), true)
  // A removal from another client must retire both the conversation and stream.
  unpinned = true
  await page.getByRole('button', { name: '刷新会话', exact: true }).click()
  await refresh.waitFor({ state: 'detached' })
  assert.equal(await page.getByText('置顶历史').count(), 0)
  assert.equal(await page.evaluate(() => !!window.pushFrame), false)
  assert.equal(await partial.count(), 0)
  unpinned = omitted = false
  await page.getByRole('button', { name: '刷新会话', exact: true }).click()
  await row.locator('.phone-thread').click()
  await page.getByText('置顶历史').waitFor()
  await move('取消置顶')
  await row.waitFor({ state: 'detached' })
  assert.equal(await page.getByText('置顶历史').count(), 0)
  assert.deepEqual(writes, [
    { action: 'resume', clientId: writes[0].clientId, expectedTurnId: turn },
    { action: 'reorder', beforeThreadId: null }, { action: 'reorder', beforeThreadId: own.id },
    { action: 'rename', name: '跨账号改名' },
    { action: 'send', text: '接着做', clientId: writes[4].clientId, expectedTurnId: turn, turnId: null },
    { action: 'pin', pinned: false }
  ])
  other = false
  await row.locator('.pin-button').waitFor({ state: 'attached' })
  assert.equal(await page.getByText(personal.title).count(), 0)
  assert.equal(await page.getByText('置顶历史').count(), 0)
  await row.locator('.phone-thread').click()
  await page.locator('.phone-composer').waitFor()
  await page.getByText('置顶历史').waitFor()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
