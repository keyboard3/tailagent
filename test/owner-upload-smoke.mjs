// Run after npm run build. All requests stay inside the Playwright fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const origin = 'https://relay.invalid'
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const asset = createWebAssets({ dist, windows: true })
const status = {
  host: 'Windows', mode: 'phone', generation: randomUUID(), scope: 'm'.repeat(43),
  canChooseAccess: true, paired: true, trusted: true, local: false, changing: false, platforms: false,
}
const project = { key: 'p'.repeat(22), name: '模拟项目', parent: '工作区', source: 'fixture' }
const row = { id: randomUUID(), title: '已有会话', project: project.name, updatedAt: Date.now() / 1000 }
const created = { ...row, id: randomUUID(), title: '新会话' }
const threads = [row]
const initialTurn = randomUUID()
const activeTurn = randomUUID()
const history = new Map([[row.id, [{ id: initialTurn, status: 'completed', items: [] }]]])
const threadPath = '/threads/' + row.id
const submissions = []
const errors = []
const rejection = '模拟附件提交失败'
const image = { name: '图片.png', mimeType: 'image/png', buffer: await readFile(dist + 'icon-180.png') }
const doc = { name: '说明.txt', mimeType: 'text/plain', buffer: Buffer.from('附件内容') }
const notes = { name: '补充.md', mimeType: 'text/markdown', buffer: Buffer.from('补充内容') }

async function submit(route, path) {
  const request = route.request()
  const type = request.headers()['content-type']
  assert.match(type, /^multipart\/form-data; boundary=/)
  const form = await new Response(request.postDataBuffer(), { headers: { 'Content-Type': type } }).formData()
  const files = form.getAll('files')
  assert.deepEqual([...form.keys()], ['payload', ...files.map(() => 'files')])
  const payload = JSON.parse(form.get('payload'))
  assert.ok(payload.clientId)
  assert.ok(!('files' in payload))
  submissions.push({ path, payload, files })

  const creating = path === '/threads'
  if (creating) {
    threads.unshift(created)
    history.set(created.id, [])
  } else if (submissions.length === 2) {
    return route.fulfill({ status: 400, json: { state: 'rejected', message: rejection } })
  }
  const turns = history.get(creating ? created.id : row.id)
  const turnId = creating ? randomUUID() : activeTurn
  if (payload.action !== 'steer') {
    turns.push({ id: turnId, status: creating ? 'completed' : 'inProgress', items: [] })
  }
  turns.at(-1).items.push({
    id: randomUUID(), kind: 'user', clientId: payload.clientId, text: payload.text,
    files: files.map(file => file.name),
  })
  return route.fulfill({ json: { state: 'accepted', threadId: creating ? created.id : row.id, turnId } })
}

async function intercept(route) {
  const request = route.request()
  const url = new URL(request.url())
  assert.equal(url.origin, origin)
  if (!url.pathname.startsWith('/api/owner/')) {
    const { status, headers, body } = await asset(url.pathname)
    return route.fulfill({ status, headers, body })
  }
  const path = url.pathname.slice('/api/owner'.length)
  if (request.method() === 'POST') {
    assert.ok(path === '/threads' || path === threadPath)
    assert.equal(request.headers()['x-owner-generation'], status.generation)
    return submit(route, path)
  }
  assert.equal(request.method(), 'GET')
  if (path.startsWith('/creations/')) return route.fulfill({ json: { state: 'rejected' } })
  if (path === '/status') return route.fulfill({ json: status })
  if (path === '/threads') return route.fulfill({ json: { threads } })
  if (path === '/projects') return route.fulfill({ json: { projects: [project] } })
  if (path === '/models') return route.fulfill({ json: { models: [
    { id:'gpt-6.2-astra', displayName:'GPT-6.2-Astra', efforts:['medium'] },
    { id:'gpt-6.3-astra', displayName:'GPT-6.3-Astra', efforts:['medium','low'] },
  ] } })
  if (path === '/account') return route.fulfill({ json: { limits: [] } })
  if (path.endsWith('/live')) return route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
  const turns = history.get(path.slice('/threads/'.length))
  assert.ok(turns, path)
  const activeId = turns.at(-1)?.id === activeTurn ? activeTurn : null
  return route.fulfill({ json: { turns, activeId, requests: [], settings: { model: null, reasoningEffort: null } } })
}

