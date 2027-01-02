// Run after npm run build. Playwright intercepts the entire owner API, including sends.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const dist = process.env.TAILAGENT_SMOKE_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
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
  if (mode === 'permissions' || mode === 'steer') detail.contextUsage = { used: 25, size: 100 }
  if(mode==='permissions') Object.assign(detail.settings,{
    canChangeAccess:true,access:'workspace-write',approval:'on-request',version:'owner-1'
  })
  if(mode==='existing')detail.desktop={phase:'desktop',canSend:true,message:'桌面可接收文字'}
  if(mode==='steer'){
    detail.activeId='before'
    detail.turns[0].status='inProgress'
  }
  const other = { ...thread, id: randomUUID(), title: '其他会话' }
  if(mode==='project-plus'){
    thread.projectKey='project-id'
    const prefix='tailagent:phone:Windows:'+status.scope+':'
    await page.addInitScript(({prefix,token})=>{
      localStorage.setItem(prefix+'new-pending:',token)
      localStorage.setItem(prefix+'new-text:','待核对旧消息')
    },{prefix,token:thread.id})
  }
  if(mode==='actions' || mode==='tools'){
    thread.running=true
    detail.turns[0].items.push(
      {id:'question',kind:'user',text:'用户原文'},
      {id:'work',kind:'progress',text:'处理中间结果'},
      {id:'answer2',kind:'answer',text:'**说明** [链接](https://example.org)\n\n```js\nconst n = 42\n```'}
    )
    await page.addInitScript(() => {
      Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){
        if(window.denyCopy)throw new Error('denied')
        window.copiedAnswer=text
      }}})
    })
    if(mode==='tools'){
      detail.turns[0].activity={total:5,running:0,failed:0,groups:[
        {kind:'command',total:4,running:0,failed:0},{kind:'edit',total:1,running:0,failed:0}
      ]}
    }else{
      thread.pinned=false
      thread.canPin=false
      detail.activeId='before'
      detail.turns[0].status='inProgress'
    }
  }
  const otherPath = '/api/owner/threads/' + other.id
  const webAck = Promise.withResolvers()
  const reclaimAck = Promise.withResolvers()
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
        if (mode === 'actions' && body.action === 'pin') {
          assert.deepEqual(body, {action:'pin', pinned:true})
          thread.pinned = true
          return await reply({state:'confirmed', pinned:true})
        }
        if (body.action === 'rename') {
          assert.equal(body.name, '改名后的会话')
          thread.title = body.name
          return await reply({ state:'confirmed', name:body.name })
        }
        posts.push(body)
        if(mode==='permissions'){
          assert.deepEqual(body,{action:'settings',expectedTurnId:'before',version:'owner-1',access:'read-only',confirmFull:false})
          Object.assign(detail.settings,{access:'read-only',version:'owner-2'})
          return await reply({state:'confirmed',settings:detail.settings})
        }
        if(['existing','web','steer'].includes(mode)){
          if(posts.length===1)return await route.fulfill({status:409,json:{state:'rejected',message:'写入权已变化，未发送。'}})
          return await route.fulfill({status:409,json:{message:'未能确认提交结果。'}})
        }
        if (body.action === 'answer') {
          assert.equal(body.requestId, 'mac-check')
          assert.equal(body.turnId, 'web')
          assert.equal(body.accept, true)
          detail.requests = []
          detail.collaboration = { state:'验证中', device:'MacBook', revision:'c'.repeat(40), project:'extension', taskId:'mac-check' }
          return await reply({ state:'accepted' })
        }
        if (body.action === 'desktop') {
          detail.desktop = { phase: 'opening', canSend: false, message: '正在打开桌面' }
          return await reply({ state: 'requested' })
        }
        if (body.action === 'reclaim') {
          await reclaimAck.promise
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
      if (key === '/api/owner/projects') return await reply({ projects: mode==='project-plus'?[{key:'proj',name:thread.project,source:thread.id}]:[],temporary:{key:'temp',name:'临时会话',temporary:true} })
      if (key === path+'/transcript') return await reply({complete:true,turns:[
        {id:'older',items:[{kind:'user',text:'**早期问题**'}]},...detail.turns
      ]})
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
    if(mode==='project-plus'){
      const plus=page.getByRole('button',{name:'在 示例项目 新建会话'})
      await plus.tap()
      const draft=page.getByLabel('新会话草稿')
      await page.locator('.new-project').filter({hasText:thread.project}).waitFor()
      assert.equal(await draft.inputValue(),'')
      await draft.fill('新的项目消息')
      assert.ok(await page.getByLabel('创建并发送').isEnabled())
      await page.reload()
      await page.locator('.new-project').filter({hasText:thread.project}).waitFor()
      assert.equal(await draft.inputValue(),'新的项目消息')
      const prefix='tailagent:phone:Windows:'+status.scope+':'
      assert.deepEqual(await page.evaluate(p=>[localStorage.getItem(p+'new-pending:'),localStorage.getItem(p+'new-text:')],prefix),[thread.id,'待核对旧消息'])
      assert.deepEqual(posts,[])
      return
    }
    await page.locator('.phone-thread').filter({ hasText: thread.title }).click()
    const send = page.locator('.phone-send')
    const model = page.locator('.model-trigger')
    const handoff = page.getByRole('button', {name:/将此会话交给桌面/})
    const draft = page.getByLabel('会话草稿')
    const sync = () => page.getByLabel('重新同步会话').click()
    if (detail.contextUsage) {
      const original = page.viewportSize()
      await page.setViewportSize({width:1100,height:820})
      const usage = page.locator('.phone-tools .context-usage')
      await usage.waitFor()
      const items = [model, usage]
      if (mode === 'steer') items.push(page.locator('.phone-stop'))
      items.push(send)
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({colorScheme})
        const boxes = await Promise.all(items.map(item => item.boundingBox()))
        for (const [i, box] of boxes.slice(1).entries()) {
          const prev = boxes[i]
          assert.ok(prev.x + prev.width <= box.x && Math.abs(prev.y + prev.height/2 - box.y - box.height/2) < 2)
        }
        const bar = await page.locator('.phone-tools').boundingBox()
        assert.ok(Math.abs(bar.x + bar.width - boxes.at(-1).x - boxes.at(-1).width) < 1)
      }
      await page.setViewportSize(original)
    }
    if(mode==='permissions'){
      await draft.fill('保留草稿')
      await page.getByRole('button',{name:'工作区写入'}).click()
      const dialog=page.getByRole('dialog',{name:'执行权限与审批'})
      await dialog.getByRole('button',{name:'只读'}).click()
      await dialog.getByRole('button',{name:'确认修改'}).click()
      await page.getByRole('button',{name:'只读'}).waitFor()
      assert.equal(await draft.inputValue(),'保留草稿')
      assert.equal(posts.length,1)
      for(const width of [390,320]){
        await page.setViewportSize({width,height:820})
        const rect=await send.boundingBox()
        assert.ok(rect && rect.x+rect.width<=width)
        assert.ok(await model.evaluate(el=>el.clientWidth>32))
      }
      return
    }
    if(mode==='tools'){
      const tools=page.locator('.phone-turn-tools')
      const summary=tools.locator('summary')
      const copy=tools.getByRole('button',{name:'复制这条回答为 Markdown'})
      await summary.getByText('工具调用 · 5 次').waitFor()
      assert.equal(await page.locator('.copy-answer').count(),2)
      for(const width of [390,320]){
        await page.setViewportSize({width,height:820})
        const [answer,tool,finished,button]=await Promise.all([
          page.locator('[data-message="answer2"]').boundingBox(),summary.boundingBox(),
          page.locator('.phone-finished').boundingBox(),copy.boundingBox()
        ])
        assert.ok(Math.abs(tool.y-answer.y-answer.height)<=4)
        assert.ok(tool.height>=44 && button.height>=44)
        assert.ok(tool.x+tool.width<=finished.x && finished.x+finished.width<=button.x && button.x+button.width<=width)
        const center=rect=>rect.y+rect.height/2
        assert.ok(Math.abs(center(tool)-center(button))<=1 && Math.abs(center(tool)-center(finished))<=1)
      }
      await copy.tap()
      await copy.getByText('已复制').waitFor()
      assert.equal(await page.evaluate(()=>window.copiedAnswer),detail.turns[0].items.at(-1).text)
      assert.equal(await tools.locator('ul').isVisible(),false)
      await summary.tap()
      await tools.locator('ul').getByText('已结束 4').waitFor()
      await summary.tap()
      await page.setViewportSize({width:1100,height:820})
      await tools.waitFor({state:'detached'})
      await page.locator('[data-message="answer2"] .copy-answer').getByText('复制 Markdown').waitFor()
      assert.equal(await page.locator('.phone-turn > .tool-activity').count(),1)
      assert.deepEqual(posts,[])
      return
    }
    if(mode==='actions'){
      await page.getByText('上一轮回复').first().waitFor()
      const buttons=page.getByRole('button',{name:'复制这条回答为 Markdown'})
      assert.equal(await buttons.count(),2)
      await buttons.last().tap()
      await buttons.last().getByText('已复制').waitFor()
      assert.equal(await page.evaluate(()=>window.copiedAnswer),detail.turns[0].items.at(-1).text)
      await page.evaluate(()=>{window.denyCopy=true})
      await buttons.first().tap()
      const source=page.getByLabel('回答原文')
      await source.waitFor()
      assert.equal(await source.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),'上一轮回复')
      await page.getByRole('dialog',{name:'手动复制回答'}).getByText('关闭').click()
      await page.getByRole('button',{name:'重命名会话'}).click()
      const dialog=page.getByRole('dialog',{name:'重命名会话'})
      await dialog.locator('input').fill('处理中改名')
      await dialog.getByRole('button',{name:'保存'}).click()
      await dialog.getByText('请等待会话空闲后再改名。').waitFor()
      await dialog.getByRole('button',{name:'取消'}).click()
      await page.getByRole('button',{name:'复制会话为 Markdown'}).click()
      const preview=page.getByLabel('Markdown 预览')
      await preview.waitFor()
      assert.match(await preview.inputValue(),/早期问题[\s\S]*上一轮回复/)
      await page.getByRole('dialog').getByText('关闭').click()
      await page.getByRole('button',{name:'最近会话',exact:true}).click()
      await page.getByRole('button',{name:'置顶当前会话：'+thread.title,exact:true}).click()
      await page.getByRole('button',{name:'取消置顶当前会话：'+thread.title,exact:true}).waitFor()
      await page.locator('.phone-new-action').tap()
      await page.getByLabel('新会话草稿').fill('测试草稿')
      await page.getByText('临时会话',{exact:true}).first().waitFor()
      assert.ok(await page.getByRole('button',{name:'创建并发送'}).isEnabled())
      assert.deepEqual(posts,[])
      return
    }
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
    await page.getByRole('button', { name: '核对中…' }).waitFor()
    assert.ok(await page.locator('.phone-new-action').isEnabled())
    assert.ok(await send.isDisabled())
    reclaimAck.resolve()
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
    detail.activeId = 'web'
    detail.turns.at(-1).status = 'inProgress'
    detail.requests = [{ id:'mac-check', kind:'approval', collaboration:true, title:'允许 Mac 协作验证？', detail:'Safari 测试 <b>原文</b>' }]
    await sync()
    await page.getByText('Safari 测试 <b>原文</b>', {exact:true}).waitFor()
    await page.getByRole('button', {name:'允许本次协作'}).click()
    await page.getByText('Mac 协作 · MacBook · 验证中').waitFor()
    assert.equal(posts.length, 5)
  } finally {
    verify.resolve()
    ack.resolve()
    webAck.resolve()
    await page.close()
    assert.deepEqual(errors, [])
  }
}
try {
  for (const mode of ['permissions','tools','project-plus','actions','cache','preview','handoff-delay','existing','web','steer','windows', 'mac', 'off']) await scene(mode)
  console.log('PASS single-thread desktop handoff, queue, progress, reclaim and capability gates')
} finally { await browser.close() }
