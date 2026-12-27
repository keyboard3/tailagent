// Two isolated HTTP relays with synthetic Codex hosts, no real Tailscale traffic.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fixture,thread} from './device-fixture.mjs'
import {checkReports} from './hermes-reports.mjs'

const f=await fixture()
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const {win,mac}=f
  await win.take()
  const desktop=process.argv.includes('--desktop')
  if(!desktop)await mac.take()
  // The phone enters the same-account workspace without the browser that took control.
  win.cookie=''
  mac.cookie=''
  const errors=[],live=[],deviceCalls=[]
  async function open(local){
    const page=await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true})
    page.setDefaultTimeout(6000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url()),path=url.pathname
      if(url.origin!==local.origin)return r.abort()
      if(!path.startsWith('/api/')){
        if(path==='/'){
          const html=await readFile('dist/index.html','utf8')
          return r.fulfill({contentType:'text/html',body:local===win?html.replace('<html ','<html data-windows data-companion '):html})
        }
        return r.fulfill({path:join('dist',path)}).catch(()=>r.abort())
      }
      if(!path.startsWith('/api/owner/'))return r.fulfill({status:404,json:{}})
      if(path.endsWith('/browser-tools'))return r.fulfill({json:{state:'available',count:3}})
      if(path.endsWith('/live')){
        live.push(path)
        return r.fulfill({status:404})
      }
      const body=req.postDataJSON()
      if(path==='/api/owner/devices/connect'||path==='/api/owner/devices/forget'){
        deviceCalls.push({local:local.name,path,body})
      }
      const answer=await local.call(path.slice('/api/owner'.length),body,
        {'X-Owner-Generation':req.headers()['x-owner-generation']||''})
      if(local===win&&path.includes('/via/')&&answer.code===200&&!body){
        if(path.endsWith('/threads'))Object.assign(answer.data.threads[0],{pinned:true,running:true})
        if(path.endsWith('/platforms/hermes'))answer.data={connected:true,scope:'a'.repeat(43),
          rows:[{id:'a'.repeat(43),title:'MacBook Hermes',project:'demo',running:true,phase:'正在使用工具',tools:2}]}
      }
      if(answer.cookie)local.cookie+='; '+answer.cookie.split(';')[0]
      await r.fulfill({json:answer.data,status:answer.code})
    })
    await page.goto(local.origin)
    if(local!==mac||!desktop)await page.locator('.phone-thread').first().waitFor()
    return page
  }
  const w=await open(win)
  const button=(p,name)=>p.getByRole('button',{name,exact:true})
  const menu=async(p,name)=>{await button(p,'切换平台').tap();await button(p,name).tap()}
  const draft=w.getByLabel('会话草稿')
  const quick=async title=>{
    await button(w,'快速切换会话').tap()
    await w.locator('.quick-row').filter({hasText:title}).tap()
  }
  await w.locator('.phone-thread').first().tap()
  await button(w,'添加附件').waitFor()
  await draft.fill('Windows 草稿')
  await button(w,'最近会话').tap()
  await w.locator('.account-trigger').tap()
  await button(w,'检查当前会话').tap()
  await w.getByText(/发现 3 个浏览器工具/).waitFor()
  const panel=w.locator('.account-panel[open]')
  assert.ok(await panel.evaluate(el=>Math.abs(el.getBoundingClientRect().bottom-innerHeight)<1))
  for(const [width,height] of [[1440,900],[2067,475]]){
    await w.setViewportSize({width,height})
    const box=await panel.boundingBox()
    assert.ok(Math.abs(box.x+box.width/2-width/2)<1)
    assert.ok(Math.abs(box.y+box.height/2-height/2)<1)
    assert.ok(box.y>0&&box.y+box.height<height)
  }
  await w.setViewportSize({width:360,height:780})
  await button(w,'关闭账号与用量').tap()
  await menu(w,'设备管理')
  await w.locator('.device').filter({hasText:'MacBook'}).tap()
  await w.getByRole('heading',{name:'已置顶'}).waitFor()
  await w.locator('.project-toggle').filter({hasText:'demo'}).waitFor()
  await w.locator('.library .row').first().tap()
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  assert.equal(await w.locator('textarea').count(),0)
  assert.equal(await button(w,'接管 Mac').count(),0)

  await w.locator('.remote .info button').tap()
  await w.getByText('查看会话、发送消息、更改模型、处理审批和管理项目',{exact:true}).waitFor()
  assert.deepEqual(deviceCalls,[{local:'Windows',path:'/api/owner/devices/connect',body:{id:mac.id,role:'read'}}])
  await button(w,'确认控制授权').tap()
  if(desktop){
    await w.locator('.library').getByText('MacBook 正文',{exact:true}).waitFor()
    await button(w,'接管 Mac').tap()
    await button(w,'接管电脑').tap()
  }
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  await draft.waitFor()
  const m=await open(mac)
  assert.equal(await draft.inputValue(),'')
  assert.equal(await button(w,'添加附件').count(),0)
  mac.echo=true
  await draft.fill('跨设备发送测试')
  await button(w,'发送消息').tap()
  await w.locator('.phone-message--user:not(.phone-local)').getByText('跨设备发送测试',{exact:true}).waitFor()
  assert.equal(mac.actions.length,1)
  assert.equal(mac.actions[0].id,thread)
  assert.equal(mac.actions[0].action,'send')
  assert.equal(mac.actions[0].text,'跨设备发送测试')
  assert.equal(await draft.inputValue(),'')
  await draft.fill('Mac 草稿')
  await quick('Windows 会话')
  await w.getByText('Windows 正文',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'Windows 草稿')
  await button(w,'快速切换会话').tap()
  await w.locator('.quick-row').filter({hasText:'MacBook 会话'}).getByText('运行中',{exact:true}).waitFor()
  await button(w,'全部会话').tap()
  await w.getByLabel('搜索全部会话').fill('MacBook Hermes')
  await w.locator('.quick-row').filter({hasText:'正在使用工具 · 2 个工具'}).tap()
  await w.getByText('MacBook Hermes 正文',{exact:true}).waitFor()
  await quick('MacBook 会话')
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'Mac 草稿')
  await button(w,'最近会话').tap()
  await menu(w,'Hermes')
  // The direct jump above already established this platform's last selection.
  await w.getByText('MacBook Hermes 正文',{exact:true}).waitFor()
  await checkReports(w)
  assert.ok(live.some(path=>path.startsWith('/api/owner/via/'+mac.id+'/threads/')))
  await menu(m,'设备管理')
  await button(m,'撤销授权').tap()
  await m.getByText('在线 · 未连接',{exact:true}).waitFor()
  await w.reload()
  await button(w,'返回 Windows').tap()
  await w.getByText('Windows 正文',{exact:true}).waitFor()
  // A new click after revocation only enables read access.
  await button(w,'最近会话').tap()
  await menu(w,'设备管理')
  await w.locator('.device').filter({hasText:'MacBook'}).tap()
  await w.locator('.library .row').first().tap()
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  assert.equal(await w.locator('textarea').count(),0)
  assert.equal(await button(w,'接管 Mac').count(),0)
  assert.deepEqual(deviceCalls,[
    {local:'Windows',path:'/api/owner/devices/connect',body:{id:mac.id,role:'read'}},
    {local:'Windows',path:'/api/owner/devices/connect',body:{id:mac.id,role:'control'}},
    {local:'MacBook',path:'/api/owner/devices/forget',body:{id:win.id}},
    {local:'Windows',path:'/api/owner/devices/connect',body:{id:mac.id,role:'read'}}
  ])
  assert.deepEqual(win.actions,[])
  assert.equal(mac.actions.length,1)
  assert.deepEqual(errors,[])
  console.log('PASS mobile direct read access, explicit control, isolated drafts, quick switch, Mac Hermes, revoke and return')
}finally{
  await browser.close()
  await f.close()
}
