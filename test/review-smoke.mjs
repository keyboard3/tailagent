// Run after npm run build. Edge mobile emulation uses an in-memory host.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.invalid'
const asset = createWebAssets({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), windows: true })
const browser = await chromium.launch({ channel: 'msedge' })
const errors = []
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const draft = page => page.getByLabel('会话草稿', { exact: true })
const review = page => page.locator('.task-review')
const ordinaryDraft = '保留给下一轮的普通草稿'
const task = '请检查交付内容'
const feedback = '请补充异常分支的验证'

async function scene({ loseFeedback = false } = {}) {
  const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43),
    paired: true, trusted: true, workspace: true, activityRevision: 1 }
  const row = { id: randomUUID(), title: '手机验收测试', project: '验收演示', updatedAt: Date.now() / 1000 }
  const previous = { id: randomUUID(), status: 'completed', items: [
    { id: randomUUID(), kind: 'answer', text: '已有会话记录。' },
  ] }
  const turnId = randomUUID()
  const replyId = randomUUID()
  const posts = []
  const turns = [previous]
  let result
  const page = await browser.newPage({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      if (req.method() === 'GET' && !url.pathname.startsWith('/api/')) return await route.fulfill(await asset(url.pathname))
      const path = url.pathname.replace(/^\/api\/owner/, '')
      if (path === '/threads/' + row.id && req.method() === 'POST') {
        const body = req.postDataJSON()
        posts.push(body)
        if (body.action === 'send' && !result) {
          assert.equal(body.text, task)
          assert.equal(body.review, true)
          assert.equal(body.expectedTurnId, previous.id)
          assert.ok(body.clientId)
          const user = { id: randomUUID(), kind: 'user', text: task, clientId: body.clientId }
          turns.push({ id: turnId, status: 'completed', items: [
            user, { id: replyId, kind: 'answer', text: '交付检查已完成。' },
          ], edits: { limited: false, files: [
            { afterItemId: replyId, path: 'deliverable.txt', kind: 'add', text: '+内容已更新', truncated: false },
          ] } })
          result = { turnId, state: 'pending', replyId, checks: [{ label: '测试', state: 'passed' }] }
          row.reviewPending = true
          status.activityRevision++
          return await route.fulfill({ json: { state: 'accepted', turnId } })
        }
        assert.equal(result?.state, 'pending')
        assert.equal(body.expectedTurnId, result.turnId)
        if (body.action === 'send') {
          assert.equal(body.reviewOf, turnId)
          assert.equal(body.text, feedback)
          assert.ok(body.clientId)
          if (loseFeedback) return await route.abort('failed')
          const nextId = randomUUID(), reply = randomUUID()
          turns.push({ id: nextId, status: 'completed', items: [
            { id: randomUUID(), kind: 'user', text: feedback, clientId: body.clientId },
            { id: reply, kind: 'answer', text: '已补充异常分支。' },
          ] })
          result = { turnId: nextId, state: 'pending', replyId: reply, checks: [] }
          status.activityRevision++
          return await route.fulfill({ json: { state: 'accepted', turnId: nextId } })
        }
        assert.equal(body.action, 'review')
        assert.equal(body.decision, 'accept')
        result.state = 'accepted'
        delete row.reviewPending
        status.activityRevision++
        return await route.fulfill({ json: { state: 'confirmed' } })
      }
      if (path.endsWith('/live')) return await route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      const json = {
        '/status': status,
        '/threads': { threads: [row], activityRevision: status.activityRevision },
        ['/threads/' + row.id]: { turns, requests: [], activeId: null, settings: {}, reviewSupported: true, review: result,
          activityRevision: status.activityRevision },
        '/models': { models: [] }, '/account': { limits: [] }, '/devices': { devices: [], directConnect: false },
      }[path]
      return json ? await route.fulfill({ json }) : await route.fulfill({ status: 404, json: {} })
    } catch (error) {
      errors.push(error)
      await route.abort()
    }
  })
  await page.goto(origin)
  await page.locator('.phone-thread').filter({ hasText: row.title }).tap()
  await draft(page).fill(task)
  await page.getByRole('checkbox', { name: '完成后验收', exact: true }).check()
  await button(page, '发送消息').tap()
  await page.getByText('交付检查已完成。', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="会话草稿"]')?.value === '')
  assert.equal(posts.length, 1)
  return { page, posts, row }
}

async function openReview(page, title) {
  await button(page, '快速切换会话').tap()
  const shortcut = page.locator('.quick-panel[open] .quick-row').filter({ hasText: title })
  await shortcut.getByText('待验收', { exact: true }).waitFor()
  await shortcut.tap()
  await button(review(page), '确认完成').waitFor()
}

try {
  {
    const { page, posts, row } = await scene()
    await openReview(page, row.title)
    await page.waitForFunction(() => document.activeElement?.matches('.task-review'))
    await review(page).getByText(/测试/).waitFor()
    await review(page).getByText(/通过/).waitFor()
    await review(page).locator('.changes summary').tap()
    await review(page).getByText('deliverable.txt', { exact: true }).waitFor()
    if (process.env.REVIEW_SCREENSHOT) await page.screenshot({ path: process.env.REVIEW_SCREENSHOT })
    assert.equal(posts.length, 1, '查看回复和结果不应自动确认')
    await page.reload()
    await openReview(page, row.title)
    assert.equal(posts.length, 1, '刷新后仍须用户确认')
    await button(review(page), '确认完成').tap()
    await review(page).getByText('已验收', { exact: true }).waitFor()
    assert.equal(posts.length, 2)
    await page.close()
  }
  {
    const { page, posts, row } = await scene()
    await openReview(page, row.title)
    await draft(page).fill(ordinaryDraft)
    await button(review(page), '退回修改').tap()
    const send = button(review(page), '发送修改意见')
    assert.ok(await send.isDisabled())
    await review(page).getByLabel('修改意见', { exact: true }).fill(feedback)
    await send.tap()
    await page.getByText('已补充异常分支。', { exact: true }).waitFor()
    await review(page).getByText('未找到可核实的验证记录。').waitFor()
    assert.equal(await draft(page).inputValue(), ordinaryDraft)
    await button(review(page), '确认完成').tap()
    await review(page).getByText('已验收', { exact: true }).waitFor()
    assert.equal(posts.length, 3)
    assert.notEqual(posts[1].reviewOf, posts[2].expectedTurnId)
    await page.close()
  }
  {
    const { page, posts, row } = await scene({ loseFeedback: true })
    await openReview(page, row.title)
    await draft(page).fill(ordinaryDraft)
    await button(review(page), '退回修改').tap()
    await review(page).getByLabel('修改意见', { exact: true }).fill(feedback)
    await button(review(page), '发送修改意见').tap()
    await page.waitForFunction(() => {
      const panel = document.querySelector('.task-review')
      if (!panel) return false
      const send = [...panel.querySelectorAll('button')].find(button => button.textContent.trim() === '发送修改意见')
      return /回执|核对|状态未知/.test(panel.textContent) && (!send || send.disabled)
    })
    assert.equal(posts.length, 2, '丢失回执后仍只发送一次')
    assert.equal(await draft(page).inputValue(), ordinaryDraft)
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS mobile task review, reload, explicit acceptance and uncertain feedback receipt')
} finally {
  await browser.close()
}
