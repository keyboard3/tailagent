// Run after npm run build. All traffic is fulfilled inside Playwright.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {chromium, devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const asset = createWebAssets({dist, windows: true})
const png = await readFile(dist + 'icon-512.png')
const token = 'x'.repeat(32)
const thread = {id: randomUUID(), title: '已发附件', project: '示例', updatedAt: Date.now() / 1000}
const detail = {
  activeId: null, requests: [], settings: {model: null, reasoningEffort: null},
  turns: [{
    id: randomUUID(), status: 'completed',
    items: [{
      id: randomUUID(), kind: 'user', text: '请查看附件',
      files: ['image.png', 'file.txt'], uploadPreviews: {0: token}
    }]
  }]
}
const peer = {id: 'p'.repeat(43), name: 'MacBook', os: 'Mac', online: true, role: 'control', until: Date.now() + 600000}
const threadPath = '/threads/' + thread.id
const picturePath = '/api/owner' + threadPath + '/images/' + token
const answerPicture = {token: 'a'.repeat(32), name: '图 1.png', source: 'C:\\Temp\\图 1.png'}
const progressPicture = {token: 'b'.repeat(32), name: 'step.png', source: '/tmp/step.png'}
const variants = [2,3].map(i=>({token:String(i).repeat(32),name:'图 '+i+'.png',source:'/tmp/'+i+'.png'}))
const screenshot = async (page, name) => {
  if (process.env.OWNER_IMAGE_SCREENSHOT) await page.screenshot({path: '.tmp/owner-' + name + '.png'})
}

function layoutDetail(entry) {
  const item = (kind, text) => ({id: randomUUID(), kind, text})
  const turn = {id: randomUUID(), status: 'inProgress', items: [
    item('user', '请核对附件的内容和格式。'),
    item('progress', '正在查看附件'),
    item('progress', '核对图片尺寸'),
    item('progress', '整理检查结果'),
    item('answer', '已完成初步检查。')
  ]}
  if (entry.endsWith('-spacing')) return {...detail, activeId: turn.id, turns: [turn]}
  if (entry.endsWith('-assistant') || entry === 'delegated') {
    const progress = item('progress', '[步骤](/tmp/step.png)')
    progress.assistantPreviews = [progressPicture]
    const answer = item('answer', '[结果](C:/Temp/图%201.png) [说明](C:/Temp/notes.txt)')
    answer.assistantPreviews = [answerPicture, ...variants]
    const completed = detail.turns[0]
    return {...detail, turns: [{...completed, items: [...completed.items, progress, answer]}]}
  }
  if (entry !== 'bottom' && entry !== 'bookmark') return detail
  const pictures = {
    ...item('user', '看看这些图片。'),
    files: Array.from({length: 6}, (_, index) => index + '.png'),
    uploadPreviews: Array.from({length: 6}, (_, index) => String(index).repeat(32))
  }
  const text = '这是用于测量滚动位置的合成文本。\n\n'.repeat(35)
  const items = [item('answer', text), pictures]
  if (entry === 'bookmark') items.push(item('answer', text))
  return {...detail, turns: [{id: turn.id, status: 'completed', items}]}
}

async function checkSpacing(page, desktop) {
  const articles = page.locator('.phone-turn article.phone-message')
  await articles.last().waitFor()
  const gaps = await articles.evaluateAll(nodes => nodes.slice(1).map((node, index) =>
    node.getBoundingClientRect().top - nodes[index].getBoundingClientRect().bottom))
  assert.equal(gaps.length, 4)
  for (const gap of gaps.slice(1, 3)) {
    assert.ok(Math.abs(gap - (desktop ? 5 : 6)) <= 0.5, JSON.stringify(gaps))
  }
  for (const gap of [gaps[0], gaps[3]]) {
    assert.ok(Math.abs(gap - (desktop ? 12 : 18)) <= 1, JSON.stringify(gaps))
  }
  await screenshot(page, desktop ? 'desktop-spacing' : 'mobile-spacing')
  console.log('PASS progress spacing', desktop ? 'desktop' : 'mobile', gaps)
}

