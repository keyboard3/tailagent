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
const second = { key: 'next', title: '是否部署？', options: ['部署'] }
function packet(questions, answers) {
  return '<send_user_message_question_reply>\n' + JSON.stringify(questions.map((q, index) => ({
    questionItemId: JSON.stringify(['request_user_input_async', 'msg', index]), question: q.title, answer: answers[index],
  }))) + '\n</send_user_message_question_reply>'
}
async function scene(answer, desktop = false, live = false) {
  const profile = desktop ? { viewport: { width: 1200, height: 850 } } : devices['Pixel 7']
  const page = await browser.newPage({ ...profile, deviceScaleFactor: 1, serviceWorkers: 'block' })
  const row = { id: randomUUID(), title: '测试会话', project: '模拟项目', updatedAt: Date.now() / 1000 }
  const status = { mode: 'phone', host: 'Mac', generation: randomUUID(), scope: 'm'.repeat(43), paired: true, trusted: true }
  const calls = []
  const turn = { id: randomUUID(), status: 'completed', items: [
    { id: 'prior', kind: 'user', text: '普通用户消息' },
    { id: 'answer', kind: 'user', text: '', replies: [{ key: 'prev', question: 'PC 进度文字目前多为 12–13px。我建议调到 14–15px，手机保持原样。按 AGENTS.md，这项新增的外部仓库改动是否随本轮一起测试、推送和部署？', answer: '一起调整并部署' }] },
    ...(answer.text?.startsWith('正文大小') ? [{id:'note',kind:'progress',text:'同步本次进度'}] : []),
    { id: 'msg', kind: 'answer', text: '', ...answer },
  ] }
  if (answer.questions && answer.followup) turn.items.push(answer.followup)
  const turns = [turn]
  const request = { id: 'question', kind: 'question', title: '部署前选择操作', detail: '上次已提交',
    questions: [{ id: 'q1', question: '下一步？', other: true, options: [
      { label: '执行', description: '推送到主分支' }, { label: '检查会话', description: '只读查看记录' },
    ] }] }
  if (live === 'multiple') request.questions.push({ id: 'q2', question: '是否部署？', options: [{ label: '部署' }] })
  if (live === 'approval' || live === 'session') Object.assign(request, { canAcceptForSession: live === 'session', kind: 'approval', title: '允许测试操作？', questions: undefined })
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
  assert.deepEqual(sizes, desktop ? [15, 15] : [13, 14])
  assert.equal(await measure(group.locator('.question-replies dt')), desktop ? 14 : 12)
  if (desktop && answer.text?.startsWith('正文大小') && process.env.TAILAGENT_REPLY_PREVIEW) {
    await group.locator('.question-replies').screenshot({path:process.env.TAILAGENT_REPLY_PREVIEW})
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
  const check = async text => {
    await page.getByText('已收到选择', { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.equal(await page.locator('.confirm-reply').count(), 0)
    if (typeof text === 'string') assert.equal(calls[0].text, text)
    else assert.deepEqual(calls[0].answers, text)
    assert.equal(await draft.inputValue(), '不要覆盖这条草稿')
    await page.close()
  }
  return { page, calls, check }
}
try {
  const push = '下一步建议推送这两个提交到远端 main，随后分别安排 Windows 和 Mac 升级及真机验收。'
  for (const desktop of [false, true]) {
    const text = '| 提交 | 内容 |\n|---|---|\n| `8206651` | R1–R6 功能及测试 |\n| `a75a102` | 中英文 README |\n\n**当前 main 分支领先远端 2 个提交，尚未推送或部署。**\n\n' + push
    const { page, check } = await scene({ text }, desktop)
    assert.equal(await page.locator('.quick-agree').count(), 1)
    assert.equal(await page.locator('table .quick-agree, .suggestion-actions').count(), 0)
    const sentence = page.locator('.markdown p').filter({ hasText: push })
    const button = sentence.getByRole('button', { name: '采用', exact: true })
    assert.equal(await button.evaluate(el => el.previousSibling.textContent), push)
    if (process.env.INLINE_PREVIEW) await page.locator('[data-message="msg"] .markdown').screenshot({
      path: '.tmp/inline-' + (desktop ? 'desktop' : 'mobile') + '.png',
    })
    await button.click()
    await check('同意：' + push)
  }
  for (const desktop of [false, true]) {
    const { page, check } = await scene({ text: '本轮验证完成。\n\n**下一轮建议进入 R5「首次连接」**，重点完善环境检查、手机扫码连接和故障诊断。' }, desktop)
    assert.deepEqual(await page.locator('.markdown .quick-agree').allTextContents(), ['采用'])
    await page.locator('.quick-agree').click()
    await check('同意：下一轮建议进入 R5「首次连接」，重点完善环境检查、手机扫码连接和故障诊断。')
  }
  for (const [text, index, expected] of [
    ['下一阶段建议补充测试。接下来建议完善文档。', 2, '全部同意：\n- 下一阶段建议补充测试。\n- 接下来建议完善文档。'],
    ['建议如下：\n\n- 补充测试\n- 完善文档', 1, '只同意这一项：完善文档'],
    ['下一步建议：\n\n1. 补充测试\n2. 完善文档', 2, '全部同意：\n- 补充测试\n- 完善文档'],
  ]) {
    const { page, check } = await scene({ text })
    const buttons = page.locator('.quick-agree')
    assert.equal(await buttons.count(), 3)
    assert.deepEqual(await buttons.allTextContents(), ['采用', '采用', '全部采用'])
    const nearby = await page.locator('.markdown .quick-agree').evaluateAll(nodes => nodes.map(el => el.previousSibling.textContent))
    assert.match(nearby[0], /补充测试。?$/)
    assert.match(nearby[1], /完善文档。?$/)
    await buttons.nth(index).evaluate(el => { el.click(); el.click() })
    await check(expected)
  }
  {
    const { page, check } = await scene({ text: '建议二选一：\n\n- 使用本地服务\n- 使用云服务' })
    assert.equal(await page.locator('.quick-agree').count(), 2)
    assert.deepEqual(await page.locator('li .quick-agree').allTextContents(), ['采用', '采用'])
    await page.locator('.quick-agree').last().click()
    await check('选择：使用云服务')
  }
  for (const [text, expected] of [
    ['我建议先检查记录。检查通过后推送主分支。', '同意：我建议先检查记录。'],
    ['是否删除旧备份？\n请选择\nA1：检查后执行\nA2：检查记录', 'A1 检查后执行'],
    ['我建议下一步补充测试。', '同意：我建议下一步补充测试。'],
    ['请选择\nA1：继续\nA2：检查记录', 'A1 继续'],
    ['是否删除旧备份？\n' + '这是说明\n'.repeat(12) +
      '请选择\nA1：执行迁移\n仅在演练环境，先备份\nA2：稍后处理', 'A1 执行迁移\n仅在演练环境，先备份'],
  ]) {
    const { page, check } = await scene({ text })
    await page.locator('.quick-agree').first().click()
    await check(expected)
  }
  for (const desktop of [false, true]) {
    const { page, check } = await scene({ text: choices }, desktop)
    const buttons = page.locator('.quick-agree')
    assert.equal(await buttons.count(), 2)
    await buttons.nth(desktop ? 1 : 0).evaluate(el => { el.click(); el.click() })
    await check(desktop ? 'D1-C 只快进更新 main 并推送' : 'A1 检查现有会话')
  }
  for (const [text, count, index, expected] of [
    ['还需要确定保存策略。\n\n- **D1（推荐）**：保留图片。\n- **D2**：到期删除。\n\n已记录。', 1, 0, 'D1 保留图片。'],
    ['- **D2**：到期删除。\n- **D1** (推荐)：保留图片。', 1, 0, 'D1 保留图片。'],
    ['请选择：\n\n- D1（推荐）：保留图片。\n- D2（不推荐）：到期删除。', 1, 0, 'D1 保留图片。'],
    ['- D1（推荐）：运行 `npm test`\n- D2：跳过测试。', 1, 0, 'D1 运行 npm test'],
    ['1. 到期删除。\n2. （推荐）：保留图片。', 1, 0, '2 保留图片。'],
    ['1. **D1（推荐）**：保留图片。\n2. D2：到期删除。', 1, 0, 'D1 保留图片。'],
    ['- 到期删除。\n- 保留图片。（推荐）', 1, 0, '选择：保留图片。'],
    ['请选择：\n\n- **D1（推荐）**：保留图片。\n- **D2**：到期删除。\n\n已记录。', 2, 1, 'D2 到期删除。'],
    ['请选择：\nD1（推荐）：保留图片。\nD2：到期删除。', 2, 0, 'D1 保留图片。'],
  ]) {
    const { page, check } = await scene({ text })
    const buttons = page.locator('.quick-agree')
    assert.deepEqual(await buttons.allTextContents(), Array(count).fill('采用'), text)
    if (text.includes('- **D1')) assert.equal(await page.locator('li').filter({ hasText: '保留图片' }).locator('.quick-agree').count(), 1)
    await buttons.nth(index).click()
    await check(expected)
  }
  for (const text of [
    '- D1（不推荐）：保留图片。\n- D2：到期删除。',
    '- D1（推荐）：保留图片。\n- D1：到期删除。',
    '- D1（推荐）：保留图片。\n  - D2：到期删除。',
    '- `D1（推荐）`：保留图片。\n- D2：到期删除。',
    '> - D1（推荐）：保留图片。\n> - D2：到期删除。',
    '~~~\n- D1（推荐）：保留图片。\n- D2：到期删除。\n~~~',
    '| 建议 | 结果 |\n|---|---|\n| 我建议推送代码。 | R1–R6 功能及测试 |',
    'R1–R6 功能及测试\n\n本轮已完成。',
    '下一步建议如下：\n\n~~~text\n我建议推送 main。\n~~~',
    '下一步建议：\n\nR1–R6 功能及测试',
    '下一步建议：\n\n> 我建议推送 main。',
    '> 我建议提交代码。\n\n~~~\nA1 推送\n~~~',
    '本轮已完成环境检查、手机扫码连接和故障诊断。',
    '下一轮不建议部署。此前建议已处理。',
    '下一轮建议使用本地服务或者云服务。',
    '建议如下：\n\n- 补充测试\n- [检查文档](https://example.com)',
  ]) {
    const { page } = await scene({ text })
    assert.equal(await page.locator('.quick-agree').count(), 0)
    await page.close()
  }
  {
    const { page, check } = await scene({ questions: [question] })
    await page.locator('.phone-choice').last().evaluate(el => { el.click(); el.click() })
    await check(packet([question], [question.options[1]]))
  }
  for (const followup of [
    { id: 'next', kind: 'answer', text: '已完成' },
    { id: 'next', kind: 'user', text: '已回答' },
  ]) {
    const { page, calls } = await scene({ questions: [question], followup })
    await page.locator('.phone-questions').waitFor()
    assert.equal(await page.locator('.phone-choice').count(), 0)
    assert.equal(calls.length, 0)
    await page.close()
  }
  for (const custom of [false, true]) {
    const questions = [question, second]
    const { page, check, calls } = await scene({ questions })
    if (custom) await page.getByPlaceholder('或填写其他回答').first().fill(question.options[1])
    else await page.locator('.phone-choice').nth(1).click()
    assert.equal(calls.length, 0)
    await page.locator('.phone-choice').last().click()
    if (custom) {
      assert.equal(calls.length, 0)
      await page.getByRole('button', { name: '提交回答' }).click()
    }
    await check(packet(questions, [question.options[1], '部署']))
  }
  for (const [index, answer] of ['执行', '检查会话'].entries()) {
    const { page, check } = await scene({ text: '等待选择' }, false, true)
    await page.locator('.phone-answer-option input').nth(index).click()
    await check({ q1: answer })
  }
  for (const custom of [false, true]) {
    const { page, check, calls } = await scene({ text: '等待选择' }, false, 'multiple')
    if (custom) await page.getByPlaceholder('或填写其他回答').fill('执行')
    else await page.locator('.phone-answer-option input').first().click()
    assert.equal(calls.length, 0)
    await page.locator('.phone-answer-option input').last().click()
    if (custom) {
      assert.equal(calls.length, 0)
      await page.getByRole('button', { name: '提交回答' }).click()
    }
    await check({ q1: '执行', q2: '部署' })
  }
  for (const choice of ['批准', '拒绝', '本次会话允许']) {
    const session = choice === '本次会话允许'
    const { page, calls } = await scene({ text: '测试审批' }, false, session ? 'session' : 'approval')
    assert.equal(await page.getByRole('button', { name: '本次会话允许' }).count(), Number(session))
    await page.getByRole('button', { name: choice, exact: true }).click()
    await page.getByText('已收到选择', { exact: true }).waitFor()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].accept, choice !== '拒绝')
    assert.equal(calls[0].forSession, session ? true : undefined)
    await page.close()
  }
  for (const desktop of [false, true]) {
    const text = '正文大小\n\n| 状态 | 设备 |\n|---|---|\n| 正常运行 | 本机 |\n\n~~~text\n主机 ─── 工作台\n~~~\n\n~~~mermaid\nflowchart LR\n A[主机] --> B[工作台]\n~~~'
    const { page } = await scene({ text }, desktop)
    const scope = page.locator('.phone-message--answer .markdown')
    await scope.locator('svg text').first().waitFor()
    await page.locator('.phone-progress-note summary').click()
    const progress = await page.locator('.phone-progress-note .markdown p').evaluate(el=>getComputedStyle(el).fontSize)
    assert.equal(progress,desktop?'15px':'13px')
    console.log('progress',progress)
    const sizes = await scope.evaluate(root => {
      const size = s => parseFloat(getComputedStyle(root.querySelector(s)).fontSize)
      return ['p', 'td', 'pre code', 'svg text'].map(size)
    })
    console.log(desktop ? 'desktop' : 'mobile', 'body/table/diagram/mermaid', sizes)
    assert.deepEqual(sizes, [15, 13, 13, 13])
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
    if (process.env.TAILAGENT_PREVIEW) {
      await scope.screenshot({ path: '.tmp/' + (desktop ? 'desktop' : 'mobile') + '-diagram.png' })
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS direct card replies, custom answers, approval, draft, sizing and duplicate guard')
} finally {
  if (errors.length) console.error(errors[0])
  await browser.close()
}
