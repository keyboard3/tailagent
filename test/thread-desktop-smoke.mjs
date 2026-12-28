// Run after npm run build. Playwright intercepts the entire owner API, including sends.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const dist = process.env.MOBIDESK_SMOKE_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const asset = createWebAssets({ dist, windows: true })
const origin = 'https://relay.example.ts.net:10443'
const browser = await chromium.launch({ channel: 'chrome' })
async function scene(mode) {
  const page = await browser.newPage({ ...devices['Pixel 7'], deviceScaleFactor: 1, serviceWorkers: 'block' })
  page.setDefaultTimeout(6500)
  const errors = [], posts = []
  page.on('pageerror', e => errors.push(e))
  const thread = { id: randomUUID(), title: '示例会话', project: '示例项目', updatedAt: Date.now() / 1000 }
  const status = {
    host: mode === 'mac' ? 'Mac' : 'Windows', mode: 'phone', scope: 's'.repeat(43), generation: randomUUID(),
    trusted: true, workspace: true, paired: false, local: false, changing: false, platforms: false, threadDesktop: mode !== 'off'
  }
  const detail = {
    activeId: null, requests: [], settings: { model: 'fixture', reasoningEffort: 'high' },
    turns: [{ id: 'before', status: 'completed', items: [{ id: 'answer', kind: 'answer', text: '上一轮回复' }] }]
  }
  const path = '/api/owner/threads/' + thread.id
  if(mode==='existing')detail.desktop={phase:'desktop',canSend:true,message:'桌面可接收文字'}
  if(mode==='steer'){
    detail.activeId='before'
    detail.turns[0].status='inProgress'
  }
  const other = { ...thread, id: randomUUID(), title: '其他会话' }
  const otherPath = '/api/owner/threads/' + other.id
  const webAck = Promise.withResolvers()
  const webStarted = Promise.withResolvers()
  const ack = Promise.withResolvers()
  const started = Promise.withResolvers()
  const verify = Promise.withResolvers()
  let holdHistory = false
  await page.route('**/*', async route => {
    try {
      const request = route.request()
      const url = new URL(request.url())
      assert.equal(url.origin, origin)
      const key = url.pathname
      if (!key.startsWith('/api/')) return await route.fulfill(await asset(key))
      const reply = json => route.fulfill({ json })
      if (request.method() === 'POST') {
        assert.equal(key, path)
        const body = request.postDataJSON()
        if (body.action === 'rename') {
          assert.equal(body.name, '改名后的会话')
          thread.title = body.name
          return await reply({ state:'confirmed', name:body.name })
        }
        posts.push(body)
        if(['existing','web','steer'].includes(mode)){
          if(posts.length===1)return await route.fulfill({status:409,json:{state:'rejected',message:'写入权已变化，未发送。'}})
          return await route.fulfill({status:409,json:{message:'未能确认提交结果。'}})
        }
        if (body.action === 'desktop') {
          detail.desktop = { phase: 'opening', canSend: false, message: '正在打开桌面' }
          return await reply({ state: 'requested' })
        }
        if (body.action === 'reclaim') {
          detail.desktop = { phase: 'waiting', canSend: false, message: '等待桌面退出' }
          return await reply({ state: 'waiting' })
        }
        assert.equal(body.action, 'send')
        if (body.desktop) {
          started.resolve()
          await ack.promise
          detail.desktop.canSend = false
          return await reply({ state: 'queued' })
        }
        webStarted.resolve()
        await webAck.promise
        detail.turns.push({ id: 'web', status: 'completed', items: [{ id: 'normal', kind: 'user', text: body.text, clientId: body.clientId }] })
        return await reply({ state: 'accepted' })
      }
      if (key === '/api/scope') return await route.fulfill({ status: 409, json: { message: 'Web 主控中' } })
      if (key === '/api/threads') return await reply({ scope: status.scope, threads: [] })
      if (key === '/api/owner/status') return await reply(status)
      if (key === '/api/owner/devices') return await reply({ devices: [], directConnect: true })
      if (key === '/api/owner/threads') return await reply({ threads: [thread, other] })
      if (key === otherPath) return await reply({ activeId: null, requests: [], turns: [], settings: detail.settings })
      if (key === '/api/owner/models') return await reply({ models: [{ id: 'fixture', displayName: '示例模型', efforts: ['high'] }] })
      if (key === '/api/owner/projects') return await reply({ projects: [] })
      if (key === '/api/owner/account') return await reply({ limits: [] })
      if (key === path + '/live' || key === otherPath + '/live') return await route.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"ready"}\n' })
      assert.equal(key, path)
      if (holdHistory) await verify.promise
      if(mode==='handoff-delay' && detail.desktop)await verify.promise
      if(mode==='preview'){
        if(url.searchParams.get('preview')==='1')return await reply({...detail,pendingControl:true,
          desktop:{phase:'waiting',canSend:false,message:'正在核对桌面控制权'}})
        await verify.promise
        return await reply({...detail,desktop:{phase:'desktop',canSend:true,message:'核对完成'}})
      }
      return await reply(detail)
    } catch (e) {
      errors.push(e)
      await route.abort().catch(() => {})
    }
  })
  try {
    await page.goto(origin)
    await page.locator('.phone-thread').filter({ hasText: thread.title }).click()
    const send = page.locator('.phone-send')
    const model = page.locator('.model-trigger')
    const handoff = page.locator('.phone-handoff')
    const draft = page.getByLabel('会话草稿')
    const sync = () => page.getByLabel('重新同步会话').click()
    if(mode==='cache'){
      await page.getByText('上一轮回复').first().waitFor()
      const open = async title => {
        await page.getByRole('button',{name:'最近会话',exact:true}).click()
        await page.locator('.phone-thread').filter({hasText:title}).click()
      }
      await open(other.title)
      await page.getByText('这段会话还没有可见消息。').waitFor()
      holdHistory=true
      detail.turns[0].items[0].text='刷新后的回复'
      await open(thread.title)
      await page.getByText('上一轮回复').first().waitFor()
      await draft.fill('等待同步')
      assert.ok(await send.isDisabled())
      verify.resolve()
      await page.getByText('刷新后的回复').first().waitFor()
      assert.ok(await send.isEnabled())
      assert.deepEqual(posts,[])
      return
    }
    if(mode==='preview'){
      await page.getByText('上一轮回复').first().waitFor()
      await page.getByText('正在核对桌面控制权').waitFor()
      await draft.fill('核对中保留草稿')
      assert.ok(await send.isDisabled())
      assert.ok(await page.getByText('核对并接回').isDisabled())
      verify.resolve()
      await page.getByText('核对完成').waitFor()
      assert.equal(await draft.inputValue(),'核对中保留草稿')
      assert.ok(await send.isEnabled())
      assert.deepEqual(posts,[])
      return
    }
    if(['existing','web','steer'].includes(mode)){
      const text='保留这条草稿'
      await draft.fill(text)
      await send.click()
      await page.getByText('写入权已变化，未发送。',{exact:true}).waitFor()
      await page.locator('.phone-send:enabled').waitFor()
      assert.equal(await draft.inputValue(),text)
      const recover=page.getByText('已核对会话，恢复操作')
      assert.equal(await recover.count(),0)
      assert.equal(posts.length,1)
      assert.equal(posts[0].action,mode==='steer'?'steer':'send')
      assert.equal(posts[0].desktop===true,mode==='existing')
      await send.click()
      await recover.waitFor()
      assert.equal(await draft.inputValue(),text)
      assert.ok(await send.isDisabled())
      assert.equal(posts.length,2)
      assert.notEqual(posts[0].clientId,posts[1].clientId)
      return
    }
    await draft.fill('交接不会发送这条草稿')
    await model.click()
    await page.locator('.picker-sheet[open]').waitFor()
    if (mode !== 'windows' && mode !== 'handoff-delay') {
      assert.equal(await handoff.count(), 0)
      assert.deepEqual(posts, [])
      return
    }
    await handoff.click()
    if(mode==='handoff-delay'){
      await page.getByText('已请求打开会话，正在确认桌面是否接手…').waitFor()
      assert.ok(await send.isDisabled())
      assert.ok(await page.getByText('核对并接回').isDisabled())
      await page.getByRole('button',{name:'最近会话',exact:true}).click()
      await page.locator('.phone-thread').filter({hasText:other.title}).click()
      await draft.fill('另一会话')
      await page.locator('.phone-send:enabled').waitFor()
      verify.resolve()
      await sync()
      assert.equal(await draft.inputValue(),'另一会话')
      assert.equal(await page.getByText('正在打开桌面').count(),0)
      assert.deepEqual(posts,[{action:'desktop',expectedTurnId:'before'}])
      return
    }
    await page.getByText('正在打开桌面').waitFor()
    assert.deepEqual(posts, [{ action: 'desktop', expectedTurnId: 'before' }])
    assert.equal(await draft.inputValue(), '交接不会发送这条草稿')
    assert.ok(await send.isDisabled())
    assert.ok(await model.isDisabled())
    assert.equal(await page.locator('.attachment-toggle,.phone-finished').count(), 0)
    detail.desktop = { phase: 'desktop', canSend: true, message: '桌面可接收文字' }
    await sync()
    await page.getByText('桌面可接收文字').waitFor()
    await draft.fill('字'.repeat(16001))
    assert.ok(await send.isDisabled())
    await page.getByText(/桌面消息最多/).waitFor()
    await draft.fill('交接不会发送这条草稿')
    await send.click()
    await started.promise
    const queued = page.getByText(/消息已入队/)
    const switchTo = async title => {
      await page.getByRole('button', {name:'最近会话', exact:true}).click()
      await page.locator('.phone-thread').filter({ hasText: title }).click({ timeout: 2500 })
    }
    await draft.fill('等待回执时仍可编辑')
    assert.ok(await send.isDisabled())
    assert.ok(await page.getByLabel('快速切换会话').isEnabled())
    await switchTo(other.title)
    await draft.fill('其他会话的草稿')
    await page.locator('.phone-send:enabled').waitFor()
    await switchTo(thread.title)
    await page.getByText('桌面可接收文字').waitFor()
    assert.equal(await draft.inputValue(), '等待回执时仍可编辑')
    assert.ok(await send.isDisabled())
    await draft.fill('')
    await switchTo(other.title)
    await page.locator('.phone-send:enabled').waitFor()
    ack.resolve()
    await page.waitForFunction(id => Object.keys(localStorage).some(key =>
      key.endsWith(':pending:' + id) && JSON.parse(localStorage.getItem(key))?.queued), thread.id)
    assert.equal(await draft.inputValue(), '其他会话的草稿')
    assert.ok(await send.isEnabled())
    assert.equal(await queued.count(), 0)
    await switchTo(thread.title)
    await queued.waitFor()
    assert.deepEqual(posts[1], { action: 'send', desktop: true, expectedTurnId: 'before', turnId: null,
      text: '交接不会发送这条草稿', clientId: posts[1].clientId })
    assert.ok(posts[1].clientId)
    assert.equal(await draft.inputValue(), '')
    await page.reload()
    await queued.waitFor()
    await draft.fill('下一条草稿')
    await draft.press('Control+Enter')
    assert.ok(await send.isDisabled())
    assert.equal(posts.length, 2)
    detail.turns.push({ id: 'running', status: 'inProgress', items: [
      { id: 'user', kind: 'user', clientId: posts[1].clientId, text: posts[1].text },
      { id: 'progress', kind: 'progress', text: '更新桌面进度' }
    ] })
    detail.requests = [{ id: 'approval', kind: 'approval', title: '需要确认', detail: '示例请求' }]
    // A queued desktop turn should become visible without tapping refresh.
    await page.locator('.phone-progress-note[open]').waitFor({timeout:2500})
    assert.equal(await page.getByText('已停止',{exact:true}).count(),0)
    assert.equal(await queued.count(), 0)
    assert.equal(await page.locator('.phone-stop,.phone-local').count(), 0)
    assert.ok(await page.getByRole('button', { name: '批准' }).isDisabled())
    assert.ok(await send.isDisabled())
    detail.requests = []
    detail.turns.at(-1).status = 'completed'
    detail.desktop = { phase: 'unknown', canSend: false, message: '桌面状态待核对' }
    await sync()
    await page.getByText('桌面状态待核对').waitFor()
    await page.getByRole('button', { name: '核对并接回' }).click()
    await page.getByText(/尚未接回。等待桌面退出/).waitFor()
    assert.deepEqual(posts[2], { action: 'reclaim', expectedTurnId: 'running' })
    assert.ok(await send.isDisabled())
    delete detail.desktop
    await page.locator('.phone-thread-desktop').waitFor({ state: 'detached' })
    assert.equal(posts.length, 3)
    assert.equal(await draft.inputValue(), '下一条草稿')
    await send.click()
    await webStarted.promise
    assert.ok(await page.getByLabel('快速切换会话').isEnabled())
    await switchTo(other.title)
    assert.equal(await draft.inputValue(), '其他会话的草稿')
    webAck.resolve()
    await page.waitForFunction(id => Object.keys(localStorage).some(key =>
      key.endsWith(':pending:' + id) && JSON.parse(localStorage.getItem(key))?.accepted), thread.id)
    await switchTo(thread.title)
    await page.locator('.phone-turn').getByText('下一条草稿').waitFor()
    await page.getByRole('button', { name:'重命名会话' }).click()
    const dialog = page.getByRole('dialog', { name:'重命名会话' })
    await dialog.locator('input').fill('改名后的会话')
    await dialog.getByRole('button', { name:'保存' }).click()
    await dialog.waitFor({state:'hidden'})
    await page.locator('.phone-thread').filter({hasText:'改名后的会话'}).waitFor({state:'attached'})
    assert.equal(posts.length, 4)
    assert.equal('desktop' in posts[3], false)
  } finally {
    verify.resolve()
    ack.resolve()
    webAck.resolve()
    await page.close()
    assert.deepEqual(errors, [])
  }
}
try {
  for (const mode of ['cache','preview','handoff-delay','existing','web','steer','windows', 'mac', 'off']) await scene(mode)
  console.log('PASS single-thread desktop handoff, queue, progress, reclaim and capability gates')
} finally { await browser.close() }
