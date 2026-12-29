// Run after the web build. Edge reads dist locally and every API response is simulated.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const origin = 'https://updates-test.sample.ts.net:10443'
const id = '00000000-0000-4000-8000-000000000000'
const peerId = 'm'.repeat(43)
const installed = 'a'.repeat(40)
const firstLatest = 'b'.repeat(40)
const previous = 'c'.repeat(40)
const newLatest = 'd'.repeat(40)
const threads = [{ id, title: '保留草稿的会话', project: 'sample', updatedAt: 1 }]
const draftText = '这份草稿要保留在浏览器'
const buildDir = process.env.TAILAGENT_UPDATES_TEST_DIST || 'dist'

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] })
try {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  })
  await context.routeWebSocket('**/*', socket => socket.close())
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  const writes = []
  const otherWrites = []
  const reads = []
  const preflights = []
  let access = 200
  let generation = 'first-generation'
  let nextPreflightGeneration = ''
  let restartReads = 0
  const status = {
    managed: true, version: installed, latest: '', previous, phase: 'idle', intent: '',
    message: '', activeCount: 0, canCancel: false, channel: 'main', host: 'Windows',
  }

  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const { pathname: path } = url
    if (url.origin !== origin) return route.abort()
    if (!path.startsWith('/api/')) {
      if (path === '/') {
        const html = await readFile(join(buildDir, 'index.html'), 'utf8')
        return route.fulfill({ contentType: 'text/html', body: html.replace('<html ', '<html data-windows ') })
      }
      return route.fulfill({ path: join(buildDir, path) }).catch(() => route.abort())
    }

    const headers = request.headers()
    const reply = json => route.fulfill({ json })
    if (path === '/api/owner/maintenance') {
      if (request.method() === 'GET') {
        reads.push(headers['x-mobile-request'])
        if (access !== 200) return route.fulfill({ status: access })
        if (status.intent === 'restart') {
          restartReads += 1
          if (restartReads === 2) return route.abort('failed')
          if (restartReads === 3) Object.assign(status, { phase: 'verifying', message: '验证 Relay 连接。' })
          if (restartReads >= 4) Object.assign(status, { phase: 'idle', intent: '', message: '重启已完成。' })
        }
        return reply(status)
      }

      const operation = request.postDataJSON()
      writes.push({ operation, mobile: headers['x-mobile-request'], generation: headers['x-owner-generation'], type: headers['content-type'] })
      if (operation.action === 'check') Object.assign(status, { latest: firstLatest, message: '发现可用版本。' })
      if (operation.action === 'update') Object.assign(status, { phase: 'waiting', intent: 'update', activeCount: 2, canCancel: true })
      if (operation.action === 'cancel') Object.assign(status, { phase: 'idle', intent: '', activeCount: 0, canCancel: false, message: '已取消维护等待。' })
      if (operation.action === 'restart') {
        Object.assign(status, { phase: 'restarting', intent: 'restart', message: '' })
        return route.abort('failed')
      }
      if (operation.action === 'rollback') Object.assign(status, { version: previous, previous: installed, phase: 'rolled-back', message: '已恢复上一版本。' })
      return reply(status)
    }
    if (request.method() === 'POST') otherWrites.push(path)
    if (path === '/api/owner/status') {
      if (!headers['x-owner-generation']) {
        if (nextPreflightGeneration) {
          generation = nextPreflightGeneration
          nextPreflightGeneration = ''
        }
        preflights.push({ mobile: headers['x-mobile-request'], generation })
      }
      return reply({ mode: 'phone', host: 'Windows', paired: true, trusted: true, generation, scope: 's'.repeat(43), platforms: true })
    }
    if (path === `/api/owner/via/${peerId}/status`) {
      return reply({ mode: 'desktop', host: 'Mac', delegated: true, role: 'read', generation: 'peer-generation' })
    }
    if (path.endsWith('/platforms')) return reply({ scope: 's'.repeat(43), installed: [] })
    if (path.endsWith('/threads')) return reply({ threads })
    if (path.endsWith('/models')) return reply({ models: [] })
    if (path.endsWith(id)) return reply({ turns: [], requests: [], settings: {} })
    if (path.endsWith('/live')) return route.fulfill({ status: 404 })
    return reply({})
  })

  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const sheet = page.getByRole('dialog', { name: '系统更新', exact: true })
  const close = async () => {
    await button('关闭系统更新', sheet).tap()
    await sheet.waitFor({ state: 'hidden' })
  }
  const open = async () => {
    if (!await button('关闭会话列表').count()) await button('最近会话').tap()
    await button('切换平台').tap()
    await button('系统更新').tap()
    await sheet.waitFor()
  }
  const action = name => button(name, sheet)
  const message = text => sheet.getByText(text, { exact: true }).waitFor()

  await page.goto(origin)
  await page.locator('.phone-thread').first().tap()
  const draft = page.getByLabel('会话草稿')
  await draft.fill(draftText)
  assert.deepEqual(reads, [])
  await open()
  await message('等待检查更新')
  assert.equal(await action('安装更新').isDisabled(), true)
  await action('检查更新').tap()
  await message('发现新版本')
  assert.deepEqual(writes.map(item => item.operation), [{ action: 'check' }])

  await action('安装更新').tap()
  await sheet.getByText(/支持热切换的接口和网页/).waitFor()
  await sheet.getByText(/重启会重置主控状态和设备授权/).waitFor()
  assert.equal(writes.length, 1)
  status.latest = newLatest
  await message('状态已变化，请返回后重新选择操作。')
  assert.equal(await action('确认更新').isDisabled(), true)
  await action('返回').tap()
  await action('安装更新').tap()
  const originalSheet = await sheet.elementHandle()
  nextPreflightGeneration = 'new-generation'
  await action('确认更新').tap()
  await page.waitForFunction(element => !element.isConnected, originalSheet)
  await originalSheet.dispose()
  await message('等待任务结束')
  await message('电脑还有 2 个任务在运行，结束后会自动继续维护。')
  assert.deepEqual(writes[1].operation, { action: 'update', revision: newLatest })
  assert.equal(writes[1].generation, 'new-generation')

  await action('取消等待').tap()
  assert.equal(writes.length, 2)
  await action('确认取消等待').tap()
  await message('已取消维护等待。')

  await action('重启 Relay').tap()
  await action('确认重启').tap()
  await message('Relay 正在重启')
  await message('Relay 连接暂时中断。正在等待重新连接。')
  await message('正在验证服务')
  await message('重启已完成。')
  assert.equal(writes.filter(item => item.operation.action === 'restart').length, 1)
  await action('回滚到上一版本').tap()
  assert.equal(writes.length, 4)
  await action('确认回滚').tap()
  await message('已回滚')
  assert.deepEqual(writes.map(item => item.operation), [
    { action: 'check' }, { action: 'update', revision: newLatest }, { action: 'cancel' },
    { action: 'restart' }, { action: 'rollback', revision: previous },
  ])
  for (const item of writes) {
    assert.equal(item.mobile, '1')
    assert.equal(item.type, 'application/json')
    assert.ok(preflights.some(check => check.mobile === '1' && check.generation === item.generation))
  }
  assert.ok(preflights.length >= writes.length + 1)
  assert.ok(reads.every(header => header === '1'))

  const panel = await sheet.boundingBox()
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 360 && panel.y + panel.height <= 780)
  await close()
  if (await button('关闭会话列表').count()) await button('关闭会话列表').tap()
  assert.equal(await draft.inputValue(), draftText)
  const readCount = reads.length
  await page.waitForTimeout(5200)
  assert.equal(reads.length, readCount)

  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  access = 403
  await open()
  await message('当前连接没有维护权限。请从本机或已授权的主控设备打开系统更新。')
  assert.equal(await sheet.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(20, 23, 25)')
  assert.equal(await action('安装更新').count(), 0)
  access = 404
  await action('重新读取').tap()
  await message('当前 Relay 版本未提供系统更新接口。请到本机检查 Relay 安装。')
  access = 200
  Object.assign(status, { managed: false, message: '请在电脑上启用受管启动。' })
  await action('重新读取').tap()
  await message('本机未启用受管维护')
  await message('请在电脑上启用受管启动。')
  assert.equal(await action('检查更新').count(), 0)
  await close()

  await page.evaluate(peer => sessionStorage.setItem('tailagent:current-device', JSON.stringify(peer)), {
    id: peerId, os: 'Mac', name: '测试 Mac', role: 'read', online: true,
  })
  await page.reload()
  await page.getByText('只读授权 · 可查看 Codex 会话文字', { exact: true }).waitFor()
  await button('切换平台').tap()
  await button('设备管理').waitFor()
  assert.equal(await button('系统更新').count(), 0)
  assert.deepEqual(otherWrites, [])
  assert.deepEqual(errors, [])
  console.log('PASS System Updates menu, managed states, revision and generation checks, polling, restart and rollback, and preserved drafts')
} finally {
  await browser.close()
}
