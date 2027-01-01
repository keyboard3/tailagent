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
  const settings = { model: 'a', reasoningEffort: 'medium', version: 'v1', access:'workspace-write', approval:'on-request' }
  const models = ['a','b'].map(id => ({ id, displayName: id.toUpperCase(), efforts: ['medium','high'] }))
  const page = await browser.newPage(touch ? { ...devices['iPhone 15 Pro'], viewport: { width: 402, height: 874 } } : { viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  const row = { id: randomUUID(), title: '排查接管失败原因', project: 'tailagent', pinned: true, canPin: true, updatedAt: 100 }
  const writes = []
  const assetsSeen = []
  const requests = []
  let updated = false
  const context = Array.from({length:250}, (_, i) => '// context ' + i + '\n').join('')
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const respond = json => route.fulfill({ json })
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path.startsWith('/assets/')) assetsSeen.push(path)
    if (!path.startsWith('/api/')) return route.fulfill(await assets(path))
    if (req.method() === 'POST') {
      writes.push([path, req.postDataJSON()])
      const { model = settings.model, effort = settings.reasoningEffort, access = settings.access, approval = settings.approval } = req.postDataJSON()
      Object.assign(settings, { model, reasoningEffort: effort, access, approval, version: 'v' + (writes.length + 1) })
      return respond({ model, effort, access, approval, version: settings.version })
    }
    if (path === '/api/owner/status') return respond({ sharedWorkspace: true, host: 'Mac', mode: 'desktop', trusted: true, generation: 'g'.repeat(43) })
    if (path === '/api/owner/devices') return respond({ autoShared: true, devices: [] })
    if (path === '/api/shared/status') return respond({ available: true })
    if (path === '/api/shared/workspace/status') return respond({ host: 'Mac', available: true, scope: 'x'.repeat(43), generation: 'a'.repeat(43) })
    if (path === '/api/shared/workspace/threads') return respond({ threads: [row] })
    if (path.endsWith('/' + row.id + '/changes')) {
      const file = url.searchParams.get('file')
      if (file) requests.push(url.searchParams.get('full'))
      if (file && url.searchParams.get('full') === '1') {
        const original = 'export const status = "before"\n'
        const modified = 'export const status = "' + (file === 'a' ? 'staged' : 'working') + '"\n'
        return respond({ original:original + context, modified:modified +
          (updated ? context.replaceAll('context', 'updated') : context) })
      }
      if (file) return respond({ patch: '@@ -1 +1 @@\n-old\n+' + (file === 'a' ? 'staged' : 'working') + '\n' })
      return respond({ count:1, files:['a','b'].map(key => ({ path:'src/test.js', status:'M', key, staged:key==='a' })) })
    }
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
  if (!touch) {
    for (const selector of ['.model-trigger', '.effort-trigger']) {
      const trigger = page.locator(selector)
      await trigger.click()
      const menu = page.locator('dialog.dropdown[open]')
      const bounds = await menu.boundingBox()
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height < (await trigger.boundingBox()).y)
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width)
      assert.equal(await trigger.evaluate(el => getComputedStyle(el).fontSize), '14px')
      await menu.locator('[aria-pressed=true] svg').waitFor()
      assert.ok(await menu.locator('.picker-option span').evaluateAll(rows =>
        rows.every(row => getComputedStyle(row).fontSize === '14px')))
      await page.keyboard.press('ArrowDown')
      await menu.locator('[aria-pressed=false]:focus').waitFor()
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
    }
  }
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
  await tree.getByText('1',{exact:true}).waitFor()
  const files = page.locator('#thread-worktree .file')
  assert.ok(!assetsSeen.some(path => path.includes('GitDiffEditor')))
  const diff = page.getByRole('dialog',{name:'文件差异'})
  await files.first().click()
  if (touch) {
    await diff.locator('.add').filter({hasText:'staged'}).waitFor()
    assert.equal(await diff.locator('.del i').first().textContent(),'1')
    assert.equal((await diff.boundingBox()).width,402)
    assert.deepEqual(requests,[null])
    assert.ok(!assetsSeen.some(path => /GitDiffEditor|editor.worker/.test(path)))
  } else {
    await diff.locator('.modified .view-line').filter({hasText:'staged'}).first().waitFor({timeout:15000})
    await diff.locator('.original .view-line').filter({hasText:'before'}).first().waitFor()
    await diff.locator('.line-insert').first().waitFor()
    await button('内联对比').click()
    await button('左右对比').click()
    await button('折叠未改动行').click()
    await button('展开全部').click()
    await button('下一处变更').click()
    await diff.locator('.file').last().click()
    await diff.locator('.modified .view-line').filter({hasText:'working'}).first().waitFor()
    assert.deepEqual(requests,['1','1'])
    const checkWidth = async (viewport, width) => {
      await page.setViewportSize({width:viewport,height:860})
      await page.waitForFunction(([screen,panel]) => {
        const diff = document.querySelector('.diff[open]')
        const chat = document.querySelector('.phone-workspace')
        return diff && diff.offsetWidth === panel && diff.getBoundingClientRect().left === screen-panel &&
          (panel === screen ? diff.matches(':modal') : !diff.matches(':modal') && chat.offsetWidth === screen-panel)
      },[viewport,width])
    }
    await checkWidth(1919,1919)
    await checkWidth(1920,960)
    assert.equal(await diff.locator('.files-pane').count(),0)
    await tree.click()
    await diff.locator('.files-pane').waitFor()
    assert.equal(await page.locator('#thread-worktree:popover-open').count(),0)
    await tree.click()
    await diff.locator('.files-pane').waitFor({state:'hidden'})
    assert.equal(requests.length,2)

    const view = diff.locator('.modified .view-lines').first()
    const originalView = await view.elementHandle()
    await diff.locator('.modified .monaco-scrollable-element').first().hover()
    const slider = await diff.locator('.modified .scrollbar.vertical .slider').first().boundingBox()
    await page.mouse.move(slider.x+4,slider.y+5)
    await page.mouse.down()
    await page.mouse.move(slider.x+4,slider.y+310,{steps:6})
    await page.mouse.up()
    const marker = view.getByText('context 110',{exact:false}).first()
    await marker.waitFor()
    const y = (await marker.boundingBox()).y
    const refreshTurn = async status => {
      const loaded = page.waitForResponse(res => res.url().includes('/changes?file='))
      turn.status = status
      await page.locator('.phone-sync').first().click()
      await (await loaded).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    await refreshTurn('completed')
    assert.ok(await originalView.evaluate(el => el.isConnected))
    assert.ok(Math.abs((await marker.boundingBox()).y - y) < 2)
    updated = true
    await refreshTurn('inProgress')
    const changed = view.getByText('updated 110',{exact:false}).first()
    await changed.waitFor()
    assert.ok(await originalView.evaluate(el => el.isConnected))
    assert.ok(Math.abs((await changed.boundingBox()).y - y) < 22)
    updated = false
    const draft = page.getByRole('textbox',{name:'会话草稿'})
    await draft.fill('分屏保留草稿')
    const handle = diff.getByRole('separator')
    const drag = async x => {
      const box = await handle.boundingBox()
      await page.mouse.move(box.x + box.width/2,400)
      await page.mouse.down()
      await page.mouse.move(x,400,{steps:6})
      await page.mouse.up()
    }
    await drag(810)
    await checkWidth(1920,1110)
    await diff.locator('.files-pane').waitFor()
    await drag(1180)
    await checkWidth(1920,740)
    await button('左右对比').waitFor()
    await button('全屏查看').click()
    await checkWidth(1920,1920)
    await button('恢复分屏').click()
    await checkWidth(1920,740)
    await button('关闭文件差异').click()
    await diff.waitFor({state:'hidden'})
    await tree.click()
    await files.last().click()
    await checkWidth(1920,740)
    await handle.dblclick()
    await checkWidth(1920,960)
    await checkWidth(2560,1280)
    await diff.locator('.files-pane').waitFor()
    assert.equal(await draft.inputValue(),'分屏保留草稿')
    await draft.fill('')
    await checkWidth(1280,1280)
    await diff.locator('.modified .view-line').filter({hasText:'working'}).first().waitFor()
    assert.ok(assetsSeen.some(path => path.includes('GitDiffEditor')))
  }
  await button('返回变更列表').click()
  await files.first().waitFor()
  await tree.click()
  await button('工作区写入').click()
  const permissions = page.getByRole('dialog',{name:'执行权限与审批'})
  const option = name => permissions.getByRole('button',{name,exact:true})
  assert.deepEqual(await permissions.locator('[aria-pressed=true]').allTextContents(), ['工作区写入','按需审批'])
  const box = await permissions.boundingBox()
  if(touch) assert.ok(Math.abs(box.y + box.height - page.viewportSize().height) < 2)
  assert.ok(await permissions.evaluate(el=>el.scrollWidth <= el.clientWidth))
  await option('完全访问').click()
  assert.ok(await button('预选下轮设置').isDisabled())
  await permissions.getByRole('checkbox').check()
  await option('只读').click()
  await option('完全访问').click()
  assert.ok(await button('预选下轮设置').isDisabled())
  await permissions.getByRole('checkbox').check()
  await button('预选下轮设置').click()
  await button('取消预选').click()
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
  await button('工作区写入').click()
  await option('只读').click()
  await option('非受信命令需审批').click()
  if(touch && process.env.PICKER_PREVIEW) await page.screenshot({path:process.env.PICKER_PREVIEW,scale:'css'})
  await option('确认修改').click()
  await button('只读').waitFor()
  assert.deepEqual(writes.at(-1)[1],{action:'settings',expectedTurnId:turn.id,version:'v5',access:'read-only',confirmFull:false,approval:'untrusted'})
  await button('只读').click()
  await option('按需审批').click()
  await option('确认修改').click()
  await permissions.waitFor({state:'hidden'})
  assert.deepEqual(writes.at(-1)[1],{action:'settings',expectedTurnId:turn.id,version:'v6',approval:'on-request'})
  assert.deepEqual(errors, [])
}
try {
  await Promise.all([exercise(false), exercise(true)])
  console.log('Shared model and effort selection passed')
} finally { await browser.close() }
