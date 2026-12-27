// Exercise App.vue with the local HTTP gateway fixture. No Desktop or real sessions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { mobileServer } from '../src/http.mjs'

const id = randomUUID()
const turns = []
const sent = []
function add(item) {
  const turn = { id: randomUUID(), status: 'completed', items: [{ id: randomUUID(), kind: 'answer', text: '', ...item }] }
  turns.push(turn)
  return turn.id
}
add({kind:'progress',text:'本轮进度'})
const first = add({ questions: [
  { key: 'q1', title: '要执行哪些操作？', options: ['推送到 main', '跳过'] },
  { key: 'q2', title: '发布到哪里？', options: ['部署到 Mac', '稍后再说'] },
] })
const records = await mkdtemp(join(tmpdir(), 'desktop-card-'))
const server = mobileServer({
  projects: async () => ({ projects: [] }),
  list: async () => ({ threads: [{ id, title: '本地测试', project: '/mock', updatedAt: Date.now() / 1000 }], nextCursor: null }),
  history: async () => ({ turns, writable: true, reason: '', nextCursor: null }),
  replies: async () => ({ now: Date.now(), replies: [] }),
  send: async (threadId, message) => {
    assert.equal(threadId, id)
    sent.push(message)
    const user = { id: randomUUID(), kind: 'user', clientId: message.clientId, text: '收到选择' }
    add({ text: sent.length === 1 ? '下一步建议\n\n- **A1** 提交并推送代码\n- **B1** 检查记录' : '测试完成' })
    turns.at(-1).items.unshift(user)
    return { state: 'accepted' }
  },
}, { records, interval: 100 })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error))
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.locator('.thread-button').first().click()
  const draft = page.locator('footer textarea')
  await draft.fill('保留草稿')
  await page.locator('.phone-choice').filter({ hasText: '推送到 main' }).click()
  assert.equal(sent.length, 0)
  await page.locator('.phone-choice').filter({ hasText: '部署到 Mac' }).click()
  await page.locator('.quick-agree').first().waitFor()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].expectedTurnId, first)
  assert.deepEqual(JSON.parse(sent[0].text.split('\n')[1]).map(q => q.answer), ['推送到 main', '部署到 Mac'])
  const next = turns.at(-1).id
  await page.locator('.quick-agree').first().evaluate(el => { el.click(); el.click() })
  await page.getByText('测试完成', { exact: true }).waitFor()
  const pixels = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  assert.equal(await pixels(page.locator('.progress-message .markdown p').first()), 13)
  assert.equal(await pixels(page.locator('.user-message .user-bubble').last()), 15)
  assert.equal(await pixels(page.getByText('测试完成', { exact: true })), 15)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].expectedTurnId, next)
  assert.equal(sent[1].text, 'A1 提交并推送代码')
  assert.equal(await draft.inputValue(), '保留草稿')
  assert.deepEqual(errors, [])
  console.log('OK Desktop questions and suggestions sent once, draft preserved')
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  await rm(records, { recursive: true, force: true })
}
