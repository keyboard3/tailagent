// Run after npm run build. Edge exercises a mocked Windows owner and Mac verification result.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.example.ts.net:10443'
const dist = process.env.TAILAGENT_SMOKE_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const asset = createWebAssets({ dist, windows: true })
const browser = await chromium.launch({ channel: 'msedge' })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const revision = '0123456789abcdef'.repeat(2) + '01234567'
const evidence = '<img src=x onerror="window.reportExecuted=true">\n<span>Safari 观察结果</span>'
const report = {
  outcome: 'reproduced',
  environment: 'macOS 测试环境，Safari 版本由助手报告',
  steps: '打开页面\n触发原来的操作',
  evidence,
  unverified: '其他 Safari 版本，真机录屏',
}

async function scene({ host = 'Windows', supported = true, desktop, blocked, attentionAccess } = {}, check) {
  const page = await browser.newPage({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  const errors = [], posts = []
  const status = { host, mode: 'phone', scope: 's'.repeat(43), generation: randomUUID(),
    trusted: true, workspace: true, paired: false, local: false, changing: false, platforms: false, threadDesktop: true }
  const thread = { id: randomUUID(), title: 'Safari 兼容性反馈', project: 'extension', updatedAt: Date.now() / 1000 }
  const detail = { macVerificationSupported: supported, desktop, blocked, activeId: null, requests: [], settings: {},
    turns: [{ id: 'before', status: 'completed', items: [{ id: 'reply', kind: 'answer', text: '已有会话记录。' }] }] }
  const path = '/api/owner/threads/' + thread.id
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', async route => {
    try {
      const request = route.request()
      const url = new URL(request.url())
      assert.equal(url.origin, origin)
      if (!url.pathname.startsWith('/api/')) return await route.fulfill(await asset(url.pathname))
      if (url.pathname === path && request.method() === 'POST') {
        const body = request.postDataJSON()
        posts.push(body)
        if (body.action === 'send') {
          assert.equal(body.expectedTurnId, 'before')
          assert.ok(body.clientId)
          detail.activeId = 'verify'
          detail.turns.push({ id: 'verify', status: 'inProgress', items: [
            { id: 'request', kind: 'user', text: body.text, clientId: body.clientId },
          ] })
          detail.requests = [{ id: 'mac-check', kind: 'approval', collaboration: true, attentionAccess,
            title: '允许 Mac 协作验证？', detail: 'Safari 测试 <b>只读</b>' }]
          return await route.fulfill({ json: { state: 'accepted', turnId: 'verify' } })
        }
        assert.equal(body.action, 'answer')
        assert.equal(body.requestId, 'mac-check')
        assert.equal(body.turnId, 'verify')
        assert.equal(body.accept, true)
        assert.equal(body.forSession, undefined)
        detail.requests = []
        detail.collaboration = { device: 'MacBook', project: 'extension', state: '验证中', revision, taskId: 'mac-check' }
        return await route.fulfill({ json: { state: 'accepted' } })
      }
      if (url.pathname === path + '/live') {
        return await route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      }
      const json = {
        '/api/owner/status': status,
        '/api/owner/devices': { devices: [], directConnect: true },
        '/api/owner/threads': { threads: [thread] },
        '/api/owner/models': { models: [] },
        '/api/owner/account': { limits: [] },
        [path]: detail,
      }[url.pathname]
      return json ? await route.fulfill({ json }) : await route.fulfill({ status: 404, json: {} })
    } catch (error) {
      errors.push(error)
      await route.abort()
    }
  })
  try {
    await page.goto(origin)
    await page.locator('.phone-thread').filter({ hasText: thread.title }).tap()
    await page.getByText('已有会话记录。', { exact: true }).waitFor()
    await check({ page, detail, posts })
  } finally {
    await page.close()
    assert.deepEqual(errors, [])
  }
}

async function sendTemplate(page, posts) {
  const draft = page.getByRole('textbox', { name: '会话草稿', exact: true })
  const template = button(page, 'Mac 验证模板')
  const original = '原有草稿：检查按钮点击。  '
  await draft.fill(original)
  await template.tap()
  const filled = await draft.inputValue()
  assert.ok(filled.startsWith(original + '\n\n'))
  assert.match(filled, /Safari 只读验证/)
  assert.match(filled, /tailagent_discover_macs/)
  assert.match(filled, /tailagent_verify_macos/)
  assert.match(filled, /不要发送任何秘密或凭证/)
  assert.ok(await template.isDisabled())
  assert.deepEqual(posts, [])
  const edited = filled.replace('[填写需要检查的 Safari 行为和预期结果]', '点击按钮应打开详情。')
  await draft.fill(edited)
  await button(page, '发送消息').tap()
  await page.getByText('Safari 测试 <b>只读</b>', { exact: true }).waitFor()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].text, edited)
  assert.equal(await template.count(), 0)
}

try {
  await scene({}, async ({ page, detail, posts }) => {
    await sendTemplate(page, posts)
    await button(page, '允许本次协作').tap()
    await page.getByText('Mac 协作 · MacBook · 验证中', { exact: true }).waitFor()
    assert.equal(posts.length, 2)
    detail.activeId = null
    detail.turns.at(-1).status = 'completed'
    detail.collaboration = { ...detail.collaboration, state: '已返回报告', child: 'mac-child', report }
    await page.getByLabel('重新同步会话').tap()
    await page.getByText('Mac 协作 · MacBook · 已返回报告', { exact: true }).tap()
    const card = page.getByRole('region', { name: 'Mac 协作' })
    await card.getByText('报告称已复现', { exact: true }).waitFor()
    for (const value of [report.environment, report.steps, evidence, report.unverified, 'extension · ' + revision, 'Mac 会话 mac-child']) {
      await card.getByText(value, { exact: true }).waitFor()
    }
    await card.getByText(/Mac 助手自述/).waitFor()
    assert.equal(await card.locator('img, span').count(), 0)
    assert.equal(await page.evaluate(() => window.reportExecuted), undefined)
    assert.equal(posts.length, 2)
    if (process.env.COLLAB_SCREENSHOT) {
      detail.collaboration.report = { outcome:'inconclusive', environment:'模拟 macOS，未启动 Safari',
        steps:'检查详情按钮的点击事件和触摸事件。', evidence:'按钮只监听了鼠标按下事件，尚未观察到触屏上的实际表现。',
        unverified:'在 Safari 中轻触按钮能否打开详情。' }
      await page.getByLabel('重新同步会话').tap()
      await card.getByText('报告称无法判定', {exact:true}).waitFor()
      await card.scrollIntoViewIfNeeded()
      await card.screenshot({path:process.env.COLLAB_SCREENSHOT})
    }
  })
  await scene({ attentionAccess: 'origin' }, async ({ page, posts }) => {
    await sendTemplate(page, posts)
    assert.ok(await button(page, '允许本次协作').isDisabled())
    assert.ok(await button(page, '拒绝').isEnabled())
    assert.equal(posts.length, 1)
  })
  for (const options of [{ supported: false }, { host: 'Mac' }, { blocked: '只读会话' },
    { desktop: { phase: 'desktop', canSend: true, message: '由桌面控制' } }]) {
    await scene(options, async ({ page, posts }) => {
      assert.equal(await button(page, 'Mac 验证模板').count(), 0)
      assert.deepEqual(posts, [])
    })
  }
  console.log('PASS Mac verification draft, approval, self-reported evidence and capability gates')
} finally {
  await browser.close()
}
