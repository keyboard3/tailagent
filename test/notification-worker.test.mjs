import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { mobileServer } from '../src/http.mjs'

const worker=await readFile(new URL('../web/public/sw.js',import.meta.url),'utf8')
test('push settings require a same-origin request and never return credentials',async t=>{
  const calls=[]
  const push={publicKey:'public',privateKey:'private',handle:async request=>{
    calls.push(request)
    return {subscribed:true,token:'secret'}
  }}
  const server=mobileServer({},{push,dist:'web/public'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const origin='http://127.0.0.1:'+server.address().port
  const url=origin+'/api/push'
  assert.deepEqual(await (await fetch(url)).json(),{publicKey:'public'})
  const sw=await fetch(origin+'/sw.js')
  assert.match(sw.headers.get('content-type'),/javascript/)
  assert.equal(sw.headers.get('cache-control'),'no-store')
  assert.equal(await sw.text(),worker)
  const post=(headers={},body='{"action":"sync"}')=>fetch(url,{
    method:'POST',headers:{origin,'content-type':'application/json','x-mobile-request':'1',...headers},body})
  for(const h of [{origin:'https://example.org'},{'sec-fetch-site':'cross-site'},{'x-mobile-request':''},{'content-type':'text/plain'}])
    assert.equal((await post(h)).status,403)
  assert.equal((await post({},'{')).status,400)
  assert.equal((await post({},'x'.repeat(32769))).status,413)
  assert.deepEqual(calls,[])
  assert.deepEqual(await (await post()).json(),{subscribed:true})
  assert.deepEqual(calls,[{action:'sync'}])
})
test('worker shows generic notification, updates count, and routes clicks only to this application',async()=>{
  const origin='https://phone.example.org'
  const listeners={},messages=[],opened=[],badges=[],notifications=[]
  const tabs=[{url:origin+'/unrelated'},{url:'https://example.com/'}]
  const self={
    location:{origin},navigator:{setAppBadge:async n=>badges.push(n)},
    registration:{showNotification:async (title,options)=>notifications.push({title,options})},
    clients:{matchAll:async()=>tabs,openWindow:async url=>opened.push(url)},
    addEventListener:(name,listener)=>{listeners[name]=listener}
  }
  runInNewContext(worker,{self,URL})
  assert.equal(listeners.fetch,undefined)
  const fire=(name,event)=>{
    let done
    listeners[name]({...event,waitUntil:p=>{done=p}})
    return done
  }
  const threadId=randomUUID()
  const click=id=>fire('notificationclick',{notification:{data:{threadId:id},close(){}}})
  await click('https://example.com/')
  assert.equal(opened.length,0)
  await click(threadId)
  assert.deepEqual(opened,[origin+'/#reply='+threadId])
  let focused=false
  tabs.push({url:origin+'/',focus:async()=>{focused=true},postMessage:m=>messages.push(m)})
  const data={json:()=>({threadId,count:3,title:'private',text:'private'})}
  await fire('push',{data})
  assert.deepEqual(badges,[3])
  assert.equal(notifications[0].title,'有新回复')
  assert.equal(notifications[0].options.tag,'reply-'+threadId)
  assert.ok(!JSON.stringify(notifications).includes('private'))
  await click(threadId)
  assert.equal(focused,true)
  assert.equal(opened.length,1)
  assert.deepEqual(messages.map(m=>m.type),['reply-arrived','open-reply'])
  assert.ok(messages.every(m=>m.threadId===threadId))
})
