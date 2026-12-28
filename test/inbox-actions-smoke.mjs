// Run after npm run build. Edge mobile emulation uses only this in-memory fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.invalid'
const asset = createWebAssets({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), windows: true })
const browser = await chromium.launch({ channel: 'msedge' })
const errors = []

function approval(title) {
  return { id: randomUUID(), kind: 'approval', title, detail: '模拟审批' }
}

function thread(title, requests, target) {
  const active = { id: randomUUID(), status: 'inProgress', items: [] }
  return {
    row: {
      title, id: randomUUID(), project: '待办回归', updatedAt: Date.now() / 1000, running: true,
      attention: target.kind === 'question' ? 'waitingBoth' : 'waitingApproval', attentionTarget: target.id,
    },
    active, requests,
    turns: [{ id: randomUUID(), status: 'completed', items: [
      { id: randomUUID(), kind: 'answer', text: '此前的会话记录。\n\n'.repeat(120) },
    ] }, active],
  }
}

const card = (page, request) => page.locator(`.phone-request[tabindex][data-request-id="${request.id}"]`)
const draft = page => page.getByLabel('会话草稿', { exact: true })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })

async function openQuick(page, thread) {
  await button(page, '快速切换会话').tap()
  const shortcut = page.locator('.quick-panel[open] .quick-row').filter({ hasText: thread.row.title })
  await shortcut.getByText('手机可处理', { exact: true }).waitFor()
  return shortcut
}

async function checkFocus(page, request) {
  const target = card(page, request)
  await target.waitFor()
  await page.waitForFunction(id => {
    const element = document.activeElement
    if (element?.getAttribute('data-request-id') !== id) return false
    const timeline = element.closest('.phone-timeline')?.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    return timeline && rect.bottom > Math.max(timeline.top, 0) && rect.top < Math.min(timeline.bottom, innerHeight)
  }, request.id)
  return target
}

async function scene() {
  const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43),
    paired: true, trusted: true, workspace: true, activityRevision: 1 }
  const question = { id: randomUUID(), kind: 'question', title: '回答当前选择题', questions: [
    { id: 'choice', question: '选择一个操作', options: [{ label: '检查记录' }, { label: '继续执行' }] },
  ] }
  const approve = approval('批准第二会话的请求')
  const reject = approval('拒绝第三会话的请求')
  const first = thread('当前会话', [approval('当前会话的其他请求'), question], question)
  const second = thread('第二会话', [approval('第二会话的其他请求'), approve], approve)
  const third = thread('第三会话', [reject], reject)
  const threads = [first, second, third]
  const posts = []
  const reads = []
  const lost = new Set()
  const page = await browser.newPage({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      const path = url.pathname.replace(/^\/api\/owner/, '')
      if (req.method() === 'GET' && !url.pathname.startsWith('/api/')) return await route.fulfill(await asset(url.pathname))
      const thread = threads.find(t => path === '/threads/' + t.row.id)
      if (req.method() !== 'GET') {
        const body = req.postDataJSON()
        posts.push({ path, body })
        assert.equal(req.method(), 'POST')
        assert.ok(thread, path)
        assert.equal(body.action, 'answer')
        const pending = thread.requests.find(request => request.id === body.requestId)
        assert.ok(pending, 'attempt to submit a stale request')
        assert.equal(body.turnId, thread.active.id)
        if (lost.has(pending.id)) return await route.abort('failed')
        thread.requests = thread.requests.filter(request => request !== pending)
        status.activityRevision++
        return await route.fulfill({ json: { state: 'accepted', turnId: thread.active.id } })
      }
      if (path.endsWith('/live')) return await route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      if (thread) {
        reads.push({ id: thread.row.id, requests: thread.requests.map(request => request.id) })
        return await route.fulfill({ json: { turns: thread.turns, requests: thread.requests,
          activeId: thread.active.id, settings: {}, activityRevision: status.activityRevision } })
      }
      const json = { '/status': status, '/threads': { threads: threads.map(t => t.row), activityRevision: status.activityRevision },
        '/models': { models: [] }, '/account': { limits: [] }, '/devices': { devices: [], directConnect: false } }[path]
      return json ? await route.fulfill({ json }) : await route.fulfill({ status: 404, json: {} })
    } catch (error) {
      errors.push(error)
      await route.abort()
    }
  })
  await page.goto(origin)
  await page.locator('.phone-thread').filter({ hasText: first.row.title }).tap()
  await draft(page).fill('这条草稿应保留')
  return { page, first, second, third, question, approve, reject, posts, reads, lost }
}

