// Run after building. All requests are handled in this browser context.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {chromium, devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const browser = await chromium.launch({channel:'chrome'})
const windows = process.argv.includes('--windows')
const assets = createWebAssets({dist:resolve('dist'),windows})
const origin = 'https://relay.invalid'
const session = {host:windows?'Windows':'Mac',available:true,scope:'a'.repeat(43),generation:'b'.repeat(43)}
const id = randomUUID(), turnId = randomUUID()
const thread = '/threads/'+id
const other = randomUUID(), missing = randomUUID(), old = randomUUID()
const models = ['first','second'].map(id=>({id,displayName:id,efforts:['low','high']}))
const errors = [], writes = []
const oldRow = {id:old,title:'旧链接会话',createdAt:1,updatedAt:10,pinned:false,canPin:true,project:''}
let running = true
let interrupted = false
let resumeAccepted = false
let releaseResume
const resumeGate = new Promise(resolve=>{releaseResume=resolve})
let settings = {version:'v1',model:'first',reasoningEffort:'low',access:'workspace-write',approval:'on-request'}
try {
  const page = await browser.newPage({...devices['iPhone 13'],serviceWorkers:'block'})
  page.setDefaultTimeout(15000)
  page.on('pageerror',error=>errors.push(error))
  await page.route('**/*',async route=>{
    try {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin,origin)
      const path = url.pathname
      if(!path.startsWith('/api/'))return await route.fulfill(await assets(path))
      if(path==='/api/owner/status')return await route.fulfill({json:{
        mode:'desktop',trusted:true,sharedWorkspace:true,host:windows?'Windows':'Mac',generation:randomUUID()
      }})
      if(path==='/api/shared/status')return await route.fulfill({json:{available:true}})
      const prefix = '/api/shared/workspace'
      assert.ok(path.startsWith(prefix),path)
      const target = path.slice(prefix.length)
      if(target==='/status')return await route.fulfill({json:session})
      assert.equal(req.headers()['x-owner-generation'],session.generation)
      if(target.endsWith('/live'))return route.fulfill({json:{items:[]}})
      if(req.method()==='POST'){
        if(target==='/threads/'+old){
          const body=req.postDataJSON()
          assert.equal(body.action,'pin')
          assert.equal(body.pinned,!oldRow.pinned)
          oldRow.pinned=body.pinned
          return route.fulfill({json:{state:'confirmed',pinned:body.pinned}})
        }
        assert.equal(target,thread)
        const body = req.postDataJSON()
        writes.push(body)
        assert.equal(running,false)
        if(body.action==='settings'){
          if(writes.length===1)return await route.fulfill({status:400,json:{message:'模拟设置失败'}})
          settings = {...settings,version:'v2',model:body.model,reasoningEffort:body.effort,access:body.access ?? settings.access}
          return await route.fulfill({json:{...settings,effort:body.effort}})
        }
        if(body.action==='resume'){
          assert.equal(typeof body.clientId,'string')
          assert.ok(body.clientId)
          assert.equal(body.expectedTurnId,turnId)
          assert.equal(body.text,undefined)
          if(!resumeAccepted)return await route.fulfill({json:{state:'rejected',message:'模拟恢复失败'}})
          await resumeGate
          interrupted = false
          return await route.fulfill({json:{state:'accepted'}})
        }
        assert.equal(body.action,'send')
        return await route.fulfill({json:{state:'accepted'}})
      }
      if(target==='/threads/'+missing+'/summary')return route.fulfill({json:{thread:null}})
      if(target==='/threads/'+old+'/summary')return route.fulfill({json:{thread:oldRow}})
      if(target==='/threads/'+other+'/summary')return route.fulfill({json:{thread:{id:other,title:'目标会话',
        createdAt:Math.floor(Date.now()/1000),updatedAt:10,pinned:false,canPin:false,project:''}}})
      if(target==='/threads/'+other||target==='/threads/'+old)return route.fulfill({json:{activeId:null,requests:[],settings,
        turns:[{id:randomUUID(),status:'completed',items:[{id:'back',kind:'answer',text:'[回到任务](https://chatgpt.com/c/'+id+')'}]}]}})
      const json = target===thread ? {
        contextUsage:{used:running?64000:32000,size:128000},
        activeId:running?turnId:null,requests:[],settings:running&&!windows?{...settings,version:undefined}:settings,
        turns:[{id:turnId,status:running?'inProgress':interrupted?'interrupted':'completed',finalId:'answer',
          items:[{id:'question',kind:'user',text:'当前任务'},{id:'links',kind:'answer',
            text:`[早期会话](https://chatgpt.com/c/${old}) [站内会话](https://chatgpt.com/c/${other}) [网页会话](https://chatgpt.com/c/${missing}) [扩展消息安全治理新会话](codex://threads/${other})。 codex://threads/${id} [无效](codex://threads/invalid)`},
            ...(!running?[{id:'answer',kind:'answer',text:'本轮结束'}]:[])]}]
      } : {'/threads':{threads:[...(oldRow.pinned?[oldRow]:[]),{id,title:'模型测试',updatedAt:Date.now()/1000,pinned:true}]},
        '/models':{models},'/account':{limits:[]},'/projects':{projects:[]}}[target]
      assert.ok(json,target)
      await route.fulfill({json})
    } catch(error) {
      errors.push(error)
      await route.abort()
    }
  })
  await page.goto(origin)
  await page.locator('[data-thread-id="'+id+'"] .phone-thread').first().click()
  const draft = page.getByLabel('会话草稿',{exact:true})
  await draft.fill('下一轮草稿')
  const usage = page.locator('.context-usage')
  await usage.getByRole('button',{name:/上下文已用 50%/}).tap()
  await usage.getByText('64,000 / 128,000 tokens').waitFor()
  await page.getByRole('link',{name:'网页会话'}).click()
  await page.getByText(/没有找到这段会话/).waitFor()
  const dialog = page.getByRole('dialog',{name:'会话链接'})
  const bounds = await dialog.boundingBox()
  assert.ok(Math.abs(bounds.y + bounds.height - page.viewportSize().height) < 2)
  assert.equal(await dialog.getByRole('link').getAttribute('href'),'https://chatgpt.com/c/'+missing)
  await dialog.getByRole('button',{name:'留在当前会话'}).click()
  assert.equal(await page.getByRole('link',{name:'无效'}).count(),0)
  assert.equal(await page.getByRole('link',{name:'codex://threads/'+id}).getAttribute('href'),'#reply='+id)
  await page.getByRole('link',{name:'扩展消息安全治理新会话'}).click()
  await usage.waitFor({state:'detached'})
  await page.getByRole('link',{name:'回到任务'}).click()
  const pins = page.locator('[data-group="已置顶"] [data-thread-id]')
  assert.deepEqual(await pins.evaluateAll(rows=>rows.map(row=>row.dataset.threadId)),[id])
  await page.getByRole('link',{name:'站内会话'}).click()
  await page.getByRole('link',{name:'回到任务'}).click()
  await page.getByRole('link',{name:'早期会话'}).click()
  const current = page.locator('.current-thread')
  const oldPin = pins.filter({hasText:'旧链接会话'})
  await page.locator('.phone-header .phone-menu').click()
  await current.getByRole('button',{name:'置顶当前会话：旧链接会话'}).click()
  await oldPin.waitFor()
  await current.locator('[aria-current]').click()
  await page.getByRole('link',{name:'回到任务'}).click()
  await page.reload()
  await page.getByText('当前任务',{exact:true}).waitFor()
  await page.locator('.phone-header .phone-menu').click()
  await oldPin.locator('.phone-thread').click()
  await page.locator('.phone-header .phone-menu').click()
  await current.getByRole('button',{name:'取消置顶当前会话：旧链接会话'}).click()
  await oldPin.waitFor({state:'detached'})
  await current.getByRole('button',{name:'置顶当前会话：旧链接会话'}).waitFor()
  await current.locator('[aria-current]').click()
  await page.getByRole('link',{name:'回到任务'}).click()
  await page.getByText('当前任务',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'下一轮草稿')
  assert.equal(page.context().pages().length,1)
  await page.locator('.model-trigger').click()
  await page.getByRole('button',{name:'second',exact:true}).click()
  await page.locator('.effort-trigger').click()
  await page.locator('.picker-option').last().click()
  await page.getByRole('button',{name:'取消预选',exact:true}).waitFor()
  if(windows){
    await page.locator('.access-choice').click()
    await page.getByRole('dialog',{name:'执行权限与审批'}).getByRole('button',{name:'只读'}).click()
    await page.getByRole('button',{name:'预选下轮设置'}).click()
  }
  assert.deepEqual(writes,[])
  running = false
  interrupted = true
  await page.getByText('本轮结束',{exact:true}).waitFor()
  await usage.getByRole('button',{name:/上下文已用 25%/}).waitFor()
  assert.deepEqual(writes,[])
  const send = page.locator('.phone-send')
  const resume = page.getByRole('button',{name:'恢复执行',exact:true})
  assert.equal(await resume.count(),0)
  await send.click()
  await page.getByText(/草稿已保留/).waitFor()
  assert.equal(await draft.inputValue(),'下一轮草稿')
  await draft.fill('')
  await resume.waitFor()
  const expected = {action:'settings',model:'second',effort:'high',version:'v1',expectedTurnId:turnId,
    ...(windows?{access:'read-only',confirmFull:false}:{})}
  assert.deepEqual(writes,[expected])
  await resume.click()
  await page.getByText('模拟恢复失败',{exact:false}).waitFor()
  assert.deepEqual(writes.map(body=>body.action),['settings','settings','resume'])
  assert.equal(await page.getByText('尚未确认送达',{exact:true}).count(),0)
  resumeAccepted = true
  const resuming = page.waitForRequest(request=>request.method()==='POST' && request.postDataJSON().action==='resume')
  await resume.click()
  await resuming
  await page.waitForFunction(()=>document.querySelector('.phone-send')?.disabled===true)
  await resume.evaluate(button=>button.click())
  assert.deepEqual(writes.map(body=>body.action),['settings','settings','resume','resume'])
  releaseResume()
  await resume.waitFor({state:'detached'})
  await draft.fill('下一轮草稿')
  const sent = page.waitForResponse(response=>response.request().method()==='POST' &&
    response.request().postDataJSON().action==='send')
  await send.click()
  await sent
  assert.deepEqual(writes.map(body=>body.action),['settings','settings','resume','resume','send'])
  assert.deepEqual(writes[1],expected)
  assert.equal(writes[4].text,'下一轮草稿')
  console.log('Shared model smoke passed')
} finally {
  await browser.close()
  if(errors.length)throw errors[0]
}
