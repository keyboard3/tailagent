// Production UI against an isolated gateway. No live threads or system notifications.
import { chromium,devices } from 'playwright'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { mobileServer } from '../src/http.mjs'

const threads=['甲','乙'].map((title,i)=>({id:randomUUID(),title,project:'/work/mock',updatedAt:2-i,pinned:i===1}))
const histories=new Map(threads.map(t=>[t.id,[]]))
const latest=new Map()
let requests=0
function reply(thread,at=Date.now()){
  const item={id:randomUUID(),kind:'answer',text:'完成了 '+randomUUID()}
  const turn={id:randomUUID(),status:'completed',items:[item]}
  histories.get(thread.id).push(turn)
  latest.set(thread.id,{thread,turnId:turn.id,itemId:item.id,at})
  return item.text
}
reply(threads[0],Date.now()-60000)
reply(threads[1],Date.now()-60000)
const server=mobileServer({
  list:async()=>({threads,nextCursor:null}),
  projects:async()=>({projects:[]}),
  history:async id=>({turns:histories.get(id),writable:true,reason:'',nextCursor:null}),
  replies:async()=>{requests++;return {now:Date.now(),replies:[...latest.values()]}}
},{interval:100})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try {
  browser=await chromium.launch({channel:'chrome'})
  const p=await browser.newPage({...devices['Pixel 7'],viewport:{width:320,height:700},deviceScaleFactor:1})
  p.setDefaultTimeout(15000)
  const issues=[]
  p.on('pageerror',e=>issues.push(e.message))
  const poll=()=>p.waitForResponse(r=>r.url().endsWith('/api/replies')&&r.status()===200)
  await Promise.all([poll(),p.goto('http://127.0.0.1:'+server.address().port)])
  const toast=p.locator('.reply-toast')
  const unread=p.locator('.thread-row.unread')
  await p.locator('.thread-button').filter({hasText:'甲'}).first().tap()
  await p.locator('.conversation-header .breadcrumb').waitFor()
  await p.getByText(histories.get(threads[0].id)[0].items[0].text,{exact:true}).waitFor()
  assert.equal(await toast.count(),0)
  assert.equal(await unread.count(),0)
  const visible=reply(threads[0])
  await p.getByText(visible,{exact:true}).waitFor()
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  const answer=reply(threads[1])
  await toast.waitFor()
  await p.locator('.conversation-header .mobile-menu.has-unread').waitFor()
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.equal(await unread.filter({hasText:'甲'}).count(),0)
  assert.ok(await unread.filter({hasText:'乙'}).count()>0)
  await toast.tap()
  await p.getByText(answer,{exact:true}).waitFor()
  await unread.first().waitFor({state:'detached'})
  await toast.waitFor({state:'hidden'})
  await Promise.all([poll(),p.reload()])
  await p.locator('.thread-row').first().waitFor()
  assert.equal(await unread.count(),0)
  assert.equal(await toast.count(),0)
  reply(threads[0])
  await poll()
  await unread.first().waitFor()
  await Promise.all([poll(),p.reload()])
  await unread.first().waitFor()
  assert.match(await unread.first().innerText(),/甲/)
  assert.deepEqual(issues,[])
  console.log('reply smoke passed',requests)
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