try {
  {
    const { page, first, second, third, question, approve, reject, posts } = await scene()
    for (const [thread, request, action, accept, answers] of [
      [first, question, '继续执行', true, { choice: '继续执行' }],
      [second, approve, '批准', true],
      [third, reject, '拒绝', false],
    ]) {
      const count = posts.length
      await (await openQuick(page, thread)).tap()
      const target = await checkFocus(page, request)
      assert.equal(posts.length, count)
      if (thread === first) assert.equal(await draft(page).inputValue(), '这条草稿应保留')
      const control = answers ? target.getByRole('radio', { name: action, exact: true }) : button(target, action)
      await control.tap()
      await target.waitFor({ state: 'detached' })
      assert.equal(posts.length, count + 1)
      const { path, body } = posts.at(-1)
      assert.equal(path, '/threads/' + thread.row.id)
      assert.equal(body.requestId, request.id)
      assert.equal(body.accept, accept)
      assert.deepEqual(body.answers, answers)
    }
    await page.close()
  }
  {
    const { page, second, approve, posts, reads, lost } = await scene()
    lost.add(approve.id)
    await (await openQuick(page, second)).tap()
    const target = await checkFocus(page, approve)
    const submit = button(target, '批准')
    const readCount = reads.length
    await submit.tap()
    const verify = button(page, '核对请求')
    await verify.waitFor()
    await Promise.all([
      page.waitForResponse(response => response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/owner/threads/' + second.row.id),
      verify.tap(),
    ])
    await page.waitForFunction(id => document.querySelector(`[data-request-id="${id}"] button.phone-primary`)?.disabled === true, approve.id)
    assert.ok(reads.slice(readCount).some(read => read.id === second.row.id && read.requests.includes(approve.id)))
    assert.equal(await submit.isDisabled(), true)
    assert.equal(await button(target, '拒绝').isDisabled(), true)
    assert.equal(posts.length, 1)

    await page.reload()
    await verify.waitFor()
    assert.equal(await submit.isDisabled(), true)
    assert.equal(await button(target, '拒绝').isDisabled(), true)
    assert.equal(posts.length, 1)

    const replacement = approval('替换后的新请求')
    second.requests = [replacement]
    await verify.tap()
    await target.waitFor({ state: 'detached' })
    await page.getByText(/原请求已失效/).waitFor()
    await card(page, replacement).waitFor()
    assert.deepEqual(posts.map(post => post.body.requestId), [approve.id])
    await page.close()
  }
  {
    const { page, second, approve, posts } = await scene()
    const shortcut = await openQuick(page, second)
    const replacement = approval('点击待办前出现的新请求')
    second.requests = [replacement]
    await shortcut.tap()
    await page.getByText(/原请求已失效/).waitFor()
    await card(page, replacement).waitFor()
    assert.equal(await card(page, approve).count(), 0)
    assert.equal(await card(page, replacement).evaluate(element => document.activeElement === element), false)
    const submit = button(card(page, replacement), '批准')
    assert.equal(await submit.isDisabled(), true)
    await button(page, '核对请求').tap()
    await page.waitForFunction(id => document.querySelector(`[data-request-id="${id}"] button.phone-primary`)?.disabled === false, replacement.id)
    assert.deepEqual(posts, [])
    await page.close()
  }
  {
    const { page, second, approve, third, reject, posts } = await scene()
    const shortcut = await openQuick(page, second)
    // A cached actionable row cannot override a fresh read-only detail.
    approve.attentionAccess = 'view'
    await shortcut.tap()
    const target = await checkFocus(page, approve)
    assert.ok(await button(target, '批准').isDisabled())
    assert.ok(await button(target, '拒绝').isDisabled())

    third.row.attentionAccess = 'origin'
    reject.attentionAccess = 'origin'
    reject.collaboration = true
    await button(page, '快速切换会话').tap()
    const origin = page.locator('.quick-panel[open] .quick-row').filter({ hasText: third.row.title })
    await origin.getByText('仅发起浏览器可批准', { exact: true }).waitFor()
    await origin.tap()
    const restricted = await checkFocus(page, reject)
    assert.ok(await button(restricted, '允许本次协作').isDisabled())
    assert.ok(await button(restricted, '拒绝').isEnabled())
    assert.deepEqual(posts, [])
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS mobile inbox exact focus, answers, approvals, access changes, reload after lost receipt and expired target')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
