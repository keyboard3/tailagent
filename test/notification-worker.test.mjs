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
test('worker keeps reply and inbox notifications private and routes clicks only to this application',async()=>{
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
  const click=data=>fire('notificationclick',{notification:{data,close(){}}})
  await click({threadId:'https://example.com/'})
  assert.equal(opened.length,0)
  await click({threadId})
  assert.deepEqual(opened,[origin+'/#reply='+threadId])
  const eventId=randomUUID()
  await click({eventId:'https://example.com/'})
  assert.equal(opened.length,1)
  await click({eventId})
  assert.deepEqual(opened,[origin+'/#reply='+threadId,origin+'/#inbox'])
  let focused=false
  tabs.push({url:origin+'/',focus:async()=>{focused=true},postMessage:m=>messages.push(m)})
  const data={json:()=>({threadId,count:3,title:'private',text:'private'})}
  await fire('push',{data})
  assert.deepEqual(badges,[3])
  assert.equal(notifications[0].title,'有新回复')
  assert.equal(notifications[0].options.tag,'reply-'+threadId)
  assert.ok(!JSON.stringify(notifications).includes('private'))
  await click({threadId})
  assert.equal(focused,true)
  assert.equal(opened.length,2)
  assert.deepEqual(messages.map(m=>m.type),['reply-arrived','open-reply'])
  assert.ok(messages.every(m=>m.threadId===threadId))

  const inboxPush=value=>fire('push',{data:{json:()=>value}})
  for(const value of [{kind:'unknown',eventId,threadId},{kind:'waitingAnswer',eventId:'invalid',threadId},{eventId,threadId}]) {
    await inboxPush(value)
  }
  assert.equal(notifications.length,1)
  for(const [kind,title] of [
    ['waitingAnswer','有待回答的问题'],
    ['waitingApproval','有待审批的请求'],
    ['waitingBoth','有待回答和待审批的请求'],
  ]) {
    await inboxPush({kind,eventId,threadId,count:9,title:'private',text:'private',command:'private'})
    const notice=notifications.at(-1)
    assert.equal(notice.title,title)
    assert.equal(notice.options.tag,'inbox-'+eventId)
    assert.equal(JSON.stringify(notice.options.data),JSON.stringify({eventId}))
    assert.ok(!JSON.stringify(notice).includes('private'))
  }
  assert.equal(notifications.length,4)
  assert.deepEqual(badges,[3])
  focused=false
  await click(notifications.at(-1).options.data)
  assert.equal(focused,true)
  assert.equal(opened.length,2)
  assert.deepEqual(JSON.parse(JSON.stringify(messages.slice(2))),[
    {type:'inbox-arrived'},{type:'inbox-arrived'},{type:'inbox-arrived'},{type:'open-inbox'},
  ])
  for(const event of [{threadId},{eventId,kind:'waitingAnswer'},{threadId,kind:'failed'}]){
    await fire('push',{data:{json:()=>({...event,details:{title:'部署',text:'检查结果'}})}})
    const notice=notifications.at(-1)
    assert.match(notice.title,/Codex .*部署/)
    assert.equal(notice.options.body,'检查结果')
    assert.ok(!JSON.stringify(notice.options.data).includes('检查结果'))
  }
  for (const event of [{threadId},{eventId,kind:'waitingApproval'},{threadId,kind:'failed'}]) {
    const destination='a'.repeat(43)+'/'+threadId+'/'+(event.kind||'reply')+'/turn'
    const client=tabs.at(-1)
    await inboxPush({...event,destination})
    const notice=notifications.at(-1)
    await click(notice.options.data)
    assert.equal(messages.at(-1).type,'open-notice')
    assert.equal(messages.at(-1).destination,destination)
    tabs.pop()
    await click(notice.options.data)
    assert.equal(opened.at(-1),origin+'/#notice='+destination)
    tabs.push(client)
  }
})

test('Hermes notifications contain no task details and open only a valid connection destination',async()=>{
  const origin='https://fixture.invalid'
  const listeners={},notes=[],opened=[],messages=[]
  const tabs=[]
  const self={location:{origin},registration:{showNotification:(title,options)=>notes.push({title,options})},
    clients:{matchAll:async()=>tabs,openWindow:url=>opened.push(url)},addEventListener:(key,fn)=>listeners[key]=fn}
  runInNewContext(worker,{self,URL})
  const fire=async(key,params)=>{
    let done
    listeners[key]({...params,waitUntil:promise=>{done=promise}})
    await done
  }
  const send=destination=>fire('push',{data:{json:()=>({kind:'hermes',destination,details:{title:'private',text:'private'}})}})
  const click=data=>fire('notificationclick',{notification:{data,close(){}}})
  const destination='hermes/'+randomUUID()+'/'+'t'.repeat(43)
  await send(destination+'/other')
  await send('https://example.org/')
  assert.equal(notes.length,0)
  await send(destination)
  assert.equal(notes.length,1)
  assert.ok(!JSON.stringify(notes).includes('private'))
  await click(notes[0].options.data)
  assert.deepEqual(opened,[origin+'/#notice='+destination])
  tabs.push({url:origin+'/',focus:()=>{},postMessage:value=>messages.push(value)})
  await click(notes[0].options.data)
  assert.equal(messages[0].destination,destination)
  assert.equal(messages[0].type,'open-notice')
})
