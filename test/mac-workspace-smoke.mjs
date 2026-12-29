// Run after building the web assets. Only mock routes receive browser traffic.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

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
let edit
const runId=randomUUID()
const project = {key:'p'.repeat(43),name:'测试项目',parent:'工作区'}
let available = false
let submissions = 0
try {
  const page = await browser.newPage({...devices['iPhone 13']})
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error))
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
        available,...(!windows && {startup:{phase:'busy',message:'等待桌面任务结束'}})
      }})
      const prefix = '/api/shared/workspace'
      assert.ok(path.startsWith(prefix),path)
      const target = path.slice(prefix.length)
      if (target === '/status') return await route.fulfill({json:session})
      assert.equal(req.headers()['x-owner-generation'],session.generation)
      if (req.method() === 'POST') {
        if(target.endsWith('/read')){
          const row=unread.find(r=>target==='/threads/'+r.id+'/read')
          assert.deepEqual(req.postDataJSON(),row.unreadReply)
          delete row.unreadReply
          return await route.fulfill({json:{cleared:true}})
        }
        if(target==='/threads/'+id){
          assert.equal(edit,undefined)
          edit=req.postDataJSON()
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
        assert.equal(req.postDataJSON().model,undefined)
        submissions++
        const threadId = randomUUID()
        threads.unshift({id:threadId,title:'新会话',updatedAt:Date.now()/1000})
        return await route.fulfill({json:{state:'accepted',threadId}})
      }
      const row = threads.find(t=>target==='/threads/'+t.id)
      if(row?.id===id && running)return await route.fulfill({json:{
        turns:[{id:runId,status:'inProgress',activity:{total:1,thinking:true,groups:[{kind:'command',total:1,running:0,failed:0}]},
          steps:[{after:'a',kind:'search',state:'done',count:2},{after:'a',kind:'command',state:'done',count:3},{after:'p',kind:'read',file:'activity.ts',state:'done',count:1}],
          items:[{id:'q',kind:'progress',text:'',questions:[{key:'q',title:'允许显示这张图片吗？',options:['允许']}]},
            {id:'a',kind:'user',text:'允许',replies:[{key:'q',question:'允许显示这张图片吗？',answer:'允许'}]},
            {id:'p',kind:'progress',text:'正在修正共享状态显示'}]}],
        activeId:runId,requests:[],settings:{},review:{turnId:runId,state:'tracking',checks:[]}
      }})
      const json = row ? {
        review:{turnId:runId,state:'pending',replyId:'answer',checks:[]},turns:[{id:runId,status:'completed',finalId:'answer',editItemId:'user',
          steps:[{after:'p',kind:'command',state:'done',count:2}],
          items:[{id:'user',kind:'user',text:edit?.text??'原始问题',clientId:edit?.clientId},{id:'p',kind:'progress',text:'正在修正共享状态显示'},{id:'answer',kind:'answer',text:row.title+'的答复'}]}],
        activeId:null,requests:[],settings:{},macVerificationSupported:true
      } : {'/threads':{threads},'/account':{limits:[]},'/models':{models:[]},'/projects':{projects:[project]}}[target]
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
  await page.goto(origin)
  await page.getByText(windows ? '正在等待 Codex 连接。' : '等待桌面任务结束').waitFor()
  available = true
  const batch=page.getByRole('button',{name:'全部已读（2）'})
  page.once('dialog',d=>d.dismiss())
  await batch.click()
  assert.ok(unread.every(row=>row.unreadReply))
  page.once('dialog',d=>d.accept())
  await batch.click()
  await page.locator('[data-group="未读回复"]').waitFor({state:'detached'})
  assert.ok(unread.every(row=>!row.unreadReply && row.reviewPending))
  await page.locator('[data-thread-id="'+id+'"] .phone-thread').first().click()
  await page.getByText('正在思考',{exact:true}).waitFor()
  assert.equal(await page.locator('.workspace-context').textContent(),'· '+host)
  await page.getByText('已查看 activity.ts',{exact:true}).waitFor()
  assert.equal(await page.getByText('允许显示这张图片吗？',{exact:true}).count(),1)
  assert.equal(await page.locator('.phone-questions').count(),0)
  assert.equal(await page.locator('.question-replies').evaluate(el => getComputedStyle(el).backgroundColor),'rgb(231, 243, 255)')
  assert.equal(await page.getByText(/正在修正共享状态显示/).count(),1)
  assert.equal(await page.locator('.tool-activity').count(),0)
  assert.equal(await page.locator('.task-review').count(),0)
  assert.equal(await page.getByText('正在恢复实时连接').count(),0)
  await page.getByText('已搜索文件 2 次，已运行 3 条命令',{exact:true}).waitFor()
  const mobile = page.viewportSize()
  for (const size of [{width:1024,height:768}, mobile]) {
    await page.setViewportSize(size)
    await page.locator('.shared-chat').waitFor()
    assert.ok(await page.locator('.shared-chat').evaluate(el => el.scrollWidth <= el.clientWidth))
    if (process.env.CHECK_LAYOUT) await page.locator('.shared-chat').screenshot({path:'.tmp/chat-'+size.width+'.png'})
  }
  running=false
  await page.getByText('桌面任务的答复').waitFor()
  await page.getByText('原始问题').waitFor()
  assert.equal(await page.locator('.shared-step,.phone-message--progress,.phone-finished,.phone-activity').count(),0)
  assert.equal(await page.getByText(/主控|接管|交还|待验收|完成后验收|将此会话交给桌面|Mac 验证模板/).count(),0)
  assert.equal(await page.locator('.task-review').count(),0)
  await page.getByRole('button',{name:'复制回答'}).click()
  await page.getByTitle('已复制').waitFor()
  assert.equal(await page.evaluate(()=>window.mockCopy),'桌面任务的答复')
  await page.getByLabel('更多操作').click()
  await page.getByRole('button',{name:'查看执行过程'}).click()
  await page.getByText('已运行 2 条命令').waitFor()
  await page.getByLabel('更多操作').click()
  await page.getByRole('button',{name:'收起执行过程'}).click()
  assert.equal(await page.locator('.shared-step').count(),0)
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
  await page.locator('.phone-new-action').click()
  await page.getByLabel('新会话草稿').fill('创建测试会话')
  await page.getByLabel('创建并发送').click()
  await page.getByText('新会话的答复').waitFor()
  assert.equal(submissions,1)
  if (!windows) {
    const open = target => page.evaluate(detail => !window.dispatchEvent(
      new CustomEvent('tailagent-open',{detail,cancelable:true})
    ),target)
    assert.equal(await open('native=invalid'),false)
    assert.equal(await open('native='+session.scope+'.'+id),true)
    await page.getByText('桌面任务的答复').waitFor()
    assert(!page.url().includes(id))
    threads[0].running = true
    assert.equal(await open('inbox'),true)
    const inbox=page.getByRole('dialog',{name:'通知待办'})
    await inbox.getByText('Mac · 当前任务').waitFor()
    await inbox.getByRole('button',{name:/新会话.*进行中/}).click()
    await page.getByText('新会话的答复').waitFor()
    assert.equal(submissions,1)
  }
  console.log(host+' workspace smoke passed')
} finally {
  await browser.close()
  if (errors.length) throw errors[0]
}
