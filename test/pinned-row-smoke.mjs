// After npm run build. All workspace calls are served by this fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const browser = await chromium.launch({ channel: 'chrome' })
const assets = createWebAssets({ dist: resolve('dist'), windows: false })
const origin = 'https://mac.example.ts.net:10443'
const errors = []
async function exercise(touch) {
  const page = await browser.newPage(touch ? devices['Pixel 7'] : { viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  const row = { id: randomUUID(), title: '排查接管失败原因', project: 'tailagent', pinned: true, canPin: true, updatedAt: 100 }
  const local = { ...row, id: randomUUID(), title: '浏览器置顶', canPin: false }
  const rows = [row, local]
  const writes = []
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const respond = json => route.fulfill({ json })
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) return route.fulfill(await assets(path))
    if (req.method() === 'POST') {
      writes.push([path, req.postDataJSON()])
      row.pinned = false
      return respond({ state: 'confirmed' })
    }
    if (path === '/api/owner/status') return respond({ sharedWorkspace: true, host: 'Mac', mode: 'desktop', trusted: true, generation: 'g'.repeat(43) })
    if (path === '/api/owner/devices') return respond({ autoShared: true, devices: [] })
    if (path === '/api/shared/status') return respond({ available: true })
    if (path === '/api/shared/workspace/status') return respond({ host: 'Mac', available: true, scope: 'x'.repeat(43), generation: 'a'.repeat(43) })
    if (path === '/api/shared/workspace/threads') return respond({ threads: rows })
    if (path.startsWith('/api/shared/workspace/threads/')) errors.push('Unexpected thread selection: ' + path)
    return respond({ models: [], limits: [], projects: [] })
  })
  await page.goto(origin)
  const pin = page.locator('[data-group="已置顶"] [data-thread-id="' + row.id + '"]')
  const thread = pin.locator('.phone-thread')
  const unpin = pin.getByRole('button', { name: '取消置顶：' + row.title })
  await thread.waitFor().catch(async error => { console.log(errors, (await page.locator('body').innerText()).slice(0,400)); throw error })
  assert.equal(await thread.innerText(), row.title)
  const opacity = () => unpin.evaluate(el => getComputedStyle(el).opacity)
  assert.equal(await opacity(), '0')
  if (touch) {
    const session = await page.context().newCDPSession(page)
    const { x, y } = await thread.boundingBox()
    const down = () => session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 35, y: y + 18 }] })
    const up = () => session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const menu = page.getByRole('dialog', { name: '置顶会话操作' })
    await down()
    await menu.waitFor()
    await up()
    await menu.getByRole('button', { name: '取消', exact: true }).tap()
    assert.equal(writes.length, 0)
    await down()
    await menu.waitFor()
    await up()
    await menu.getByRole('button', { name: '取消置顶' }).tap()
  } else {
    await thread.hover()
    assert.equal(await opacity(), '1')
    await page.mouse.move(600, 600)
    assert.equal(await opacity(), '0')
    await thread.focus()
    await page.keyboard.press('Tab')
    assert.ok(await unpin.evaluate(el => el === document.activeElement))
    assert.equal(await opacity(), '1')
    await page.keyboard.press('Enter')
  }
  await pin.waitFor({ state: 'detached' })
  await page.locator('[data-group="最近会话"]').getByText(row.title).waitFor()
  if (!touch) {
    const fresh = { ...row, id: randomUUID(), title: '刚创建', createdAt: Math.floor(Date.now()/1000), pinned: false }
    rows.push(fresh)
    await page.getByRole('button', {name:'刷新会话'}).click()
    const first = page.locator('[data-group="已置顶"] .pinned-row').first()
    await first.locator('.phone-thread').getByText(fresh.title).waitFor()
    await first.hover()
    await first.getByRole('button', {name:'取消置顶：' + fresh.title}).click()
    await page.reload()
    await page.locator('[data-group="最近会话"]').getByText(fresh.title).waitFor()
    const localRow = page.locator('[data-group="已置顶"] [data-thread-id="' + local.id + '"]')
    await localRow.hover()
    await localRow.getByRole('button', { name: '取消置顶：' + local.title }).click()
    await localRow.waitFor({ state: 'detached' })
  }
  assert.deepEqual(writes, [['/api/shared/workspace/threads/' + row.id, { action: 'pin', pinned: false }]])
  await page.close()
}
try {
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors, [])
  console.log('Pinned row desktop and touch interactions passed')
} finally { await browser.close() }
