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
const choices = '此前已完成部署。\n\n下一步建议\n\n- **A1** 检查现有会话\n- **D1-C** 只快进更新 main 并推送'
const question = { key: 'q', title: '部署前做什么？', options: ['检查会话', '提交并推送改动'] }
async function scene(answer, desktop = false, live = false) {
  const profile = desktop ? { viewport: { width: 1200, height: 850 } } : devices['Pixel 7']
  const page = await browser.newPage({ ...profile, deviceScaleFactor: 1, serviceWorkers: 'block' })
  const row = { id: randomUUID(), title: '测试会话', project: '模拟项目', updatedAt: Date.now() / 1000 }
  const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43), paired: true, trusted: true }
  const calls = []
  const turn = { id: randomUUID(), status: 'completed', items: [
    { id: 'prior', kind: 'user', text: '普通用户消息' },
    { id: 'answer', kind: 'user', text: '', replies: [{ key: 'prev', question: '之前的选择？', answer: '保留全部项目' }] },
    { id: 'msg', kind: 'answer', text: '', ...answer },
  ] }
  const turns = [turn]
  const request = { id: 'question', kind: 'question', title: '部署前选择操作', detail: '上次已提交',
    questions: [{ id: 'q1', question: '下一步？', other: true, options: [
      { label: '执行', description: '推送到主分支' }, { label: '检查会话', description: '只读查看记录' },
    ] }] }
  if (live === 'approval') Object.assign(request, { kind: 'approval', title: '允许测试操作？', questions: undefined })
  if (live) turn.status = 'inProgress'
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e))
  await page.route('**/*', async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      if (!url.pathname.startsWith('/api/owner/')) return await route.fulfill(await asset(url.pathname))
      const path = url.pathname.slice('/api/owner'.length)
      if (req.method() === 'POST') {
        assert.equal(path, '/threads/' + row.id)
        const payload = req.postDataJSON()
        calls.push(payload)
        assert.equal(payload.action, live ? 'answer' : 'send')
        assert.equal(payload.expectedTurnId, turn.id)
        const next = randomUUID()
        turns.push({ id: next, status: 'completed', items: [
          { id: randomUUID(), clientId: payload.clientId, kind: 'user', text: '已收到选择' },
        ] })
        return await route.fulfill({ json: { state: 'accepted', turnId: next } })
      }
      if (path.endsWith('/live')) return await route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      const json = { '/status': status, '/threads': { threads: [row] }, '/models': { models: [] },
        '/account': { limits: [] }, ['/threads/' + row.id]: { turns, requests: live && !calls.length ? [request] : [], activeId: live && !calls.length ? turn.id : null, settings: {} } }[path]
      assert.ok(json, path)
      return await route.fulfill({ json })
    } catch (e) { errors.push(e); await route.abort() }
  })
  await page.goto(origin)
  await page.locator('.phone-thread').filter({ hasText: row.title }).first().click()
  const draft = page.getByLabel('会话草稿', { exact: true })
  await draft.fill('不要覆盖这条草稿')
  const group = page.locator('.phone-message--user')
  const measure = async locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  const sizes = [await measure(group.locator('.question-replies dd')), await measure(group.getByText('普通用户消息'))]
  console.log(desktop ? 'desktop' : 'mobile', 'selected/normal text', sizes)
  assert.deepEqual(sizes, [13, 14])
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
  const check = async text => {
    await page.getByText('已收到选择', { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].text, text)
    assert.equal(await draft.inputValue(), '不要覆盖这条草稿')
    await page.close()
  }
  return { page, calls, check }
}
try {
  {
    const { page, calls, check } = await scene({ text: '我建议先检查记录。检查通过后推送主分支。' })
    await page.locator('.quick-agree').click()
    await page.locator('section.confirm-reply').getByText(/推送主分支/).waitFor()
    assert.equal(calls.length, 0)
    await page.getByRole('button', { name: '确认发送' }).click()
    await check('同意')
  }
  {
    const { page, calls, check } = await scene({ text: '是否删除旧备份？\n请选择\nA1：检查后执行\nA2：检查记录' })
    await page.locator('.quick-agree').first().click()
    await page.locator('section.confirm-reply').waitFor()
    assert.equal(calls.length, 0)
    await page.locator('.quick-agree').last().click()
    await check('A2 检查记录')
  }
  {
    const { page, check } = await scene({ text: choices })
    const buttons = page.locator('.quick-agree')
    assert.equal(await buttons.count(), 2)
    await buttons.first().evaluate(el => { el.click(); el.click() })
    await check('A1 检查现有会话')
  }
  {
    const { page, check, calls } = await scene({ text: choices }, true)
    const risky = page.locator('.quick-agree').last()
    await risky.click()
    await page.locator('.suggestion-actions .confirm-reply').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    await page.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(calls.length, 0)
    await risky.click()
    const draft = page.getByLabel('会话草稿', { exact: true })
    await draft.fill('已修改的草稿')
    await page.locator('.confirm-reply').waitFor({ state: 'detached' })
    await draft.fill('不要覆盖这条草稿')
    await risky.click()
    await page.getByRole('button', { name: '确认发送' }).evaluate(el => { el.click(); el.click() })
    await check('D1-C 只快进更新 main 并推送')
  }
  {
    const { page, check, calls } = await scene({ questions: [question] })
    await page.getByText(question.options[1], { exact: true }).click()
    await page.locator('.phone-questions .confirm-reply').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(calls.length, 0)
    await page.getByRole('button', { name: '确认发送' }).click()
    await check('<send_user_message_question_reply>\n' + JSON.stringify([{
      questionItemId: JSON.stringify(['request_user_input_async', 'msg', 0]), question: question.title, answer: question.options[1],
    }]) + '\n</send_user_message_question_reply>')
  }
  {
    const { page, check } = await scene({ text: '我建议下一步补充测试。' })
    await page.locator('.quick-agree').click()
    await check('同意')
  }
  {
    const { page, calls } = await scene({ text: '请选择\nA1：继续\nA2：检查记录' })
    await page.locator('.quick-agree').first().click()
    await page.locator('.suggestion-actions .confirm-reply').waitFor()
    assert.equal(calls.length, 0)
    await page.close()
  }
  {
    const { page } = await scene({ text: '> 我建议提交代码。\n\n~~~\nA1 推送\n~~~' })
    assert.equal(await page.locator('.quick-agree').count(), 0)
    await page.close()
  }
  {
    const { page, calls } = await scene({ text: '等待选择' }, false, true)
    const risky = page.locator('.phone-answer-option input').first()
    await risky.click()
    const inline = page.locator('.phone-request .confirm-reply')
    await inline.getByText(/推送到主分支/).waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    await page.getByPlaceholder('或填写其他回答').fill('检查记录')
    await inline.waitFor({ state: 'detached' })
    await risky.click()
    assert.equal(calls.length, 0)
    await page.getByRole('button', { name: '确认发送' }).click()
    await page.getByText('已收到选择', { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].answers, { q1: '执行' })
    await page.close()
  }
  {
    const { page, check } = await scene({ text: '是否删除旧备份？\n' + '这是说明\n'.repeat(12) +
      '请选择\nA1：执行迁移\n仅在演练环境，先备份\nA2：稍后处理' })
    await page.locator('.quick-agree').first().click()
    await page.locator('.suggestion-actions .confirm-reply').getByText(/仅在演练环境/).waitFor()
    await page.getByRole('button', { name: '确认发送' }).click()
    await check('A1 执行迁移\n仅在演练环境，先备份')
  }
  {
    const { page, check } = await scene({ questions: [question] })
    await page.locator('.phone-choice').last().click()
    await page.locator('.phone-choice').first().click()
    await check('<send_user_message_question_reply>\n' + JSON.stringify([{
      questionItemId: JSON.stringify(['request_user_input_async', 'msg', 0]), question: question.title, answer: question.options[0],
    }]) + '\n</send_user_message_question_reply>')
  }
  {
    const { page, calls } = await scene({ text: '等待选择' }, false, true)
    await page.locator('.phone-answer-option input').last().click()
    await page.getByText('已收到选择', { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].answers, { q1: '检查会话' })
    await page.close()
  }
  for (const accept of [true, false]) {
    const { page, calls } = await scene({ text: '测试审批' }, false, 'approval')
    await page.getByRole('button', { name: '批准', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '确认发送选择' })
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(calls.length, 0)
    if (accept) {
      await page.getByRole('button', { name: '批准', exact: true }).click()
      await dialog.getByRole('button', { name: '确认发送' }).click()
    } else await page.getByRole('button', { name: '拒绝', exact: true }).click()
    await page.getByText('已收到选择', { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].accept, accept)
    await page.close()
  }
  for (const desktop of [false, true]) {
    const text = '正文大小\n\n| 状态 | 设备 |\n|---|---|\n| 正常运行 | 本机 |\n\n~~~text\n主机 ─── 工作台\n~~~\n\n~~~mermaid\nflowchart LR\n A[主机] --> B[工作台]\n~~~'
    const { page } = await scene({ text }, desktop)
    const scope = page.locator('.phone-message--answer .markdown')
    await scope.locator('svg text').first().waitFor()
    const sizes = await scope.evaluate(root => {
      const size = s => parseFloat(getComputedStyle(root.querySelector(s)).fontSize)
      return ['p', 'td', 'pre code', 'svg text'].map(size)
    })
    console.log(desktop ? 'desktop' : 'mobile', 'body/table/diagram/mermaid', sizes)
    assert.ok(sizes.slice(1).every(size => size === sizes[0] - 2))
    const density = await scope.evaluate(root => {
      const table = root.querySelector('table')
      const svg = root.querySelector('svg')
      const labels = Array.from(svg.querySelectorAll('text'))
      const bounds = svg.getBoundingClientRect()
      if (!labels.every(el => {
        const r = el.getBoundingClientRect()
        return r.left >= bounds.left - 1 && r.right <= bounds.right + 1 && r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1
      })) throw Error('diagram label outside the viewport')
      const width = () => table.querySelector('tr').getBoundingClientRect().width
      const reduced = width()
      table.style.fontSize = 'calc(1em - 1px)'
      const oneSmaller = width()
      table.style.fontSize = 'inherit'
      const original = width()
      table.style.removeProperty('font-size')
      return { original, oneSmaller, reduced }
    })
    console.log('table widths', density)
    assert.ok(density.reduced < density.oneSmaller && density.oneSmaller < density.original)
    if (process.env.MOBIDESK_PREVIEW) {
      await scope.screenshot({ path: '.tmp/' + (desktop ? 'desktop' : 'mobile') + '-diagram.png' })
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS suggestion cards, cancellation, confirmation, draft, sizing and duplicate guard')
} finally {
  if (errors.length) console.error(errors[0])
  await browser.close()
}
