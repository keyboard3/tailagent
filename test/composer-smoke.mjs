// Run after npm run build. Hold POST or omit the new history item to exercise both waiting phases.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.invalid'
const asset = createWebAssets({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), windows: true })
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []
const rejection = '模拟发送失败'

const rightEdges = new Map()
async function scene(action, width, outcome) {
  const mobile = !width
  const creating = action === 'create'
  const profile = mobile ? devices['Pixel 7'] : { viewport: { width, height: 850 } }
  const page = await browser.newPage({ ...profile, deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  page.on('pageerror', error => errors.push(error))
  const project = { key: 'p'.repeat(22), name: '模拟项目', parent: '工作区', source: 'fixture' }
  const row = { id: randomUUID(), title: '已有会话', project: project.name, projectKey: project.key, updatedAt: Date.now() / 1000 }
  const threads = action === 'project-list' ? Array.from({ length: 8 }, (_, index) => ({
    ...row, id: randomUUID(), title: '项目会话 ' + (index + 1), updatedAt: row.updatedAt - index,
  })) : [row]
  const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43), paired: true, trusted: true }
  const activeId = action === 'steer' ? randomUUID() : null
  const turns = [{ id: activeId || randomUUID(), status: activeId ? 'inProgress' : 'completed', items: [] }]
  const calls = []
  let received
  const posted = new Promise(resolve => { received = resolve })
  let release
  const response = new Promise(resolve => { release = resolve })
  const path = '/threads/' + row.id
  await page.route('**/*', async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      if (!url.pathname.startsWith('/api/owner/')) return await route.fulfill(await asset(url.pathname))
      const endpoint = url.pathname.slice('/api/owner'.length)
      if (req.method() === 'POST') {
        assert.equal(endpoint, creating ? '/threads' : path)
        calls.push(req.postDataJSON())
        received()
        const json = await response
        return await route.fulfill({ json, status: !creating && json.state === 'rejected' ? 400 : 200 })
      }
      assert.equal(req.method(), 'GET')
      const json = {
        '/status': status, '/threads': { threads }, '/projects': { projects: [project] },
        '/models': { models: [] }, '/account': { limits: [] },
        [path]: { turns, activeId, requests: [], settings: {} },
      }[endpoint]
      assert.ok(json, endpoint)
      await route.fulfill({ json })
    } catch (error) {
      errors.push(error)
      await route.abort()
    }
  })
  // Keep the mock stream open. Closing it immediately clears the live activity.
  await page.addInitScript(turn => {
    const original = window.fetch
    window.fetch = async (url, options) => {
      if (!String(url).endsWith('/live')) return original(url, options)
      const frames = [{ type: 'ready' }]
      if (turn) frames.push({ type: 'activity', turn, running: 1, total: 4, failed: 1,
        groups: [{ kind: 'command', total: 3, running: 1, failed: 0 }, { kind: 'edit', total: 1, running: 0, failed: 1 }] })
      const stream = new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(frames.map(f => JSON.stringify(f)).join('\n') + '\n'))
        options.signal.addEventListener('abort', () => controller.close(), { once: true })
      } })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    }
  }, activeId)
  await page.clock.install()
  await page.goto(origin)
  if (action === 'project-list') {
    const folder = page.locator('.phone-folder').filter({ hasText: project.name })
    const entries = folder.locator('.phone-folder-thread:visible')
    const titles = threads.map(thread => thread.title)
    const check = async expected => {
      assert.deepEqual(await entries.locator('span').allTextContents(), expected)
    }
    await folder.locator('.phone-folder-toggle').click()
    await check(titles.slice(0, 5))
    await folder.getByRole('button', { name: /更多|展开|查看全部/ }).click()
    await check(titles)
    await folder.getByRole('button', { name: /收起/ }).click()
    await check(titles.slice(0, 5))
    assert.equal(await page.locator('.phone-navigation input').count(), 0)
    await page.getByRole('button', { name: '搜索会话', exact: true }).click()
    await page.getByRole('searchbox', { name: '搜索会话' }).fill(titles[6])
    assert.deepEqual(await page.locator('[data-group="搜索结果"] .phone-thread strong').allTextContents(), [titles[6]])
    await page.getByRole('searchbox', { name: '搜索会话' }).press('Escape')
    await check(titles.slice(0, 5))
    assert.equal(calls.length, 0)
    return page.close()
  }
  if (creating) await page.getByRole('button', { name: '新建会话', exact: true }).click()
  else await page.locator('.phone-thread').filter({ hasText: row.title }).first().click()
  const draft = page.getByLabel(creating ? '新会话草稿' : '会话草稿', { exact: true })
  const send = page.locator('.phone-composer .phone-send')
  if (activeId && outcome === 'slow') {
    const summary = page.locator('.tool-activity summary')
    await summary.getByText('正在运行命令', { exact: true }).waitFor()
    assert.match(await summary.textContent(), /1 项未成功/)
    if (process.env.COMPOSER_SCREENSHOT) await page.locator('.phone-main').screenshot({path: '.tmp/ux-tool.png'})
    await summary.click()
    assert.match(await page.locator('.tool-activity ul').textContent(), /已结束 2.*进行中 1.*修改文件.*未成功 1/)
  }
  assert.equal(await send.evaluate(el => el.offsetWidth), creating ? 32 : 34)
  const plus = page.getByRole('button', { name: '添加附件', exact: true })
  assert.equal(await plus.evaluate(el => el.offsetWidth), 32)
  if (!creating) {
    const [field,add,submit]=await Promise.all([draft.boundingBox(),plus.boundingBox(),send.boundingBox()])
    const center=rect=>rect.y+rect.height/2
    assert.ok(width <= 700
      ? add.x + add.width <= field.x && Math.abs(center(add)-center(field)) <= 2 && field.y+field.height <= submit.y
      : field.y+field.height<=add.y && Math.abs(center(add)-center(submit))<=2,
      JSON.stringify({action,field,add,submit}))
    if (width > 700) assert.ok(field.x <= add.x)
    assert.ok(add.x+add.width<=submit.x && submit.x+submit.width<=field.x+field.width)
    assert.ok(field.height>=43)
  } else if (width > 700) {
    const [field,add,submit]=await Promise.all([draft.boundingBox(),plus.boundingBox(),send.boundingBox()])
    const center=rect=>rect.y+rect.height/2
    assert.ok(Math.abs(center(add)-center(field))<=2 && Math.abs(center(submit)-center(field))<=2,
      JSON.stringify({action,field,add,submit}))
    assert.equal(field.height,44)
    assert.ok(add.x+add.width<=field.x && field.x+field.width<=submit.x)
  }
  await draft.fill('中文')
  await page.waitForFunction(() => document.querySelector('.phone-composer .phone-send:enabled'))
  await draft.press(mobile ? 'Enter' : 'Shift+Enter')
  assert.equal(await draft.inputValue(), '中文\n')
  await page.keyboard.insertText('第二行')
  const message = '中文\n第二行'
  if (!mobile) {
    await draft.evaluate(el => {
      const enter = options => el.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, cancelable: true, ...options,
      }))
      enter({ isComposing: true })
      enter({ keyCode: 229 })
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      enter({})
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '行' }))
    })
  }
  assert.equal(await draft.inputValue(), message)
  assert.equal(await send.isEnabled(), true)
  assert.equal(calls.length, 0)
  if (mobile) {
    // Simulate the composer moving as soon as the software keyboard closes.
    assert.equal(await draft.evaluate(el => document.activeElement === el), true)
    await draft.evaluate(el => el.addEventListener('blur', () => {
      el.form.style.transform = 'translateY(300px)'
    }, { once: true }))
    await send.tap()
    await Promise.race([posted, page.waitForTimeout(2000)])
    assert.equal(calls.length, 1, action + ' should submit on the first tap')
    assert.equal(calls[0].text, message)
    assert.equal(await page.evaluate(() => document.activeElement instanceof HTMLTextAreaElement), false)
    release({ state: 'accepted' })
    return page.close()
  }

  const sidebar = page.locator('.phone-thread, .phone-folder-add')
  const opacity = () => sidebar.evaluateAll(nodes => nodes.map(node => Number(getComputedStyle(node).opacity)))
  const before = await opacity()
  assert.ok(before.length >= 2)
  const now = await page.evaluate(() => Date.now())
  await page.clock.pauseAt(new Date(now + 1000))
  await draft.press('Enter')
  const timeout = setTimeout(() => received(false), 5000)
  await posted
  clearTimeout(timeout)
  assert.equal(calls.length, 1, 'Enter did not submit')
  const bubble = page.locator('.phone-local')
  const hint = page.locator('.phone-local .phone-byline, .phone-composer-wrap .phone-byline, .phone-composer-wrap .phone-notice')
  assert.equal(await bubble.locator('.phone-echo').isVisible(), true)
  assert.equal(await bubble.locator('.phone-echo').textContent(), message)
  assert.equal(await send.isDisabled(), true)
  assert.equal(await plus.evaluate(el => getComputedStyle(el).opacity), '1')
  if (width >= 1200) {
    const edge = await bubble.locator('.phone-echo').evaluate(el => el.getBoundingClientRect().right)
    if (action === 'send') rightEdges.set(width, edge)
    assert.ok(Math.abs(rightEdges.get(width) - edge) < 1, action + ' bubble outside transcript')
    if (creating && process.env.COMPOSER_SCREENSHOT) await page.screenshot({path: '.tmp/ux-first.png'})
  }
  const during = await opacity()
  assert.equal(during.length, before.length)
  for (const [index, value] of during.entries()) {
    assert.ok(value >= before[index] - 0.1, 'Sidebar dimmed during send: ' + value)
  }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, message)
  if (creating) assert.equal(calls[0].projectKey, project.key)
  else {
    assert.equal(calls[0].action, action)
    assert.equal(calls[0].turnId, activeId)
  }
  const visibleHint = async () => (await hint.and(page.locator(':visible')).allTextContents()).join(' ')
  assert.equal(await visibleHint(), '正在发送…')
  if (outcome === 'slow' || outcome === 'sync') {
    if (outcome === 'sync') {
      const refreshed = page.waitForResponse(res => res.url().endsWith(path) && res.request().method() === 'GET')
      release({ state: 'accepted', turnId: randomUUID() })
      await refreshed
    }
    await page.clock.runFor(2999)
    assert.equal(await visibleHint(), outcome === 'sync' ? '已受理，等待同步' : '正在发送…')
    await page.clock.runFor(101)
    assert.equal(await page.locator('.phone-composer-wrap .phone-notice:visible').count(), 0)
    assert.equal(await send.isDisabled(), true)
  } else {
    release({ state: outcome, message: outcome === 'rejected' ? rejection : undefined })
    const expected = outcome === 'rejected' ? rejection : /核对|未确认|未收到|没有收到提交回执|结果待确认/
    const deadline = Date.now() + 5000
    while (!await hint.filter({ hasText: expected }).first().isVisible() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(await hint.filter({ hasText: expected }).first().isVisible(), true, [action, outcome, await visibleHint()].join(' / '))
    if (outcome === 'rejected') {
      assert.equal(await bubble.count(), 0)
      assert.equal(await draft.inputValue(), message)
      await page.locator('.phone-send:enabled').waitFor()
    }
  }
  assert.equal(calls.length, 1)
  await page.close()
}

try {
  for (const action of ['send', 'steer', 'create']) {
    await scene(action, 0)
    await scene(action, 1600, 'slow')
    await scene(action, 420, 'rejected')
    await scene(action, 1200, 'unknown')
  }
  await scene('send', 420, 'sync')
  await scene('project-list', 1200)
  assert.deepEqual(errors, [])
  console.log('Composer smoke passed')
} finally {
  await browser.close()
}
