// After npm run build. All browser traffic terminates in this fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.invalid'
const asset = createWebAssets({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), windows: true })
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []

const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43),
  paired: true, trusted: true, workspace: true, activityRevision: 1 }
const threads = ['原置顶', '未读置顶', '运行中', '历史记录', '问答'].map((title, i) =>
  ({ title, id: randomUUID(), pinned: i < 2, updatedAt: Date.now() / 1000 }))
const [pin, unread, running, history, question] = threads
running.canPin = false
pin.canPin = true
pin.sharedPin = true
const turns = new Map(threads.map(t => [t.id, []]))
const reads = []
let stale
function finish(row, text, questions) {
  const turnId = randomUUID(), itemId = randomUUID()
  turns.get(row.id).push({ id: turnId, status: 'completed', items: [{ id: itemId, kind: 'answer', text, questions }] })
  row.unreadReply = { turnId, itemId }
  delete row.running
  status.activityRevision++
}
finish(unread, '这条回复会恢复到原来的置顶位置')
finish(history, '较早的段落。\n\n'.repeat(100))
delete history.unreadReply
finish(question, '', [{ key: 'q', title: '选哪一个？', options: ['甲', '乙'] }])
running.running = true
async function open(mobile) {
  const page = await browser.newPage({ ...(mobile ? devices['Pixel 7'] : { viewport: { width: 1280, height: 850 } }),
    deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(11000)
  page.on('pageerror', e => errors.push(e))
  await page.route('**/*', async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      if (!url.pathname.startsWith('/api/owner/')) return await route.fulfill(await asset(url.pathname))
      const path = url.pathname.slice('/api/owner'.length)
      const row = threads.find(t => path.split('/')[2] === t.id)
      if (req.method() !== 'GET') {
        assert.equal(req.method(), 'POST')
        if (path === '/threads/' + running.id) {
          assert.deepEqual(req.postDataJSON(), { action: 'pin', pinned: true })
          return await route.fulfill({ status: 409, json: { message: '会话仍在执行，请等待本轮结束。' } })
        }
        assert.equal(path, '/threads/' + row.id + '/read')
        assert.deepEqual(req.postDataJSON(), row.unreadReply)
        if (row === question) stale = { ...row, activityRevision: status.activityRevision }
        reads.push(row.id)
        delete row.unreadReply
        status.activityRevision++
        return await route.fulfill({ json: { cleared: true } })
      }
      if (path.endsWith('/live')) return await route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      // Return the last unread snapshot again after the accepted receipt.
      const snapshot = row === question && stale ? stale : row
      const activityRevision = snapshot?.activityRevision ?? status.activityRevision
      const json = row ? { turns: turns.get(row.id), unreadReply: snapshot.unreadReply, activityRevision, requests: [], settings: {}, activeId: null }
        : { '/status': status, '/threads': { threads, activityRevision }, '/models': { models: [] }, '/account': { limits: [] } }[path]
      assert.ok(json, path)
      await route.fulfill({ json })
    } catch (err) { errors.push(err); await route.abort() }
  })
  await page.goto(origin)
  await page.locator(mobile ? '[data-group="处理中"] .pin-state.phone-spin' : '[data-group="最近会话"] .phone-running.phone-spin').waitFor()
  assert.deepEqual(await page.locator('.phone-group').evaluateAll(nodes => nodes.map(n => n.dataset.group).slice(0, 3)),
    mobile ? ['处理中', '未读回复', '已置顶'] : ['未读回复', '已置顶', '最近会话'])
  assert.equal(await page.locator('.phone-unread').count(), 2)
  assert.equal(await page.locator('.phone-row').count(), threads.length + 1) // Unread pin appears in both groups.
  return page
}
const rowIn = (page, group, row) => page.locator(`[data-group="${group}"] [data-thread-id="${row.id}"] .phone-thread`)
try {
  const desktop = await open(false)
  const mobile = await open(true)
  await rowIn(mobile, '处理中', running).dispatchEvent('pointerdown', {pointerType:'touch', isPrimary:true})
  await mobile.getByRole('button', { name: '置顶会话', exact: true }).click()
  await mobile.getByText('会话仍在执行，请等待本轮结束。').waitFor()
  assert.deepEqual(reads, [])
  await rowIn(mobile, '未读回复', unread).click()
  await mobile.getByText('这条回复会恢复到原来的置顶位置').waitFor()
  await rowIn(desktop, '未读回复', unread).waitFor({state:'detached'})
  await rowIn(desktop, '已置顶', unread).waitFor()
  assert.deepEqual(reads, [unread.id])
  assert.deepEqual(await desktop.locator('[data-group="已置顶"] .phone-row').evaluateAll(ns => ns.map(n => n.dataset.threadId)), [pin.id, unread.id])
  await rowIn(desktop, '最近会话', history).click()
  const timeline = desktop.locator('.phone-timeline')
  await desktop.waitForFunction(() => document.querySelector('.phone-timeline')?.scrollTop > 300)
  await timeline.evaluate(el => { el.scrollTop = 0 })
  await desktop.waitForTimeout(200)
  finish(history, '需要向下滚动才能读到')
  finish(running, '未打开的任务已完成')
  await rowIn(desktop, '未读回复', running).waitFor()
  const latest = desktop.locator('[data-unread-reply] > .markdown')
  await latest.waitFor()
  assert.ok((await latest.boundingBox()).y > desktop.viewportSize().height)
  await desktop.waitForTimeout(200)
  assert.deepEqual(reads, [unread.id])
  await latest.scrollIntoViewIfNeeded()
  await rowIn(desktop, '最近会话', history).waitFor()
  assert.deepEqual(reads, [unread.id, history.id])
  await desktop.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }))
  await rowIn(desktop, '未读回复', question).click()
  await desktop.locator('.phone-choice').first().waitFor()
  await desktop.waitForTimeout(200)
  assert.deepEqual(reads, [unread.id, history.id])
  await desktop.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await rowIn(desktop, '最近会话', question).waitFor()
  assert.deepEqual(reads, [unread.id, history.id, question.id])
  await desktop.waitForTimeout(350)
  assert.equal(await desktop.locator('.phone-unread').count(), 1)
  stale = undefined
  // Only the options at the bottom of this mixed reply are on screen.
  finish(pin, '较长的消息前言。\n\n'.repeat(100), [{ key: 'mix', title: '下一步', options: Array.from({ length: 24 }, (_, i) => '方案' + i) }])
  await desktop.locator('[data-thread-id="' + pin.id + '"] .phone-thread').click()
  await desktop.locator('.phone-choice').last().waitFor()
  await desktop.waitForFunction(() => !document.querySelector('[data-unread-reply]'))
  await rowIn(desktop, '已置顶', pin).waitFor()
  assert.deepEqual(reads, [unread.id, history.id, question.id, pin.id])
  assert.equal(await desktop.locator('.phone-unread').count(), 1)
  assert.deepEqual(errors, [])
  console.log('OK priority, shared receipt, original pin order, offscreen history, final questions, no other writes')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
