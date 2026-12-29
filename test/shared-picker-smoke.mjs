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
  const turn = { id: randomUUID(), status: 'inProgress', items: [] }
  const settings = { model: 'a', reasoningEffort: 'medium', version: 'v1' }
  const models = ['a','b'].map(id => ({ id, displayName: id.toUpperCase(), efforts: ['medium','high'] }))
  const page = await browser.newPage(touch ? { ...devices['iPhone 15 Pro'], viewport: { width: 402, height: 874 } } : { viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  const row = { id: randomUUID(), title: '排查接管失败原因', project: 'tailagent', pinned: true, canPin: true, updatedAt: 100 }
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
      const { model, effort } = req.postDataJSON()
      Object.assign(settings, { model, reasoningEffort: effort, version: 'v' + (writes.length + 1) })
      return respond({ state: 'confirmed' })
    }
    if (path === '/api/owner/status') return respond({ sharedWorkspace: true, host: 'Mac', mode: 'desktop', trusted: true, generation: 'g'.repeat(43) })
    if (path === '/api/owner/devices') return respond({ autoShared: true, devices: [] })
    if (path === '/api/shared/status') return respond({ available: true })
    if (path === '/api/shared/workspace/status') return respond({ host: 'Mac', available: true, scope: 'x'.repeat(43), generation: 'a'.repeat(43) })
    if (path === '/api/shared/workspace/threads') return respond({ threads: [row] })
    if (path.endsWith('/' + row.id)) return respond({ worktree: { name: 'site', branch: 'codex/long-feature-name' }, turns: [turn], requests: [], settings,
      activeId: turn.status === 'inProgress' ? turn.id : null, blocked: '' })
    return respond({ models, limits: [], projects: [] })
  })
  await page.goto(origin)
  if (touch && !await page.locator('.phone-thread').first().isVisible()) {
    const menu = page.getByRole('button', { name: /打开会话列表|打开侧边栏/ }).first()
    if (await menu.isVisible()) await menu.click()
  }
  await page.locator('[data-thread-id="' + row.id + '"] .phone-thread').first().click()
  const button = name => page.getByRole('button', { name, exact: true })
  const select = async (name, option) => {
    await button(name).click()
    await page.locator('dialog[open] .picker-options button').filter({ hasText: option }).first().click()
  }
  if (touch) {
    const draft = page.getByRole('textbox', { name: '会话草稿' })
    await draft.tap()
    await draft.fill('保留草稿')
    // Safari can pan after the keyboard has already resized the visual viewport.
    for (const [height, offsetTop, event] of [[435, 0, 'resize'], [435, 439, 'scroll'], [396, 430, 'resize'], [874, 0, 'resize']]) {
      await page.evaluate(({ height, offsetTop, event }) => {
        Object.defineProperties(window.visualViewport, {
          height: { configurable: true, value: height },
          offsetTop: { configurable: true, value: offsetTop }
        })
        window.visualViewport.dispatchEvent(new Event(event))
      }, { height, offsetTop, event })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      for (const el of [draft, page.locator('.phone-top'), page.locator('.phone-send')]) {
        const box = await el.boundingBox()
        assert.ok(box && box.y >= offsetTop - 1 && box.y + box.height <= offsetTop + height + 1,
          JSON.stringify({ height, offsetTop, box }))
      }
      assert.equal(await draft.inputValue(), '保留草稿')
    }
    await draft.fill('')
  }
  const tree = button('工作树 site，分支 codex/long-feature-name')
  await tree.click()
  await page.locator('#thread-worktree:popover-open').waitFor()
  assert.ok((await page.locator('#thread-worktree').innerText()).includes('codex/long-feature-name'))
  await tree.click()
  await select('模型，A', 'B')
  await select('思考强度，中思考', '高思考')
  await button('取消预选').click()
  await select('模型，A', 'B')
  await select('思考强度，中思考', '高思考')
  assert.deepEqual(writes, [])
  turn.status = 'completed'
  await button('发送消息').waitFor()
  await button('模型，B').waitFor()
  assert.deepEqual(writes, [])
  await button('取消预选').click()
  await select('模型，A', 'B')
  await select('思考强度，中思考', '高思考')
  await select('思考强度，高思考', '中思考')
  await select('模型，B', 'A')
  await button('模型，A').waitFor()
  assert.deepEqual(writes.map(([, body]) => body), [['b','medium'],['b','high'],['b','medium'],['a','medium']].map(([model, effort], i) =>
    ({ action: 'settings', expectedTurnId: turn.id, model, effort, version: 'v' + (i + 1) })))
  assert.deepEqual(errors, [])
}
try {
  await Promise.all([exercise(false), exercise(true)])
  console.log('Shared model and effort selection passed')
} finally { await browser.close() }