async function checkSubmission(index, path, expected, attachments) {
  const { path: actualPath, payload, files } = submissions[index]
  assert.equal(actualPath, path)
  const { clientId, ...fields } = payload
  assert.deepEqual(fields, expected)
  assert.equal(files.length, attachments.length)
  for (const [i, file] of files.entries()) {
    assert.equal(file.name, attachments[i].name)
    assert.equal(file.type, attachments[i].mimeType)
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), attachments[i].buffer)
  }
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', async route => {
    try { await intercept(route) }
    catch (error) {
      errors.push(error)
      await route.abort()
    }
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const pick = async (source, files) => {
    await button('添加附件').tap()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(source).tap()])
    await chooser.setFiles(files)
  }
  const draft = page.getByLabel('会话草稿', { exact: true })
  const chips = page.locator('.composer-attachment')
  await page.goto(origin)
  await button('新建会话').tap()
  await page.locator('.new-project').getByText(project.name).waitFor()
  await button('模型，GPT-6.3-Astra').waitFor()
  await button('思考强度，低思考').waitFor()
  await button('模型，GPT-6.3-Astra').tap()
  await button('GPT-6.2-Astra').tap()
  await button('思考强度，中思考').waitFor()
  await page.reload()
  await button('模型，GPT-6.2-Astra').tap()
  await button('GPT-6.3-Astra').tap()
  await button('思考强度，中思考').tap()
  await button('低思考').tap()
  await button('执行权限，完整访问').tap()
  await button('Codex 默认权限').tap()
  await page.getByText(/仅对可信任务开启/).waitFor({ state: 'hidden' })
  await button('执行权限，Codex 默认权限').tap()
  await button('完整访问').tap()
  await page.getByText(/仅对可信任务开启/).waitFor()
  await pick('选择文件', [{name:'示例.patch',mimeType:'text/plain',buffer:Buffer.from('@@ -1 +1 @@\n-old\n+new')}])
  await button('预览 示例.patch').tap()
  const diff = page.getByRole('dialog',{name:'附件差异预览'})
  assert.equal(await diff.locator('code.plus').textContent(),'+new')
  await button('关闭附件差异预览').tap()
  await button('移除 示例.patch').tap()
  await pick('从相册选择', [image, { ...image, name: '移除.png' }])
  await button('移除 移除.png').tap()
  await button('预览 ' + image.name).tap()
  const preview = page.getByRole('dialog', { name: '附件图片预览' })
  await preview.getByRole('img', { name: image.name }).waitFor()
  await page.waitForFunction(() => document.querySelector('.attachment-surface img')?.naturalWidth === 180)
  await button('关闭附件图片预览').tap()
  await button('创建并发送').tap()
  await draft.waitFor()
  await checkSubmission(0, '/threads', { projectKey: project.key, text: '', accessMode: 'full', model:'gpt-6.3-astra', effort:'low' }, [image])
  assert.equal(await chips.count(), 0)

  await button('最近会话').tap()
  await page.locator('[data-group="最近会话"] [data-thread-id="' + created.id + '"]').waitFor()
  await page.locator('.phone-thread').filter({ hasText: row.title }).tap()
  await page.locator('.phone-finished').waitFor()
  const text = '请核对附件'
  await draft.fill(text)
  await pick('选择文件', [doc, notes])
  await button('移除 ' + notes.name).waitFor()
  await button('发送消息').tap()
  await page.getByText(rejection, { exact: true }).waitFor()
  assert.equal(await draft.inputValue(), text)
  assert.equal(await chips.count(), 2)
  await button('发送消息').tap()
  await button('追加给当前轮次').waitFor()
  const send = { action: 'send', text, turnId: null, expectedTurnId: initialTurn }
  await checkSubmission(1, threadPath, send, [doc, notes])
  await checkSubmission(2, threadPath, send, [doc, notes])
  assert.equal(await draft.inputValue(), '')
  assert.equal(await chips.count(), 0)

  await draft.evaluate((el, png) => {
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
    for (const name of ['图片.png', '连续粘贴.png']) {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([bytes], name, { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }
  }, image.buffer.toString('base64'))
  await button('移除 连续粘贴.png').tap()
  await button('预览 ' + image.name).waitFor()
  await button('追加给当前轮次').tap()
  await chips.first().waitFor({ state: 'detached' })
  await checkSubmission(3, threadPath, {
    action: 'steer', text: '', turnId: activeTurn, expectedTurnId: activeTurn,
  }, [image])
  assert.equal(submissions.length, 4)
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.includes('new-project'))
    if (!key) throw Error('Missing persisted project')
    const set = (name, value) => localStorage.setItem(key.replace('new-project', name), value)
    set('writing', 'new')
    set('new-pending', crypto.randomUUID())
    set('new-pending-files', '未发送.png')
    set('new-text', '保留说明')
  })
  await page.reload()
  await page.locator('.new-work').waitFor()
  await page.getByText(/请重新选择附件.*未发送/).waitFor()
  assert.equal(await page.getByLabel('新会话草稿').inputValue(), '保留说明')
  assert.equal(submissions.length, 4)
  assert.deepEqual(errors, [])
  console.log('PASS owner attachment creation, preview, removal, rejected send, retry and steer')
} finally {
  await browser.close()
}
