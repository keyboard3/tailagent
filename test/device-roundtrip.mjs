// Two isolated HTTP relays with synthetic Codex hosts, no real Tailscale traffic.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fixture} from './device-fixture.mjs'
import {checkReports} from './hermes-reports.mjs'

const f=await fixture()
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const {win,mac}=f
  await win.take()
  await mac.take()
  const errors=[],live=[]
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
          return r.fulfill({contentType:'text/html',body:local===win?html.replace('<html ','<html data-windows '):html})
        }
        return r.fulfill({path:join('dist',path)}).catch(()=>r.abort())
      }
      if(!path.startsWith('/api/owner/'))return r.fulfill({status:404,json:{}})
      if(path.endsWith('/live')){
        live.push(path)
        return r.fulfill({status:404})
      }
      const answer=await local.call(path.slice('/api/owner'.length),req.postDataJSON(),
        {'X-Owner-Generation':req.headers()['x-owner-generation']||''})
      if(answer.cookie)local.cookie+='; '+answer.cookie.split(';')[0]
      await r.fulfill({json:answer.data,status:answer.code})
    })
    await page.goto(local.origin)
    await page.locator('.phone-thread').first().waitFor()
    return page
  }
  const w=await open(win),m=await open(mac)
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
  await menu(w,'设备管理')
  await w.locator('.device').filter({hasText:'MacBook'}).tap()
  await w.locator('output').filter({hasText:/^\d{8}$/}).waitFor()
  const code=await w.locator('.devices output').innerText()
  await menu(m,'设备管理')
  await m.locator('.device').filter({hasText:'Windows'}).tap()
  await m.getByLabel('主端配对码').fill(code)
  await m.getByLabel('允许控制这台 Mac').check()
  await button(m,'确认控制授权').tap()
  await button(m,'撤销授权').waitFor()
  await button(w,'刷新设备').tap()
  await w.locator('.device').filter({hasText:'允许控制'}).tap()
  await w.locator('.phone-thread').filter({hasText:'MacBook 会话'}).tap()
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'')
  assert.equal(await button(w,'添加附件').count(),0)
  await draft.fill('Mac 草稿')
  await quick('Windows 会话')
  await w.getByText('Windows 正文',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'Windows 草稿')
  await quick('MacBook 会话')
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'Mac 草稿')
  await button(w,'最近会话').tap()
  await menu(w,'Hermes')
  await w.locator('.ext-row').filter({hasText:'MacBook Hermes'}).tap()
  await w.getByText('MacBook Hermes 正文',{exact:true}).waitFor()
  await checkReports(w)
  assert.ok(live.some(path=>path.startsWith('/api/owner/via/'+mac.id+'/threads/')))
  await button(m,'撤销授权').tap()
  await w.reload()
  await button(w,'返回 Windows').tap()
  await w.getByText('Windows 正文',{exact:true}).waitFor()
  // After revocation, pair again with the default read-only permission.
  await button(w,'最近会话').tap()
  await menu(w,'设备管理')
  await w.locator('.device').filter({hasText:'MacBook'}).tap()
  await w.locator('.devices output').filter({hasText:/^\d{8}$/}).waitFor()
  await m.locator('.device').filter({hasText:'Windows'}).tap()
  await m.getByLabel('主端配对码').fill(await w.locator('.devices output').innerText())
  await button(m,'确认只读授权').tap()
  await button(m,'撤销授权').waitFor()
  await button(w,'刷新设备').tap()
  await w.locator('.device').filter({hasText:'只读'}).tap()
  await w.locator('.library .row').first().tap()
  await w.getByText('MacBook 正文',{exact:true}).waitFor()
  assert.equal(await w.locator('textarea').count(),0)
  assert.equal(await button(w,'接管 Mac').count(),0)
  assert.deepEqual(win.actions,[])
  assert.deepEqual(mac.actions,[])
  assert.deepEqual(errors,[])
  console.log('PASS mobile pairing, same thread ID, isolated drafts, quick switch, Mac Hermes, revoke, return and read-only pairing')
}finally{
  await browser.close()
  await f.close()
}
