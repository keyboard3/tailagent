// Run after building the web assets. Only mock routes receive browser traffic.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'
import { sharedSteps } from '../src/shared-steps.mjs'

const args = process.argv.slice(2)
const windows = args.includes('--windows')
const host = windows ? 'Windows' : 'Mac'
const assets = createWebAssets({dist:resolve(args.find(arg => arg !== '--windows') || 'dist'),windows})
const browser = await chromium.launch({channel:'chrome'})
const errors = []
const origin = 'https://relay.invalid'
const session = {host,available:true,scope:'a'.repeat(43),generation:'b'.repeat(43)}
const id = randomUUID()
const threads = [{id,title:'桌面任务',updatedAt:Date.now()/1000}]
const unread=[1,2].map(n=>({id:randomUUID(),title:'回复'+n,updatedAt:Date.now()/1000,
  unreadReply:{turnId:randomUUID(),itemId:randomUUID()},reviewPending:true}))
threads.push(...unread)
let running=true
let toolStatus
let commandProgress=false
const toolTitle = '输入并核对 123 × 456 ' + '计算结果'.repeat(15)
const edits = {limited:false,files:[{afterItemId:'p',path:'activity.ts',kind:'add',text:'export const activity = true',truncated:false}]}
function toolSteps(status) {
  if (!status) return []
  const call = (id,title,status,appId) => ({
    id, type:'mcpToolCall', server:'cua_repl', tool:'js', arguments:{title}, status,
    result:appId ? {_meta:{'codex/toolSurface':{kind:'computerUse',app:{kind:'appId',appId}}}} : null
  })
  return sharedSteps({status:'inProgress',items:[
    {id:'p'},
    ...['first','second'].map(id=>({id,type:'commandExecution',status:'failed'})),
    call('calc','核对计算器模式','completed','com.apple.calculator'),
    call('menu','检查窗口菜单','failed'),call('input',toolTitle,status)
  ]},[{id:'p'}])
}
let edit
let steer
let steeredItem
const steerText='请继续核对计算结果'
const runId=randomUUID()
const project = {key:'p'.repeat(43),name:'测试项目',parent:'工作区'}
let available = false
let startup = windows ? {phase:'starting',message:'正在检查 Windows 共享连接。'} : {phase:'busy',message:'等待桌面任务结束'}
let submissions = 0
let createdId, creationReads = 0
const gates = Array.from({length:3},()=>Promise.withResolvers())
const fullList = Promise.withResolvers()
try {
  const page = await browser.newPage({...devices['iPhone 13']})
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error))
  await page.clock.install()
  await page.route('**/*',async route => {
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      const path = url.pathname
      if (!path.startsWith('/api/')) {
        const {status,headers,body} = await assets(path)
        return await route.fulfill({status,headers,body})
      }
      if (path === '/api/owner/status') return await route.fulfill({json:{
        mode:'desktop',host,trusted:true,sharedWorkspace:true,generation:randomUUID()
      }})
      if (path === '/api/shared/status') return await route.fulfill({json:{
        available,startup
      }})
      if (path === '/api/push' && req.method() === 'GET') return await route.fulfill({json:{available:false}})
      const prefix = '/api/shared/workspace'
      assert.ok(path.startsWith(prefix),path)
      const target = path.slice(prefix.length)
      if (target === '/status') return await route.fulfill({json:session})
      assert.equal(req.headers()['x-owner-generation'],session.generation)
      // Exercise snapshot progress updates without an open streaming connection.
      if (req.method() === 'GET' && threads.some(row => target === '/threads/'+row.id+'/live'))
        return await route.fulfill({status:204})
      const summary = threads.find(row => target === '/threads/'+row.id+'/summary')
      if (req.method() === 'GET' && summary) return await route.fulfill({json:{thread:summary}})
      if (req.method() === 'POST') {
        if(target.endsWith('/read')){
          const row=unread.find(r=>target==='/threads/'+r.id+'/read')
          assert.deepEqual(req.postDataJSON(),row.unreadReply)
          delete row.unreadReply
          return await route.fulfill({json:{cleared:true}})
        }
        if(target==='/threads/'+id){
          const body=req.postDataJSON()
          if(body.action==='rename'){
            assert.equal(body.name,'原生新标题')
            threads[0].title='原生新标题'
            return await route.fulfill({json:{state:'confirmed',name:threads[0].title}})
          }
          if(body.action==='steer'){
            assert.equal(steer,undefined)
            assert.equal(body.turnId,runId)
            assert.equal(body.expectedTurnId,runId)
            assert.equal(body.text,steerText)
            assert.ok(body.clientId)
            steer=body
            return await route.fulfill({json:{state:'accepted'}})
          }
          assert.equal(edit,undefined)
          edit=body
          assert.equal(edit.action,'edit')
          assert.equal(edit.expectedTurnId,runId)
          assert.equal(edit.editItemId,'user')
          assert.equal(edit.confirmReplace,true)
          assert.equal(edit.text,'修改后的问题')
          return await route.fulfill({json:{state:'accepted'}})
        }
        assert.equal(target,'/threads')
        assert.equal(req.postDataJSON().projectKey,project.key)
        assert.equal(req.postDataJSON().text,'创建测试会话')
        assert.equal(req.postDataJSON().model,'mock-model')
        assert.equal(req.postDataJSON().effort,'high')
        assert.equal(req.postDataJSON().access,'danger-full-access')
        assert.equal(req.postDataJSON().approval,'on-request')
        assert.equal(req.postDataJSON().confirmFull,true)
        submissions++
        const threadId = randomUUID()
        createdId = threadId
        threads.unshift({id:threadId,title:'新会话',updatedAt:Date.now()/1000})
        return await route.fulfill({json:{state:'accepted',threadId}})
      }
      if(target==='/threads'){
        if(url.searchParams.get('fast')==='1')return await route.fulfill({json:{threads:[{...threads[0],title:'首屏预览'}]}})
        await fullList.promise
      }
      const row = threads.find(t=>target==='/threads/'+t.id)
      if (createdId && row?.id === createdId) {
        creationReads++
        if (creationReads >= 2 && creationReads <= 4) await gates[creationReads-2].promise
        if (creationReads === 1 || creationReads === 3)
          return await route.fulfill({status:404,json:{message:'找不到当前可访问的会话。'}})
        if (creationReads === 2) return await route.fulfill({json:{
          activeId:runId,requests:[],settings:{},turns:[{id:runId,status:'inProgress',
            items:[{id:'user',kind:'user',text:'创建测试会话'}]}]
        }})
      }
      if(row?.id===id && running)return await route.fulfill({json:{
        turns:[{id:runId,status:'inProgress',edits,activity:{total:1,thinking:!commandProgress,groups:[{kind:'command',total:1,running:0,failed:0}]},
          steps:[{after:null,kind:'list',state:'done',count:1},{after:'a',kind:'search',state:'done',count:2},{after:'a',kind:'command',state:'done',count:3},{after:'p',kind:'read',file:'activity.ts',state:'done',count:1},...toolSteps(toolStatus),...(commandProgress ? [{after:'p',kind:'command',state:'done',count:2}] : [])],
          items:[{id:'q',kind:'progress',text:'',questions:[{key:'q',title:'允许显示这张图片吗？',options:['允许']}]},
            {id:'a',kind:'user',text:'允许',replies:[{key:'q',question:'允许显示这张图片吗？',answer:'允许'}]},
            {id:'p',kind:'progress',text:commandProgress?'我先核对开发约定，再接通正文增量。':'正在修正共享状态显示'},...(steeredItem ? [steeredItem] : [])]}],
        activeId:runId,requests:[],settings:{},review:{turnId:runId,state:'tracking',checks:[]}
      }})
      const json = row ? {
        review:{turnId:runId,state:'pending',replyId:'answer',checks:[]},turns:[{id:runId,status:'completed',finalId:'answer',editItemId:'user',edits,
          steps:[{after:'p',kind:'command',state:'done',count:2},...toolSteps('completed')],
          items:[{id:'user',kind:'user',text:edit?.text??'原始问题',clientId:edit?.clientId},{id:'p',kind:'progress',text:'正在修正共享状态显示'},{id:'answer',kind:'answer',text:row.title+'的答复'}]}],
        activeId:null,requests:[],settings:{},macVerificationSupported:true
      } : {'/threads':{threads},'/account':{limits:[]},'/models':{models:[{id:'mock-model',displayName:'测试模型',efforts:['low','high']}]},'/projects':{projects:[project]}}[target]
      assert.ok(json,target)
      await route.fulfill({json})
    } catch (error) {
      errors.push(error)
      await route.abort()
    }
  })
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.mockCopy=text}}})
  })
  await page.addInitScript(key=>localStorage.setItem(key,JSON.stringify({alias:'本地旧名称'})),
    ['mobidesk','phone',host,session.scope,'display',id].join(':'))
  await page.goto(origin)
  await page.getByText(startup.message).waitFor()
  const connection = page.locator('.connection-view')
  await connection.locator('.platform-current').click()
  await connection.locator('.platform-choices').waitFor()
  await connection.locator('.platform-current').click()
  assert.equal(await connection.locator('details, section button').count(),0)
  startup = {phase:'failed',message:'共享服务不可用'}
  await connection.getByText(startup.message).waitFor()
  await connection.locator('summary').click()
  await connection.getByText(/Relay 启动日志/).waitFor()
  available = true
  await connection.getByRole('button',{name:'重试'}).click()
  await page.getByText('首屏预览',{exact:true}).first().waitFor()
  fullList.resolve()
  const batch=page.getByRole('button',{name:'全部已读（2）'})
  page.once('dialog',d=>d.dismiss())
  await batch.click()
  assert.ok(unread.every(row=>row.unreadReply))
  page.once('dialog',d=>d.accept())
  await batch.click()
  await page.locator('[data-group="未读回复"]').waitFor({state:'detached'})
  assert.ok(unread.every(row=>!row.unreadReply && row.reviewPending))
  await page.locator('[data-thread-id="'+id+'"] .phone-thread').first().click()
  assert.equal(await page.locator('.workspace-context').textContent(),'· '+host)
  const turn = page.locator('.phone-turn')
  const summary = turn.locator('.step-toggle')
  const latestStep = summary.locator('.step-label')
  const record = turn.getByRole('list',{name:'工具操作记录'})
  await summary.getByText('已查看 activity.ts',{exact:true}).waitFor()
  await turn.getByLabel('代码变更').waitFor()
  const initialHeight = (await turn.boundingBox()).height
  assert.equal(await summary.count(),1)
  assert.equal(await summary.getAttribute('aria-expanded'),'false')
  assert.equal(await record.count(),0)
  assert.equal(await page.locator('.phone-activity').count(),0)
  assert.equal(await page.getByText('允许显示这张图片吗？',{exact:true}).count(),1)
  assert.equal(await page.locator('.phone-questions').count(),0)
  assert.equal(await page.locator('.question-replies').evaluate(el => getComputedStyle(el).backgroundColor),'rgb(231, 243, 255)')
  assert.equal(await page.getByText(/正在修正共享状态显示/).count(),1)
  assert.equal(await page.locator('.tool-activity').count(),0)
  assert.equal(await page.locator('.task-review').count(),0)
  assert.equal(await page.getByText('正在恢复实时连接').count(),0)
  commandProgress=true
  await latestStep.getByText('已运行 2 条命令',{exact:true}).waitFor({timeout:6000})
  assert.equal(await summary.getAttribute('aria-expanded'),'false')
  await turn.getByText('我先核对开发约定，再接通正文增量。',{exact:true}).waitFor()
  assert.equal(await turn.getByText('已运行 3 条命令',{exact:true}).count(),0)
  commandProgress=false
  toolStatus='inProgress'
  await summary.getByText(toolTitle,{exact:true}).waitFor({timeout:6000})
  await summary.getByText('运行中',{exact:true}).waitFor()
  assert.equal(await summary.getAttribute('aria-expanded'),'false')
  assert.equal(await summary.count(),1)
  assert.equal((await turn.boundingBox()).height,initialHeight)
  assert.equal(await page.locator('.phone-activity').count(),0)
  const stepAnimation = () => latestStep.locator('.step-text').evaluate(el => getComputedStyle(el).animationName)
  await page.emulateMedia({reducedMotion:'no-preference'})
  assert.match(await stepAnimation(),/^step-enter(?:-|$)/)
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await stepAnimation(),'none')
  await page.emulateMedia({reducedMotion:null})
  await summary.click()
  assert.equal(await summary.getAttribute('aria-expanded'),'true')
  await record.locator('.shared-step.running').filter({hasText:toolTitle}).waitFor()
  await record.locator('.shared-step.failed').filter({hasText:'检查窗口菜单'}).waitFor()
  assert.deepEqual(await record.locator('.shared-step > span:first-of-type').allTextContents(),[
    '已列出目录','已搜索文件 2 次','已运行 3 条命令','已查看 activity.ts','运行命令 2 次','核对计算器模式','检查窗口菜单',toolTitle,
  ])
  await summary.click()
  await record.waitFor({state:'hidden'})
  toolStatus='completed'
  await summary.getByText('已完成',{exact:true}).waitFor()
  assert.equal(await summary.getAttribute('aria-expanded'),'false')
  const mobile = page.viewportSize()
  for (const size of [{width:320,height:568},{width:1024,height:768},mobile]) {
    await page.setViewportSize(size)
    await page.locator('.shared-chat').waitFor()
    assert.ok(await page.locator('.shared-chat').evaluate(el => el.scrollWidth <= el.clientWidth))
    const {height} = await summary.boundingBox()
    assert.equal(height, size.width <= 700 ? 44 : 32)
    if (process.env.CHECK_LAYOUT) await page.locator('.shared-chat').screenshot({path:'.tmp/chat-'+size.width+'.png'})
  }
  await summary.click()
  await record.getByText('核对计算器模式',{exact:true}).waitFor()
  const draft=page.getByLabel('会话草稿',{exact:true})
  await draft.fill(steerText)
  await page.getByRole('button',{name:'追加给当前轮次'}).click()
  const steerEcho=page.locator('.phone-local')
  const steerNotice=page.getByText('当前步骤结束后，追加消息可能才会显示。请勿重复发送。',{exact:true})
  await steerEcho.getByText('追加已受理，等待会话显示',{exact:true}).waitFor()
  assert.equal(await steerNotice.count(),0)
  assert.equal(await page.getByText(steerText,{exact:true}).count(),1)
  await page.clock.fastForward(30000)
  await steerNotice.waitFor()
  assert.equal(await page.getByText(steerText,{exact:true}).count(),1)
  steeredItem={id:'steered',kind:'user',text:steer.text,clientId:steer.clientId}
  await page.locator('[data-message="steered"]').getByText(steerText,{exact:true}).waitFor()
  await steerEcho.waitFor({state:'detached'})
  assert.equal(await steerNotice.count(),0)
  assert.equal(await page.getByText(steerText,{exact:true}).count(),1)
  running=false
  await page.getByText('桌面任务的答复').waitFor()
  await page.getByText('原始问题').waitFor()
  await summary.getByText('7 项工具操作',{exact:true}).waitFor()
  await summary.getByText('3 项未成功',{exact:true}).waitFor()
  assert.equal(await summary.getAttribute('aria-expanded'),'false')
  await record.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'重命名会话'}).click()
  const rename=page.locator('dialog[open] input')
  assert.equal(await rename.inputValue(),'桌面任务')
  await rename.fill('原生新标题')
  await page.getByRole('button',{name:'保存',exact:true}).click()
  await page.locator('.phone-header h1').filter({hasText:'原生新标题'}).waitFor()
  assert.equal(threads[0].title,'原生新标题')
  await draft.fill('等待设置的草稿')
  assert.equal(await draft.inputValue(),'等待设置的草稿')
  await draft.fill('')
  assert.equal(await page.locator('.shared-step,.phone-message--progress,.phone-finished,.phone-activity').count(),0)
  assert.equal(await turn.getByLabel('代码变更').count(),0)
  assert.equal(await page.getByText(/主控|接管|交还|待验收|完成后验收|将此会话交给桌面|Mac 验证模板/).count(),0)
  assert.equal(await page.locator('.task-review').count(),0)
  await page.getByRole('button',{name:'复制回答'}).click()
  await page.getByTitle('已复制').waitFor()
  assert.equal(await page.evaluate(()=>window.mockCopy),'桌面任务的答复')
  await page.getByLabel('更多操作').click()
  await page.getByRole('button',{name:'查看执行过程'}).click()
  await turn.getByText('正在修正共享状态显示',{exact:true}).waitFor()
  await turn.getByLabel('代码变更').waitFor()
  await summary.click()
  await record.getByText('已运行 2 条命令',{exact:true}).waitFor()
  await record.getByText('核对计算器模式',{exact:true}).waitFor()
  await summary.click()
  await page.getByLabel('更多操作').click()
  await page.getByRole('button',{name:'收起执行过程'}).click()
  await record.waitFor({state:'hidden'})
  await turn.getByLabel('代码变更').waitFor({state:'hidden'})
  await page.getByLabel('编辑消息',{exact:true}).click()
  const editor=page.getByLabel('编辑消息正文')
  assert.equal(await editor.inputValue(),'原始问题')
  await editor.fill('修改后的问题')
  page.once('dialog',d=>d.dismiss())
  await page.getByRole('button',{name:'重新发送',exact:true}).click()
  assert.equal(edit,undefined)
  assert.equal(await editor.inputValue(),'修改后的问题')
  page.once('dialog',d=>d.accept())
  await page.getByRole('button',{name:'重新发送',exact:true}).click()
  await page.locator('[data-message="user"]').getByText('修改后的问题').waitFor()
  assert.ok(edit?.clientId)
  available = false
  await page.locator('.owner-toast').getByText(/正在重新连接/).waitFor()
  assert.equal(await page.locator('.phone-send').isDisabled(),true)
  available = true
  await page.locator('.owner-toast').waitFor({state:'hidden'})
  await page.locator('.phone-menu').first().click()
  const settingsTrigger = page.getByRole('button',{name:'设置与账号',exact:true})
  await settingsTrigger.click()
  const panel=page.getByRole('dialog',{name:'设置与账号',exact:true})
  await panel.getByRole('button',{name:'账号与用量',exact:true}).click()
  const account=page.getByRole('dialog',{name:'Codex 账号与用量'})
  await account.getByText('Codex 官方额度').waitFor()
  await account.getByRole('button',{name:'关闭账号与用量'}).click()
  await settingsTrigger.click()
  await panel.getByRole('button',{name:'模型与供应商',exact:true}).click()
  const providers=page.getByRole('dialog',{name:'模型与供应商',exact:true})
  await providers.getByText(/请在 Codex 原生客户端/).waitFor()
  assert.equal(await providers.locator('input[type="password"]').count(),0)
  await providers.getByRole('button',{name:'返回',exact:true}).click()
  await panel.getByRole('button',{name:'返回',exact:true}).click()
  await page.locator('.phone-new-action').click()
  await page.getByLabel('新会话草稿').fill('创建测试会话')
  const settings=page.locator('.new-intro').getByRole('group',{name:'会话设置'})
  await settings.waitFor()
  await page.getByRole('button',{name:'模型',exact:true}).click()
  await page.getByRole('button',{name:'测试模型'}).click()
  await page.getByRole('button',{name:/思考强度/}).click()
  await page.locator('.picker-option').last().click()
  const rows=settings.locator('.picker-trigger')
  assert.equal(await rows.count(),4)
  async function chooseSetting(label,value){
    await settings.getByRole('button',{name:label}).click()
    await page.locator('.picker-sheet[open]').getByRole('button',{name:value,exact:true}).click()
  }
  await chooseSetting(/执行权限/,'只读')
  assert.equal(await settings.getByRole('checkbox').count(),0)
  await chooseSetting(/执行权限/,'完全访问')
  await chooseSetting(/审批策略/,'非受信命令需审批')
  for(const size of [{width:1024,height:768},{width:320,height:568},mobile]){
    await page.setViewportSize(size)
    await settings.waitFor()
    assert.ok(await rows.evaluateAll(items=>items.every(row=>row.scrollWidth<=row.clientWidth&&row.clientHeight>=44)))
    if(process.env.CHECK_LAYOUT)await page.locator('.new-work').screenshot({scale:'css',path:'.tmp/settings-'+size.width+'.png'})
  }
  await chooseSetting(/审批策略/,'按需审批')
  assert.equal(await page.getByLabel('创建并发送').isDisabled(),true)
  await page.getByRole('checkbox',{name:/完全访问/}).check()
  assert.equal(await page.getByLabel('新会话草稿').inputValue(),'创建测试会话')
  await page.getByLabel('创建并发送').click()
  const echo = page.locator('.phone-echo').filter({hasText:'创建测试会话'})
  for (let i=0;i<2;i++) {
    await echo.waitFor()
    assert.equal(await page.getByText(/暂时无法打开这段会话|找不到当前可访问的会话/).count(),0)
    gates[i*2].resolve()
    await echo.waitFor({state:'hidden'})
    if (!i) gates[1].resolve()
  }
  await page.getByText('新会话的答复').waitFor()
  assert.equal(submissions,1)
  if (!windows) {
    const open = target => page.evaluate(detail => !window.dispatchEvent(
      new CustomEvent('tailagent-open',{detail,cancelable:true})
    ),target)
    assert.equal(await open('native=invalid'),false)
    assert.equal(await open('native='+session.scope+'.'+id),true)
    await page.getByText('原生新标题的答复',{exact:true}).waitFor()
    assert(!page.url().includes(id))
    threads[0].running = true
    assert.equal(await open('inbox'),true)
    const inbox=page.getByRole('dialog',{name:'通知待办'})
    await inbox.getByText('Mac · 当前任务').waitFor()
    await inbox.getByRole('button',{name:/新会话.*进行中/}).click()
    await page.getByText('新会话的答复').waitFor()
    assert.equal(submissions,1)
  }
  const link = [session.scope,id,'reply',runId,'answer',Date.now()].join('/')
  await page.evaluate(destination => navigator.serviceWorker.dispatchEvent(
    new MessageEvent('message',{data:{type:'open-notice',destination}})),link)
  await page.locator('[data-message="answer"]').filter({hasText:'原生新标题的答复'}).waitFor()
  assert.equal(await page.getByRole('dialog',{name:'通知待办'}).isVisible(),false)
  assert.equal(submissions,1)
  console.log(host+' workspace smoke passed')
} finally {
  fullList.resolve()
  gates.forEach(gate=>gate.resolve())
  await browser.close()
  if (errors.length) throw errors[0]
}
