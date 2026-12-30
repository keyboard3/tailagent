// Real app, HTTP routes and worker registration. Device APIs and delivery are simulated.
import {chromium, devices} from 'playwright'
import {randomUUID,randomBytes} from 'node:crypto'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {once} from 'node:events'
import {generateVAPIDKeys} from 'web-push'
import assert from 'node:assert/strict'
import {mobileServer} from '../src/http.mjs'
import {createPush} from '../src/push.mjs'

await mkdir('.tmp',{recursive:true})
const root=await mkdtemp(process.cwd()+'/.tmp/push-')
const threads=['甲','乙'].map(title=>({id:randomUUID(),title,project:'测试',updatedAt:Date.now()/1000}))
const replies=[], deliveries=[]
const gateway={
  list:async()=>({threads,nextCursor:null}),
  history:async id=>({turns:replies.filter(r=>r.thread.id===id).map(r=>({
    id:r.turnId,status:'completed',items:[{kind:'answer',id:r.itemId,text:'已完成'+r.thread.title},
      ...(id===threads[0].id?[{kind:'answer',id:'later',text:'后续回复。'.repeat(600)}]:[])]
  })),writable:true,reason:'',nextCursor:null}),
  replies:async()=>({now:Date.now(),replies}),
  projects:async()=>({projects:[]})
}
const push=await createPush({root,gateway,subject:'https://example.org/contact',interval:250,
  send:async (_,body)=>{deliveries.push(JSON.parse(body));return {statusCode:201}}})
