import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {request} from 'node:http'
import {mkdtemp,rm,mkdir,writeFile,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createServeIdentity} from '../src/owner-identity.mjs'
import {createCompanion} from '../src/server.mjs'
import {fixture} from './platform-fixture.mjs'

const host='test-machine.sample.ts.net:10444'
const origin='https://'+host
async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'platform-check-'))
 const {platforms,events,pending}=fixture(root)
 const state={BackendState:'Running',Self:{ID:'testnode',UserID:1,Online:true,DNSName:'test-machine.sample.ts.net.'},User:{1:{ID:1,LoginName:'sample@example.test'}}}
 const {server}=createCompanion({host,platforms,identify:createServeIdentity(host,{read:async()=>state})})
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true})})
 const call=(path,body,additional={})=>new Promise((resolve,reject)=>{
  const headers={Host:host,'Tailscale-User-Login':'sample@example.test','X-Mobile-Request':'1',Origin:origin,'Content-Type':'application/json',...additional}
  const r=request({hostname:'127.0.0.1',port:server.address().port,method:body?'POST':'GET',path,headers},res=>{
    const parts=[]
    res.on('data',chunk=>parts.push(chunk))
    res.on('end',()=>resolve({status:res.statusCode,headers:{'content-type':res.headers['content-type'],'content-security-policy':res.headers['content-security-policy']},body:Buffer.concat(parts)}))
  })
  r.on('error',reject)
  r.end(body)
 })
 return {call,events,state,pending,root}
}
test('preview requires owner, a displayed assistant link and explicit confirmation',async t=>{
 const {call,pending,root}=await setup(t)
 const api=async(path,data)=>JSON.parse((await call('/api/platforms/deepseek'+path,JSON.stringify(data))).body)
 const {rows,epoch}=await api('',{action:'connect'})
 const threadId=rows[0].id
 const {revision}=await api('/'+threadId,{action:'open',epoch})
 const path=join(await realpath(root),'note.md')
 await writeFile(path,'# Note')
 const text='[note]('+path+')'
 await api('/'+threadId,{action:'send',text,revision,epoch})
 const preview=(confirmed,headers)=>call('/api/file-preview',JSON.stringify({platform:'deepseek',threadId,path,confirmed}),headers)
 assert.equal((await preview(true)).status,400)
 const agent=pending.get('deepseek')
 agent.emit('agent_message_chunk',text)
 agent.resolve({stopReason:'end_turn'})
 await call('/api/platforms/deepseek/'+threadId)
 assert.equal((await preview(true,{'Tailscale-User-Login':'other@example.test'})).status,403)
 const prompt=await preview(false)
 assert.equal(prompt.status,409)
 assert.equal(JSON.parse(prompt.body).confirm,true)
 const result=await preview(true)
 assert.equal(result.status,200)
 assert.equal(Buffer.from(JSON.parse(result.body).data,'base64').toString(),'# Note')
})
test('companion accepts an explicit decision for an active ACP permission',async t=>{
 const {call,pending}=await setup(t)
 const api=async(path,data)=>{
  const res=await call('/api/platforms/deepseek'+path,data&&JSON.stringify(data))
  assert.equal(res.status,200)
  return JSON.parse(res.body)
 }
 const {rows,epoch}=await api('',{action:'connect'})
 const path='/'+rows[0].id
 const {revision}=await api(path,{action:'open',epoch})
 const {runId}=await api(path,{action:'send',text:'test',revision,epoch})
 const agent=pending.get('deepseek')
 const answer=agent.onRequest('session/request_permission',{sessionId:'same-id',
   options:[{kind:'allow_once',optionId:'allow-build'}],toolCall:{toolCallId:'build'}})
 const {permission}=await api(path)
 await api(path,{action:'permission',allow:true,epoch,runId,requestId:permission.id})
 assert.deepEqual(await answer,{outcome:{outcome:'selected',optionId:'allow-build'}})
 agent.resolve({stopReason:'end_turn'})
})
test('separate tailnet origin, same owner and same-origin writes only',async t=>{
 const {call,events,state}=await setup(t)
 assert.equal((await call('/')).status,200)
 assert.equal((await call('/api/platforms')).status,200)
 assert.equal((await call('/api/owner/status')).status,404)
 assert.equal((await call('/api/threads')).status,404)
 for(const h of [{Host:'test-machine.sample.ts.net:10443'},{'Tailscale-User-Login':'other@example.test'},{'Tailscale-Funnel-Request':'true'},{Origin:'https://elsewhere.invalid'},{'Sec-Fetch-Site':'cross-site'},{'X-Mobile-Request':'0'}])
   assert.equal((await call('/api/platforms/hermes','{"action":"connect"}',h)).status,403)
 assert.equal((await call('/api/platforms/hermes','{"action":"send"}')).status,403)
 assert.equal((await call('/api/platforms/hermes','{"action":"connect"}',{'Content-Type':'text/plain'})).status,403)
 state.Self.Online=false
 assert.equal((await call('/api/platforms/hermes','{"action":"connect"}')).status,403)
 assert.equal(events.length,0)
})
test('mobile platform selector, drafts, pause, resume and Codex link',async t=>{
 const {call,events}=await setup(t)
 await mkdir('.tmp',{recursive:true})
 const browser=await chromium.launch({channel:'msedge',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:390,height:820},isMobile:true,hasTouch:true,locale:'zh-CN'})
 page.setDefaultTimeout(6000)
 await page.route('**/*',async r=>{
  const req=r.request(),url=new URL(req.url())
  if(url.origin==='https://test-machine.sample.ts.net:10443')return r.fulfill({body:'original service'})
  if(url.origin!==origin)return r.abort()
  return r.fulfill(await call(url.pathname,req.postData()))
 })
 const button=name=>page.getByRole('button',{name,exact:true})
 const automatic=['hermes','deepseek'].map(name=>page.waitForResponse(r=>
  r.url()===origin+'/api/platforms/'+name&&r.request().postDataJSON()?.action==='ensure'&&r.ok()))
 await page.goto(origin)
 await page.waitForSelector('button[aria-label="Hermes"]:enabled')
 await Promise.all(automatic)
 assert.deepEqual(events.map(e=>[e.name,e.method]).sort(),[['deepseek','session/list'],['hermes','session/list']])
 await page.screenshot({path:'.tmp/chooser.png'})
 await button('Hermes').click()
 await page.locator('.ext-row').first().click()
 await page.getByText('上一条问题',{exact:true}).waitFor()
 const field=page.getByLabel('平台消息')
 await field.fill('草稿一')
 const quick=button('快速切换会话')
 const sheet=page.getByRole('dialog',{name:'常用会话'})
 await quick.click()
 await sheet.waitFor()
 assert.equal(await sheet.locator('.quick-row').count(),4)
 assert.equal(await sheet.getByText('写作笔记').count(),0)
 await sheet.getByText('工作记录 1',{exact:true}).click()
 await page.locator('.phone-message--user table').waitFor()
 assert.equal(await page.locator('.phone-message table').count(),2)
 assert.equal(await page.locator('.phone-message h2').count(),2)
 assert.equal(await field.inputValue(),'')
 await field.fill('草稿二')
 await quick.click()
 await sheet.locator('.previous').waitFor()
 await page.screenshot({path:'.tmp/quick.png'})
 await sheet.locator('.previous').click()
 await page.getByText('上一条问题',{exact:true}).waitFor()
 assert.equal(await field.inputValue(),'草稿一')
 assert.equal(events.filter(e=>e.method==='session/prompt').length,0)
 await button('会话列表').click()
 await button('切换平台').click()
 await button('DeepSeek Harness').click()
 await page.locator('.ext-row').first().click()
 assert.equal(await field.inputValue(),'')
 await quick.click()
 assert.equal(await sheet.locator('.previous .hermes').count(),1)
 await page.keyboard.press('Escape')
 await field.fill('测试对话')
 await button('发送').click()
 await page.getByText('收到，正在处理。',{exact:true}).waitFor()
 await button('停止当前轮次').click()
 await page.getByText('已停止',{exact:true}).waitFor()
 await button('会话列表').click()
 await button('切换平台').click()
 await button('Hermes').click()
 await field.waitFor()
 assert.equal(await field.inputValue(),'草稿一')
 await page.reload()
 await field.waitFor()
 assert.equal(await field.inputValue(),'草稿一')
 await button('会话列表').click()
 await button('切换平台').click()
 await button('全部平台').click()
 await button('Codex').click()
 await page.waitForURL(url=>url.port==='10443')
 assert.equal(events.filter(e=>e.method==='session/prompt').length,1)
})