async function scene(browser, entry) {
  const local = entry === 'local' || entry === 'desktop-spacing' || entry === 'desktop-assistant'
  const assistant = entry.endsWith('-assistant')
  const delegated = entry === 'delegated'
  const delayed = entry === 'bottom' || entry === 'bookmark'
  const fixture = layoutDetail(entry)
  let release
  const gate = new Promise(resolve => { release = resolve })
  const origin = local ? 'http://127.0.0.1:4327' : 'https://relay.example.ts.net:10443'
  const page = await browser.newPage({
    ...(local ? {viewport: {width: 1260, height: 850}} : devices['Pixel 7']),
    deviceScaleFactor: 1, serviceWorkers: 'block'
  })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error))
  const status = {
    host: 'Windows', mode: 'phone', generation: randomUUID(), scope: 's'.repeat(43),
    paired: false, trusted: !local, local, workspace: true, changing: false, platforms: false
  }
  const remote = {
    ...status, host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43),
    delegated: true, role: 'control', workspace: false
  }
  if (delegated) {
    await page.addInitScript(device => {
      sessionStorage.setItem('tailagent:current-device', JSON.stringify(device))
    }, peer)
  }
  let fail = false
  let temporary = false
  let reads = 0
  await page.route('**/*', async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      const {pathname} = url
      if (!pathname.startsWith('/api/')) return await route.fulfill(await asset(pathname))
      assert.equal(req.method(), 'GET')
      if (pathname.includes('/images/')) {
        reads++
        assert.equal(delegated, false, 'A delegated workspace must not fetch any attachment')
        if (delayed) {
          const keys = fixture.turns[0].items[1].uploadPreviews
          assert.ok(keys.some(key => url.href === origin + '/api/owner' + threadPath + '/images/' + key))
          await gate
        } else if (assistant && url.href !== origin + picturePath) {
          const keys = [answerPicture.token, progressPicture.token, ...variants.map(p=>p.token)]
          assert.ok(keys.some(key => url.href === origin + '/api/owner' + threadPath + '/images/' + key))
          if (url.href.endsWith(answerPicture.token) && temporary) {
            temporary = false
            return await route.fulfill({status: 503, json: {message: '暂时无法读取'}})
          }
        } else assert.equal(url.href, origin + picturePath)
        const headers = req.headers()
        assert.equal(headers['x-mobile-request'], '1')
        assert.equal(headers['x-owner-generation'], status.generation)
        if (fail) return await route.fulfill({status: 404, json: {message: '图片已失效'}})
        if (temporary && !assistant) {
          temporary = false
          return await route.fulfill({status: 503, json: {message: '暂时无法读取'}})
        }
        return await route.fulfill({contentType: 'image/png', body: png, headers: {'Cache-Control': 'no-store'}})
      }
      if (pathname === '/api/scope') return await route.fulfill({status: 409, json: {message: 'Web 主控中'}})
      if (pathname === '/api/threads') return await route.fulfill({json: {scope: status.scope, threads: []}})
      const prefix = '/api/owner'
      assert.ok(pathname.startsWith(prefix + '/'), pathname)
      const via = '/via/' + peer.id
      let path = pathname.slice(prefix.length)
      const proxy = path.startsWith(via + '/')
      if (proxy) path = path.slice(via.length)
      const reply = json => route.fulfill({json})
      if (path === '/status') return await reply(proxy ? remote : status)
      if (path === '/devices') return await reply({devices: delegated ? [peer] : [], directConnect: true})
      if (path === '/threads') return await reply({threads: [thread]})
      if (path === '/projects') return await reply({projects: []})
      if (path === '/models') return await reply({models: []})
      if (path === '/account') return await reply({limits: []})
      if (path === threadPath + '/live') {
        return await route.fulfill({contentType: 'application/x-ndjson', body: '{"type":"ready"}\n'})
      }
      assert.equal(path, threadPath)
      assert.equal(proxy, delegated)
      // Include a token even on the proxy to test the client's own direct-entry guard.
      return await reply(fixture)
    } catch (error) {
      errors.push(error)
      await route.abort().catch(() => {})
    }
  })

  const files = page.locator('.phone-message--user .sent-files')
  const thumb = files.getByRole('button', {name: '查看大图 · image.png', exact: true})
  const dialog = page.locator('dialog.picture-preview[open]')
  const button = name => dialog.getByRole('button', {name, exact: true})
  async function loadedImage(locator) {
    const img = locator.locator('img:not([aria-hidden] img)')
    await img.waitFor()
    await img.evaluate(image => image.decode())
    const box = await img.boundingBox()
    assert.ok(box && box.width > 0 && box.height > 0)
    return box
  }
  async function preview() {
    await files.getByText('file.txt', {exact: true}).waitFor()
    const small = await loadedImage(thumb)
    assert.ok(small.width <= 72 && small.height <= 72, JSON.stringify(small))
    assert.equal(await files.locator('img').count(), 1)
    await thumb.click()
    await dialog.waitFor()
    const large = await loadedImage(dialog)
    assert.ok(large.width > small.width * 2 && large.height > small.height * 2, JSON.stringify(large))
    await button('查看原尺寸').click()
    await button('适合屏幕').waitFor()
    const original = await loadedImage(dialog)
    assert.equal(original.width, 512)
    assert.equal(original.height, 512)
    await button('关闭图片').click()
    await dialog.waitFor({state: 'detached'})
  }
  async function checkAssistant() {
    const answer = page.locator('.phone-message--answer')
    const link = answer.getByRole('button', {name: '结果', exact: true})
    const pictures = answer.locator('.assistant-pictures')
    const thumbnail = pictures.locator('.sent-thumbnail').first()
    const retry = pictures.getByRole('button', {name: '重试加载 · 图 1.png'})
    await retry.click()
    await loadedImage(thumbnail)
    const box = await thumbnail.boundingBox()
    const third = await pictures.locator('.sent-thumbnail').nth(2).boundingBox()
    assert.ok(third.x > box.x + box.width && Math.abs(third.y-box.y)<1)
    await screenshot(page,entry)
    assert.ok(box.width > 80 && box.width <= 200 && box.height <= 180, JSON.stringify(box))
    assert.ok(await thumbnail.evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(Math.abs(box.x - (await answer.locator('.markdown').boundingBox()).x) <= 1)
    for (const target of [link, thumbnail]) {
      await target.click()
      await dialog.waitFor()
      await loadedImage(dialog)
      await dialog.getByText('1 / 3').waitFor()
      await page.keyboard.press('ArrowRight')
      await dialog.getByText('2 / 3').waitFor()
      await dialog.getByRole('img',{name:'图 2.png'}).waitFor()
      await button('关闭图片').click()
      await dialog.waitFor({state: 'detached'})
    }
    await answer.getByRole('button', {name: '说明', exact: true}).click()
    await answer.getByRole('button', {name: '复制路径'}).waitFor()
    const progress = page.locator('.phone-progress-note')
    await progress.locator('summary').click()
    await loadedImage(progress.locator('.sent-thumbnail'))
    await progress.getByRole('button', {name: '步骤', exact: true}).click()
    await dialog.waitFor()
    await button('关闭图片').click()
    const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    for (const picture of [answerPicture, progressPicture]) assert.ok(!stored.includes(picture.token))
    fail = true
    await page.reload()
    await pictures.locator('.sent-file').first().waitFor()
    await link.click()
    await answer.getByRole('button', {name: '复制路径'}).waitFor()
    assert.equal(await dialog.count(), 0)
  }
  async function checkPosition() {
    const timeline = page.locator('.phone-timeline')
    const measure = () => timeline.evaluate(el => {
      const list = el.querySelector('.sent-files')
      const rect = list.getBoundingClientRect()
      const anchor = list.closest('article').getBoundingClientRect()
      return {
        bottom: el.scrollHeight - el.scrollTop - el.clientHeight, top: el.scrollTop,
        height: rect.height, anchor: anchor.top, rows: Array.from(list.children, node => node.getBoundingClientRect().top)
      }
    })
    await files.locator('.sent-placeholder').last().waitFor()
    await page.waitForFunction(restore => {
      const el = document.querySelector('.phone-timeline')
      if (!restore) return el.scrollHeight - el.scrollTop - el.clientHeight <= 1
      const top = el.querySelector('.sent-files').closest('article').getBoundingClientRect().top
      return Math.abs(top - el.getBoundingClientRect().top - document.querySelector('.phone-top').offsetHeight + 12) <= 1
    }, entry === 'bookmark')
    const before = await measure()
    assert.equal(before.rows.length, 6)
    assert.equal(before.rows[0], before.rows[1])
    assert.ok(before.rows.at(-1) > before.rows[0], 'Pictures should wrap on a narrow screen')
    release()
    await files.locator('.sent-thumbnail').last().waitFor()
    await files.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())))
    const after = await measure()
    assert.equal(after.rows.length, 6)
    for (const field of ['height', 'top', 'anchor', 'bottom']) {
      assert.ok(Math.abs(after[field] - before[field]) <= 1, JSON.stringify({before, after}))
    }
    await screenshot(page, entry)
    await files.locator('.sent-thumbnail').nth(1).click()
    await dialog.getByText('2 / 6').waitFor()
    await page.keyboard.press('ArrowLeft')
    await dialog.getByText('1 / 6').waitFor()
    await button('下一张').click()
    const surface = dialog.locator('.picture-scroll')
    async function swipe(dx,dy) {
      const rect = await surface.boundingBox()
      const x = rect.x + rect.width/2, y = rect.y + rect.height/2
      await page.mouse.move(x,y)
      await page.mouse.down()
      await page.mouse.move(x+dx,y+dy,{steps:6})
      if (dx && !await surface.evaluate(el => el.classList.contains('original'))) {
        const during = await surface.boundingBox()
        assert.ok(Math.abs(during.x - rect.x - dx) < 2)
        const neighbor = await dialog.locator('.neighbor').last().boundingBox()
        assert.ok(Math.abs(neighbor.x - during.x - rect.width) < 2)
      }
      await page.mouse.up()
    }
    await dialog.getByText('2 / 6').waitFor()
    const settled = () => dialog.locator('.track').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(()=>true))
    await settled()
    await swipe(-25,0)
    await settled()
    await dialog.getByText('2 / 6').waitFor()
    await swipe(-110,0)
    await dialog.getByText('3 / 6').waitFor()
    await settled()
    await surface.locator('img').dblclick()
    await button('适合屏幕').waitFor()
    await swipe(110,0)
    await dialog.getByText('3 / 6').waitFor()
    await button('适合屏幕').click()
    await swipe(0,105)
    await dialog.waitFor({state:'detached'})
    assert.ok(Math.abs((await measure()).top - after.top) <= 1)
    await timeline.evaluate(el => { el.scrollTop = 0 })
    await files.locator('.sent-placeholder').last().waitFor()
    assert.equal((await measure()).height, before.height)
  }
  try {
    await page.goto(origin)
    if (entry === 'bookmark') {
      const key = ['tailagent', 'phone', status.host, status.scope, 'reading', thread.id].join(':')
      const mark = {item: fixture.turns[0].items[1].id, dy: -12}
      await page.evaluate(([key, mark]) => localStorage.setItem(key, JSON.stringify(mark)), [key, mark])
    }
    temporary = assistant
    await page.locator('.phone-thread').filter({hasText: thread.title}).click()
    if (entry.endsWith('-spacing')) {
      await checkSpacing(page, local)
      assert.deepEqual(errors, [])
      return
    }
    await files.waitFor()
    if (delayed) {
      await checkPosition()
    } else if (delegated) {
      for (const name of detail.turns[0].items[0].files) {
        await files.getByText(name, {exact: true}).waitFor()
      }
      assert.equal(await thumb.count(), 0)
      assert.equal(await files.locator('img').count(), 0)
      await page.getByRole('button', {name: '结果', exact: true}).click()
      await page.getByRole('button', {name: '复制路径'}).waitFor()
      assert.equal(await page.locator('.assistant-pictures').count(), 0)
      assert.equal(reads, 0)
    } else if (assistant) {
      await checkAssistant()
    } else {
      await preview()
      assert.ok(reads > 0)
      const beforeReload = reads
      temporary = true
      await page.reload()
      const retry = files.getByRole('button', {name: '重试加载 · image.png', exact: true})
      await retry.waitFor()
      assert.equal(await thumb.count(), 0)
      await retry.click()
      await preview()
      assert.equal(reads, beforeReload + 2)
      fail = true
      const beforeFailure = reads
      const missing = page.waitForResponse(response => response.url() === origin + picturePath && response.status() === 404)
      await page.reload()
      await missing
      await files.locator('li.sent-file').getByText('image.png', {exact: true}).waitFor()
      await files.getByText('file.txt', {exact: true}).waitFor()
      assert.ok(reads > beforeFailure)
      assert.equal(await thumb.count(), 0)
      assert.equal(await retry.count(), 0)
      assert.equal(await dialog.count(), 0)
    }
    assert.deepEqual(errors, [])
    console.log('PASS owner image', entry, 'reads:', reads)
  } finally {
    release()
    if (errors.length) console.error(errors)
    await page.close()
  }
}

const browser = await chromium.launch({channel: 'chrome'})
try {
  for (const entry of ['local', 'trusted', 'delegated', 'desktop-assistant', 'mobile-assistant',
    'bottom', 'bookmark', 'desktop-spacing', 'mobile-spacing']) {
    await scene(browser, entry)
  }
} finally {
  await browser.close()
}
