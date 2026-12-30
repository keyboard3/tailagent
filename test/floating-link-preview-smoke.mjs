// Run after npm run build. Both the conversation and preview are served locally.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from 'playwright'
import { mobileServer } from '../src/http.mjs'

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

const records = await mkdtemp(join(tmpdir(), 'tailagent-preview-'))
const preview = createServer((req, res) => {
  if (req.url === '/module.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' })
    res.end('document.querySelector("h1").textContent = "预览已加载"')
    return
  }
  if (req.url === '/') assert.equal(req.headers.referer, undefined)
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end('<!doctype html><h1>预览启动中</h1><script type="module" src="/module.js"></script>')
})
const previewUrl = await listen(preview)
const rows = ['预览会话', '第二个会话'].map(title => ({ id: randomUUID(), title, project: '/mock', updatedAt: Date.now() / 1000 }))
const history = [{ id: randomUUID(), status: 'completed', items: [{ id: 'answer', kind: 'answer',
  text: `[预览项目](${previewUrl}/)` }] }]
let phoneWorkspace = false
const liveStreams = new Set()
const server = mobileServer({
  list: async () => ({ threads: rows, nextCursor: null }),
  projects: async () => ({ projects: [] }),
  replies: async () => ({ now: Date.now(), replies: [] }),
  models: async () => ({ models: [] }),
  history: async id => ({ turns: id === rows[0].id ? history : [], writable: true, reason: '', nextCursor: null }),
}, { records, interval: 100, owner: {
  legacy() {},
  async request(path, body, { stream }) {
    if (path === '/status') return { mode: phoneWorkspace ? 'phone' : 'desktop', local: true, trusted: true,
      generation: 'preview-fixture', scope: 'p'.repeat(43), paired: true }
    if (path === '/threads') return { threads: rows, nextCursor: null }
    if (path === '/projects') return { projects: [] }
    if (path === '/models') return { models: [] }
    if (path === '/account') return { limits: [] }
    if (stream) {
      stream.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      stream.write('{"type":"ready"}\n')
      liveStreams.add(stream)
      stream.once('close', () => liveStreams.delete(stream))
      return
    }
    const row = rows.find(({ id }) => path === `/threads/${id}`)
    if (row && body?.action === 'send') {
      history.push({ id: randomUUID(), status: 'completed', items: [{ id: 'user', kind: 'user',
        text: body.text, clientId: body.clientId }] })
      for (const stream of liveStreams) stream.write('{"type":"sync"}\n')
      return { state: 'accepted' }
    }
    if (row) return { turns: row === rows[0] ? history : [], activeId: null, requests: [], settings: {} }
    return {}
  },
} })
const origin = await listen(server)
let browser

async function drag(page, cdp, handle, dx, dy) {
  const box = await handle.boundingBox()
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  if (cdp) {
    for (const [type, touchPoints] of [['touchStart', [{ x, y }]],
      ['touchMove', [{ x: x + dx, y: y + dy }]], ['touchEnd', []]]) {
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
    }
  } else {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 4 })
    await page.mouse.up()
  }
}

try {
  browser = await chromium.launch({ channel: 'chrome' })
  for (const mobile of [false, true]) {
    phoneWorkspace = mobile
    const page = await browser.newPage(mobile ? devices['Pixel 7'] : { viewport: { width: 1260, height: 850 } })
    const cdp = mobile && await page.context().newCDPSession(page)
    page.setDefaultTimeout(6000)
    const errors = []
    page.on('pageerror', error => errors.push(error))
    page.on('console', msg => {
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource:')) errors.push(msg.text())
    })
    const response = await page.goto(mobile ? origin : `${origin}/#reply=${rows[0].id}`)
    const csp = response.headers()['content-security-policy']
    assert.match(csp, /frame-src https: http:/)
    assert.match(csp, /frame-ancestors 'none'/)
    if (mobile) await page.locator('.phone-thread').filter({ hasText: rows[0].title }).click()
    const link = page.getByRole('link', { name: '预览项目' })
    await link.scrollIntoViewIfNeeded()
    const menu = page.getByRole('button', { name: '浮窗显示' })
    const direct = page.getByRole('button', { name: '浮窗', exact: true })
    if (mobile) await direct.tap()
    else await direct.click()
    await page.frameLocator('.floating-link-window iframe').getByText('预览已加载').waitFor()
    await page.getByRole('button', { name: '关闭浮窗' }).click()
    await page.locator('.floating-link-window').waitFor({ state: 'detached' })
    if (cdp) {
      const { x, y, width, height } = await link.boundingBox()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart',
        touchPoints: [{ x: Math.round(x + width / 2), y: Math.round(y + height / 2) }] })
      await menu.waitFor()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      assert.equal(page.context().pages().length, 1)
      await menu.tap()
    } else {
      await link.press('Shift+F10')
      await menu.press('Escape')
      await menu.waitFor({ state: 'detached' })
      await link.click({ button: 'right' })
      await menu.click()
    }
    const panel = page.getByRole('region', { name: '网页浮窗' })
    const frame = panel.frameLocator('iframe')
    await frame.getByRole('heading', { name: '预览已加载' }).waitFor()
    const original = await panel.boundingBox()
    await drag(page, cdp, panel.getByRole('button', { name: /移动浮窗/ }), -38, 46)
    const moved = await panel.boundingBox()
    assert.ok(moved.x < original.x && moved.y > original.y)
    await drag(page, cdp, panel.getByRole('button', { name: /调整浮窗大小/ }), 18, 28)
    const resized = await panel.boundingBox()
    assert.ok(resized.width > moved.width && resized.height > moved.height)
    const refresh = page.waitForRequest(req => req.url() === `${previewUrl}/` && req.isNavigationRequest())
    await panel.getByRole('button', { name: '刷新预览' }).click()
    await refresh
    await frame.getByRole('heading', { name: '预览已加载' }).waitFor()
    const external = panel.getByRole('link', { name: '在新标签页打开' })
    assert.equal(await external.getAttribute('href'), `${previewUrl}/`)
    assert.equal(await external.getAttribute('target'), '_blank')

    if (mobile) {
      const draft = page.getByRole('textbox', { name: '会话草稿' })
      const followup = '继续开发手机版'
      await draft.fill(followup)
      await draft.press('Control+Enter')
      await page.getByText(followup, { exact: true }).waitFor()
      assert.ok(history.some(turn => turn.items.some(item => item.text === followup)))
      assert.deepEqual(await panel.boundingBox(), resized)
      await frame.getByRole('heading', { name: '预览已加载' }).waitFor()
      const drawer = page.locator('.phone-header .phone-menu')
      await drawer.evaluate(el => el.click())
      await panel.waitFor({ state: 'hidden' })
      const second = page.locator('.phone-thread').filter({ hasText: rows[1].title })
      await second.evaluate(el => el.click())
      await page.getByRole('main', { name: rows[1].title }).waitFor()
    } else {
      await panel.getByRole('button', { name: '关闭浮窗' }).click()
    }
    await panel.waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log('PASS desktop and touch floating link preview')
} finally {
  await browser?.close()
  for (const listener of [server, preview]) { listener.close(); listener.closeAllConnections() }
  await rm(records, { recursive: true, force: true })
}
