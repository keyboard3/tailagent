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
    const openPreview = page.getByRole('menuitem', { name: '浮窗打开' })
    async function hold(dx, dy) {
      return link.evaluate(async (el, [dx, dy]) => {
        const point = (x, y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y })
        const send = (type, touches) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches }))
        send('touchstart', [point(50, 100)])
        send('touchmove', [point(51, 100)])
        send('touchmove', [point(50 + dx, 100 + dy)])
        await new Promise(resolve => setTimeout(resolve, 550))
        return send('touchend', [])
      }, [dx, dy])
    }
    const reader = page.getByRole('article', { name: '网页正文' })
    const endpoint = origin + '/api/reader?*'
    await page.route(endpoint, route => {
      if (route.request().headers()['x-reader-image'] === '1') {
        assert.equal(new URL(route.request().url()).searchParams.get('url'), 'https://example.org/docs/test.gif')
        return route.fulfill({contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')})
      }
      return route.fulfill({json: {
      url: 'https://example.org/docs/start',
      html: '<nav>排除导航</nav><main><h1>文档标题</h1><img src="test.gif" onload="throw Error()"><p>正文<a href="./more">更多</a></p><script>throw Error()</script><a href="javascript:alert(1)">危险</a><pre>code</pre></main>'
      }})
    })
    if (mobile) {
      assert.equal(await hold(8, 8), true)
      assert.equal(await openPreview.isVisible(), false)
      assert.equal(await hold(6, 8), false)
      await openPreview.tap()
    } else {
      await link.click({ button: 'right' })
      await openPreview.click()
    }
    await reader.getByText('文档标题').waitFor()
    await reader.locator('img[src^="blob:"]').evaluate(img => img.decode())
    assert.equal(await reader.locator('[onload]').count(), 0)
    // Chrome reports the fixture's handler during inert template parsing.
    if (String(errors[0]).startsWith('Executing inline event handler violates')) errors.shift()
    assert.equal(await reader.locator('a').count(), 1)
    assert.equal(await reader.locator('a').getAttribute('href'), 'https://example.org/docs/more')
    assert.equal(await reader.locator('script,nav').count(), 0)
    await page.unroute(endpoint)
    const refreshReader = page.getByRole('button', { name: '刷新预览' })
    if (process.env.TEST_MDN) {
      for (const [path, title] of [
        ['HTTP/Reference/Headers/X-Frame-Options', 'X-Frame-Options'],
        ['HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors', 'frame-ancestors'],
        ['Progressive_web_apps/Manifest/Reference/display', 'display']
      ]) {
        const url = 'https://developer.mozilla.org/en-US/docs/Web/' + path
        await page.route(endpoint, route => route.continue({url: origin + '/api/reader?url=' + encodeURIComponent(url)}), {times: 1})
        const started = Date.now()
        await refreshReader.click()
        await reader.locator('h1').filter({hasText: title}).waitFor({timeout: 20000})
        const first = Date.now() - started
        assert.ok((await reader.innerText()).length > 500)
        assert.ok(await reader.locator('pre').count())
        assert.ok(await reader.locator('a[href^="https://"]').count())
        await page.getByRole('button', { name: '关闭浮窗' }).click()
        const reopened = Date.now()
        await link.click({ button: 'right' })
        await openPreview.click()
        await reader.locator('h1').filter({hasText: title}).waitFor()
        console.log('PASS MDN', mobile ? 'touch' : 'desktop', title, first, Date.now() - reopened)
      }
    }
    await refreshReader.click()
    await page.getByText(/无法读取公开正文/).waitFor()
    await page.getByRole('button', { name: '原网页' }).click()
    await page.frameLocator('.floating-link-window iframe').getByText('预览已加载').waitFor()
    await page.getByRole('button', { name: '关闭浮窗' }).click()
    await page.locator('.floating-link-window').waitFor({ state: 'detached' })
    assert.ok(await link.evaluate(el => el === document.activeElement))
    // Check cancellation without opening an OS menu in the test runner.
    assert.equal(await link.evaluate(el => el.dispatchEvent(
      new PointerEvent('contextmenu', { bubbles: true, cancelable: true })
    )), false)
    if (mobile) await openPreview.tap()
    else await openPreview.press('Enter')
    const panel = page.getByRole('region', { name: '网页浮窗' })
    const frame = panel.frameLocator('iframe')
    await panel.getByRole('button', { name: '原网页' }).click()
    assert.equal(await panel.locator('iframe').getAttribute('sandbox'), null)
    assert.equal(await panel.locator('iframe').getAttribute('referrerpolicy'), null)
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
      // Reveal the composer if reading mode hid it while the preview was open.
      await page.locator('.phone-timeline').dispatchEvent('click')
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
