// After npm run build. All workspace calls are served by this fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const browser = await chromium.launch({ channel: 'chrome' })
const assets = createWebAssets({ dist: resolve(process.env.PIN_TEST_DIST || 'dist'), windows: false })
const origin = 'https://mac.example.ts.net:10443'
const errors = []
async function exercise(touch) {
  const page = await browser.newPage(touch ? devices['Pixel 7'] : { viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  const row = { id: randomUUID(), title: '排查接管失败原因', project: 'tailagent', pinned: true, canPin: true, updatedAt: 100 }
  const local = { ...row, id: randomUUID(), title: '其他置顶', canPin: false }
  const rows = [row, local]
  const writes = []
  let stale = false
  const projects = [{key:'a'.repeat(22), name:'示例项目'}]
  const projectCalls = []
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const respond = json => route.fulfill({ json })
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (!path.startsWith('/api/')) return route.fulfill(await assets(path))
    if (path === '/api/shared/workspace/projects/remove') {
      const body = req.postDataJSON()
      projectCalls.push(body)
      if (!body.confirmation) return respond({name:'示例项目',roots:['/sample/demo'],confirmation:'token'})
      projects.length = 0
      return respond({removed:true})
    }
    if (req.method() === 'POST') {
      writes.push([path, req.postDataJSON()])
      stale = writes.length === 1
      row.pinned = req.postDataJSON().pinned
      return respond({ state: 'confirmed', pinned: row.pinned })
    }
    if (path === '/api/owner/status') return respond({ sharedWorkspace: true, host: 'Mac', mode: 'desktop', trusted: true, generation: 'g'.repeat(43) })
    if (path === '/api/owner/devices') return respond({ autoShared: true, devices: [] })
    if (path === '/api/shared/status') return respond({ available: true })
    if (path === '/api/shared/workspace/status') return respond({ host: 'Mac', available: true, scope: 'x'.repeat(43), generation: 'a'.repeat(43) })
    if (path === '/api/shared/workspace/threads') {
      if (stale) {
        stale = false
        return respond({ threads: [{ ...row, pinned: true }, local], projects })
      }
      return respond({ threads: rows, projects })
    }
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
  await page.getByText('已取消置顶。', { exact: true }).waitFor()
  await page.locator('[data-group="最近会话"]').getByText(row.title).waitFor()
  if (!touch) {
    const fresh = { ...row, id: randomUUID(), title: '刚创建', createdAt: Math.floor(Date.now()/1000), pinned: false }
    rows.push(fresh)
    await page.getByRole('button', {name:'刷新会话'}).click()
    const recent = page.locator('[data-group="最近会话"]').getByText(fresh.title)
    await recent.waitFor()
    fresh.pinned = true
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    const nativePin = page.locator('[data-group="已置顶"] .phone-thread').getByText(fresh.title)
    await nativePin.waitFor({timeout:3000})
    fresh.pinned = false
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await recent.waitFor({timeout:3000})
    await nativePin.waitFor({state:'detached'})
  }
  assert.deepEqual(writes, [['/api/shared/workspace/threads/' + row.id, { action: 'pin', pinned: false }]])
  if (!touch) {
    row.running = true
    await page.reload()
    const active = page.locator('[data-group="最近会话"] [data-thread-id="' + row.id + '"]')
    await active.locator('.phone-running').waitFor()
    assert.equal(await page.locator('[data-group="处理中"]').count(), 0)
    const toggle = active.getByRole('button', { name: '置顶：' + row.title })
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({colorScheme})
      await page.mouse.move(600, 600)
      assert.equal(await toggle.evaluate(el => getComputedStyle(el).opacity), '0')
      const title = active.locator('strong')
      const before = await title.boundingBox()
      await title.hover()
      assert.equal(await toggle.evaluate(el => getComputedStyle(el).opacity), '1')
      assert.deepEqual(await title.boundingBox(), before)
    }
    await toggle.click()
    await pin.locator('.pin-state').waitFor()
    assert.equal(writes.at(-1)[1].pinned, true)
  }
  if (touch) {
    row.running = true
    await page.reload()
    const running = page.locator('[data-group="处理中"] .phone-thread').getByText(row.title)
    await running.waitFor()
    const session = await page.context().newCDPSession(page)
    const touchAt = async (type, dy = 0) => {
      const box = await running.boundingBox()
      await session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] :
        [{ x: box.x + 15, y: box.y + box.height / 2 + dy }] })
    }
    await touchAt('touchStart')
    await touchAt('touchMove', 35)
    await page.waitForTimeout(600)
    await touchAt('touchEnd')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    for (const desired of [true, false, true]) {
      await touchAt('touchStart')
      const menu = page.locator('dialog[open]')
      await menu.waitFor()
      await touchAt('touchEnd')
      await menu.getByRole('button', { name: desired ? '置顶会话' : '取消置顶', exact: true }).tap()
      await pin.waitFor({state: desired ? 'visible' : 'detached'})
      await running.waitFor()
      assert.equal(writes.at(-1)[1].pinned, desired)
    }
    assert.equal(writes.length, 4)
    row.running = false
    await page.reload()
    await pin.waitFor()
    assert.equal(await running.count(), 0)
    const trigger = page.getByRole('button', {name:'项目菜单：示例项目'})
    await trigger.tap()
    await page.getByRole('menuitem',{name:'移除项目'}).tap()
    const dialog = page.getByRole('dialog',{name:'移除项目确认'})
    await dialog.getByText('/sample/demo').waitFor()
    await dialog.getByRole('button',{name:'确认移除'}).tap()
    await trigger.waitFor({state:'detached'})
    assert.deepEqual(projectCalls,[{key:'a'.repeat(22)},{key:'a'.repeat(22),confirmation:'token'}])
  }
  await page.close()
}
try {
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors, [])
  console.log('Pinned row desktop and touch interactions passed')
} finally { await browser.close() }