// OwnerShell checks the direct desktop session before showing local settings.
const desktop={mode:'desktop',host:'Mac',local:true,generation:randomUUID()}
const server=mobileServer(gateway,{push,interval:120,owner:{
  legacy(){},
  async request(path){assert.equal(path,'/status');return desktop}
}})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try{
  const url='http://127.0.0.1:'+server.address().port+'/'
  browser=await chromium.launch({channel:'chrome'})
  const context=await browser.newContext({...devices['Pixel 7'],viewport:{width:320,height:720},deviceScaleFactor:1})
  const issues=[]
  const unknownAbort='Provider endpoint https://fcm.googleapis.com/fcm/send/private-token'
  context.on('weberror',e=>issues.push(e.error().message))
  await context.addInitScript(({keys})=>{
    const read=()=>JSON.parse(localStorage.getItem('mockSub')||'null')
    const sub=()=>{
      const stored=read()
      if (!stored) return null
      return {...stored,options:{applicationServerKey:new Uint8Array(stored.applicationServerKey).buffer},
        toJSON:()=>({endpoint:stored.endpoint,keys:stored.keys,expirationTime:null}),
        unsubscribe:async()=>{ localStorage.removeItem('mockSub');return true }}
    }
    let permission='default'
    window.mockPush={attempts:0,abortMessages:[]}
    Object.defineProperty(Notification,'permission',{get:()=>read()?'granted':permission})
    Notification.requestPermission=async()=>{ permission='granted';return permission }
    PushManager.prototype.getSubscription=async()=>sub()
    PushManager.prototype.subscribe=async options=>{
      if (!navigator.userActivation.isActive) throw Error('Missing user gesture')
      permission='granted'
      window.mockPush.attempts++
      if (window.mockPush.abortMessages.length) {
        throw new DOMException(window.mockPush.abortMessages.shift(),'AbortError')
      }
      localStorage.setItem('mockSub',JSON.stringify({endpoint:'https://fcm.googleapis.com/fcm/send/'+keys.auth,
        keys,applicationServerKey:[...new Uint8Array(options.applicationServerKey)]}))
      return sub()
    }
    navigator.setAppBadge=async n=>{window.badge=n}
    navigator.clearAppBadge=async()=>{window.badge=0}
  },{keys:{auth:randomBytes(16).toString('base64url'),p256dh:generateVAPIDKeys().publicKey}})
  const p=await context.newPage()
  p.setDefaultTimeout(12000)
  await p.route('**/api/replies',route=>route.fulfill({status:503,json:{message:'回复暂不可用'}}))
  const repliesUnavailable=p.waitForResponse(r=>r.url().endsWith('/api/replies')&&r.status()===503)
  await p.goto(url)
  await repliesUnavailable
  await p.locator('.sidebar-menu').tap()
  const on=p.locator('.push-enable'),off=p.locator('.push-disable')
  await on.waitFor()
  assert.equal(await p.evaluate(()=>localStorage.getItem('mockSub')),null)
  await p.evaluate(message=>{window.mockPush.abortMessages=[message]},unknownAbort)
  const isSubscribe=r=>r.url().endsWith('/api/push')&&r.request().method()==='POST'&&
    r.request().postDataJSON().action==='subscribe'
  const saved=p.waitForResponse(isSubscribe)
  await on.tap()
  assert.deepEqual(await (await saved).json(),{subscribed:true})
  await off.waitFor()
  assert.equal(await off.isChecked(),true)
  assert.equal(await p.locator('#push-status').count(),0)
  assert.equal(await p.evaluate(()=>window.mockPush.attempts),2)
  await p.unroute('**/api/replies')
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await p.screenshot({path:'.tmp/push-settings.png'})
  const worker=context.serviceWorkers()[0]
  assert.equal(worker.url(),url+'sw.js')
  const add=thread=>replies.unshift({thread,turnId:randomUUID(),itemId:randomUUID(),at:Date.now()})
  const message=async(type,threadId)=>worker.evaluate(async msg=>{
    for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true})) client.postMessage(msg)
  },{type,threadId})
  await p.waitForFunction(()=>localStorage.getItem('codex-mobile:replies:v1'))
  add(threads[1])
  await message('reply-arrived',threads[1].id)
  await p.waitForFunction(()=>window.badge===1)
  const synced=p.waitForResponse(r=>r.url().endsWith('/api/push')&&r.request().method()==='POST'&&
    r.request().postDataJSON().seen?.some(row=>row.threadId===threads[1].id&&!row.unread))
  await message('open-reply',threads[1].id)
  await p.getByText('已完成乙',{exact:true}).waitFor()
  await p.waitForFunction(()=>window.badge===0)
  await synced
  await p.close()
  add(threads[0])
  const waitUntil=Date.now()+13000
  while(!deliveries.some(x=>x.threadId===threads[0].id)&&Date.now()<waitUntil)
    await new Promise(r=>setTimeout(r,150))
  assert.ok(deliveries.some(x=>x.threadId===threads[0].id&&x.count===1))
  const next=await context.newPage()
  next.setDefaultTimeout(12000)
  const destination=deliveries.find(x=>x.threadId===threads[0].id).destination
  assert.equal(destination,['mac',threads[0].id,'reply',replies[0].turnId,replies[0].itemId,replies[0].at].join('/'))
  await next.goto(url+'#notice='+destination)
  await next.getByText('已完成甲',{exact:true}).waitFor()
  assert.equal(new URL(next.url()).hash,'')
  await next.waitForFunction(id=>{
    const row=document.querySelector('[data-answer-id="'+id+'"]')
    return row && row.getBoundingClientRect().top>=0 && row.getBoundingClientRect().bottom<innerHeight
  },replies[0].itemId)
  assert.equal(await next.getByRole('dialog',{name:'通知待办'}).isVisible(),false)
  await worker.evaluate(async destination=>{
    for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true})) client.postMessage({type:'open-notice',destination})
  },['mac',threads[1].id,'failed',replies[1].turnId].join('/'))
  await next.getByText('已完成乙',{exact:true}).waitFor()
  assert.equal(await next.getByRole('dialog',{name:'通知待办'}).isVisible(),false)
  await next.locator('.conversation-header .mobile-menu').tap()
  await next.locator('.sidebar-menu').tap()
  await next.locator('.push-disable').tap()
  const nextOn=next.locator('.push-enable'),status=next.locator('#push-status')
  await nextOn.waitFor()
  assert.equal(await next.evaluate(()=>localStorage.getItem('mockSub')),null)
  let attempts=0
  for (const [message,code] of [
    ['Registration failed - push service error','P2-service'],
    ['Registration failed - push service not available','P2-unavailable'],
    ['Registration failed - could not connect to push server','P2-network'],
    ['Registration failed - storage error','P2-storage'],
    [unknownAbort,'P2-abort']
  ]) {
    await next.evaluate(message=>{window.mockPush.abortMessages=[message,message]},message)
    await nextOn.tap()
    await status.filter({hasText:code}).waitFor()
    attempts+=2
    assert.deepEqual(await next.evaluate(()=>({attempts:window.mockPush.attempts,
      permission:Notification.permission,subscription:localStorage.getItem('mockSub')})),
      {attempts,permission:'granted',subscription:null})
  }
  assert.match(await status.innerText(),/权限已允许/)
  assert.doesNotMatch(await next.locator('body').innerText(),/private-token|Provider endpoint|AbortError/)

  await next.route('**/api/push',route=>{
    const request=route.request()
    if (request.method()==='POST'&&request.postDataJSON().action==='subscribe') {
      return route.fulfill({status:403,json:{message:'通知设置未能保存。'}})
    }
    return route.continue()
  })
  const rejected=next.waitForResponse(isSubscribe)
  await nextOn.tap()
  assert.equal((await rejected).status(),403)
  await status.filter({hasText:'P3-403'}).waitFor()
  assert.ok(await next.evaluate(()=>localStorage.getItem('mockSub')))
  assert.deepEqual(issues,[])
  console.log('push smoke passed')
}finally{
  await browser?.close()
  push.close()
  server.closeAllConnections()
  server.close()
  await rm(root,{recursive:true,force:true})
}
