// Browser-only fixture. Window actions never reach the computer.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const origin = 'https://mac.example.ts.net:10443'
const assets = createWebAssets({dist:resolve(process.env.WORKSPACE_TEST_DIST || 'dist'),windows:false})
const browser = await chromium.launch({channel:'chrome'})
const id = randomUUID()
const thread = {id,title:'阅读中的会话',updatedAt:100}
const items=Array.from({length:65},(_,i)=>({id:'item-'+i,kind:'answer',text:'第 '+i+' 条消息，用于验证阅读位置。'}))
const grant = {id:randomUUID(),label:'手机'}
const url = 'https://mac.example.ts.net:7443/display/virtual'
const mainUrl = 'https://mac.example.ts.net:7443/display/main'
const wideUrl = mainUrl+'?orientation=landscape'
const windowsFitUrl = wideUrl+'&fit=temporary'
const adaptiveUrl = url+'?orientation=landscape'
let desktop
let disabled = false
let display
let installed = true
let takeover
let request
const actions = []
async function connect(local,colorScheme=local?'light':'dark',windows=false) {
  const page = await browser.newPage({
    viewport: local ? {width:1280,height:820} : {width:375,height:810},
    colorScheme,hasTouch:!local,isMobile:!local,serviceWorkers:'block'
  })
  page.setDefaultTimeout(6500)
  await page.route('**/*',async route=>{
    const req = route.request()
    const {origin:host,pathname} = new URL(req.url())
    if([url,mainUrl,wideUrl,adaptiveUrl,windowsFitUrl].includes(req.url()))return route.fulfill({contentType:'text/html',body:'TailRemote fixture'})
    if(host!==origin)return route.abort()
    if(!pathname.startsWith('/api/'))return route.fulfill(await assets(pathname))
    const send = json=>route.fulfill({json})
    if(pathname==='/api/remote-workspace'){
      if(windows)return send({platform:'windows',local,installed:true,running:true,match:true,url:mainUrl,device:grant})
      const body=req.postDataJSON()
      if(body)actions.push(body.action)
      if(body?.action==='revoke' && local)disabled=true
      if(body?.action==='enable' && local)disabled=false
      if(!local && disabled)return route.fulfill({status:403,json:{message:'设备已停用'}})
      if(body?.action==='prepare')display={width:body.width,height:body.height}
      if(body?.action==='authorizeTakeover')takeover={available:true,active:false,canStop:false}
      if(body?.action==='takeover' || body?.action==='landscape'){
        request=body
        takeover={available:false,active:true,canStop:true}
      }
      if(body?.action==='release')takeover={available:true,active:false,canStop:false}
      if(body?.action==='windows')return send({windows:[{app:'chrome',title:'页面',id:'5',onDisplay:false}]})
      const fixed=body?.action==='landscape' && !desktop?.adaptive
      return send({local,installed,takeover,running:true,display,desktop,url:fixed?mainUrl:url,device:local?undefined:grant,devices:local?[{...grant,disabled}]:[]})
    }
    if(pathname==='/api/owner/status')return send({sharedWorkspace:true,remoteWorkspace:true,local,
      trusted:!local,host:'Mac',mode:'desktop',generation:'g'.repeat(43)})
    if(pathname==='/api/owner/devices')return send({autoShared:true,devices:[]})
    if(pathname.endsWith('/status'))return send({host:'Mac',available:true,scope:'x'.repeat(43),generation:'a'.repeat(43)})
    if(pathname.endsWith('/threads'))return send({threads:[thread]})
    if(pathname.endsWith('/'+id))return send({turns:[{id:'turn',status:'completed',items}],requests:[],settings:{},activeId:null,blocked:''})
    return send({models:[],projects:[],limits:[]})
  })
  await page.goto(origin)
  await page.locator('[data-thread-id="'+id+'"] .phone-thread').first().click()
  const click=async name=>{
    if(name==='远程工作区'&&await page.locator('.phone-top[inert]').count())await page.locator('.phone-timeline').tap()
    await page.getByRole('button',{name,exact:true}).click()
  }
  await click('远程工作区')
  const panel=page.getByRole('dialog',{name:'远程工作区'})
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
  return {page,panel,click}
}
try {
  for(const theme of ['light','dark']){
    const win=await connect(false,theme,true)
    await win.panel.getByText('Windows 桌面',{exact:true}).waitFor()
    assert.equal(await win.panel.getByText(/Mac|准备竖屏|接管电脑/).count(),0)
    await win.click(theme==='light'?'自适应横屏':'横屏打开桌面')
    await win.page.waitForURL(theme==='light'?windowsFitUrl:wideUrl)
    await win.page.close()
  }
  const phone=await connect(false)
  await phone.panel.getByText('当前设备 · 手机').waitFor()
  const timeline=phone.page.locator('.phone-timeline')
  await phone.page.locator('[data-message="item-10"]').waitFor({state:'attached'})
  assert.equal(await phone.panel.getByText(/强制横屏体验|体验强制横屏|模拟桌面/).count(),0)
  assert.deepEqual(actions,[])
  const mac=await connect(true)
  await phone.click('准备竖屏')
  await phone.panel.getByText('375 × 810').waitFor()
  await phone.click('Chrome')
  await phone.click('查看可移动窗口')
  await phone.click('移到竖屏')
  assert.equal(await phone.panel.getByRole('link').getAttribute('href'),url)
  await mac.click('停用')
  await phone.click('刷新工作区')
  await phone.panel.getByRole('alert').waitFor()
  await mac.click('重新启用')
  await phone.click('刷新工作区')
  await phone.panel.getByRole('link').waitFor()
  assert.deepEqual(actions,['prepare','open','windows','move','revoke','enable'])
  const button=(client,name)=>client.panel.getByRole('button',{name,exact:true})
  installed=false
  takeover={available:false,active:false,canStop:false}
  await phone.click('刷新工作区')
  await phone.panel.getByText(/安装 TailRemote/).waitFor()
  assert.ok(await button(phone,'接管电脑').isDisabled())
  installed=true
  takeover.needsPermission=true
  await phone.click('刷新工作区')
  await phone.panel.getByText(/完成授权/).waitFor()
  assert.ok(await button(phone,'接管电脑').isDisabled())
  assert.equal(await button(phone,'在本机授权').count(),0)
  await mac.click('刷新工作区')
  await mac.click('在本机授权')
  await mac.panel.getByText(/请从手机或其他设备/).waitFor()
  assert.equal(await button(mac,'接管电脑').count(),0)
  await phone.click('刷新工作区')
  await phone.click('接管电脑')
  await phone.page.waitForURL(url)
  assert.deepEqual(request,{action:'takeover',width:375,height:810})
  takeover.canStop=false
  await mac.click('刷新工作区')
  await button(mac,'恢复桌面').waitFor()
  assert.ok(await button(mac,'恢复桌面').isDisabled())
  takeover.canStop=true
  await phone.page.goBack()
  await button(phone,'恢复桌面').waitFor()
  assert.equal(await button(phone,'接管电脑').count(),0)
  assert.ok(await phone.panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await phone.click('恢复桌面')
  await phone.panel.getByRole('link').waitFor()
  assert.deepEqual(actions.slice(6),['authorizeTakeover','takeover','release'])
  desktop={url:mainUrl,width:2560,height:1440,landscape:{width:1280,height:800}}
  takeover.needsPermission=true
  await phone.click('刷新工作区')
  const landscape=button(phone,'横屏接管电脑')
  await landscape.waitFor()
  assert.equal(await phone.panel.locator('section h3').first().innerText(),'横屏使用电脑')
  assert.equal(await phone.panel.locator('section button').first().innerText().then(text=>text.trim()),'横屏接管电脑')
  assert.equal(await phone.panel.getByText(/强制横屏体验|体验强制横屏|模拟桌面/).count(),0)
  await phone.panel.getByText(/1280 × 800/).waitFor()
  assert.equal(await button(phone,'接管电脑').count(),0)
  const summary=phone.panel.getByText('竖屏选项')
  await summary.click()
  assert.ok(await button(phone,'接管电脑').isDisabled())
  await summary.click()
  const original='原始桌面 · 2560 × 1440'
  const before=actions.length
  await phone.click("关闭工作区")
  await timeline.evaluate(el=>{
    el.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}))
    el.scrollTop=735
  })
  await phone.page.waitForTimeout(450)
  await phone.click('远程工作区')
  await landscape.waitFor()
  await phone.page.waitForTimeout(400)
  const anchor=()=>phone.page.locator('[data-message="item-10"]').evaluate(el=>el.getBoundingClientRect().top)
  const prevAnchor=await anchor()
  await phone.click(original)
  await phone.page.waitForURL(mainUrl)
  assert.equal(actions.length,before)
  await phone.page.goBack()
  await landscape.waitFor()
  await phone.page.waitForTimeout(600)
  const newAnchor=await anchor()
  assert.ok(Math.abs(prevAnchor-newAnchor)<8,'reading anchor on return from another origin '+prevAnchor+' -> '+newAnchor)
  await phone.page.setViewportSize({width:810,height:375})
  const light=await connect(false,'light')
  const background=client=>button(client,'横屏接管电脑').evaluate(el=>getComputedStyle(el).backgroundColor)
  assert.notEqual(await background(light),await background(phone))
  assert.ok(await phone.panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await light.page.close()
  await landscape.click()
  await phone.page.waitForURL(wideUrl)
  assert.deepEqual(request,{action:'landscape'})
  await phone.page.goBack()
  await button(phone,'恢复桌面').waitFor()
  assert.equal(await summary.count(),0)
  assert.equal(await button(phone,original).count(),0)
  desktop.landscape=undefined
  desktop.reason='没有合适的横屏分辨率。'
  await phone.click('恢复桌面')
  await phone.panel.getByText(desktop.reason).waitFor()
  assert.equal(await landscape.count(),0)
  assert.ok(await button(phone,original).isEnabled())
  assert.deepEqual(actions.slice(before),['landscape','release'])
  desktop={url:mainUrl,width:2560,height:1440,adaptive:true}
  await phone.click('刷新工作区')
  for(const viewport of [{width:393,height:799},{width:844,height:390}]){
    await phone.panel.getByText(/横屏比例镜像 Mac 桌面/).waitFor()
    await phone.page.setViewportSize(viewport)
    assert.equal(await phone.panel.getByText(/1280 × 800|模拟桌面|强制横屏体验/).count(),0)
    assert.ok(await button(phone,original).isEnabled())
    assert.ok(await summary.isVisible())
    assert.ok(await phone.panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
    const start=actions.length
    await landscape.click()
    await phone.page.waitForURL(adaptiveUrl)
    assert.deepEqual(request,{action:'landscape',width:Math.max(viewport.width,viewport.height),height:Math.min(viewport.width,viewport.height)})
    assert.deepEqual(actions.slice(start),['landscape'])
    await phone.page.goBack()
    await button(phone,'恢复桌面').waitFor()
    desktop.landscape={width:1280,height:800}
    await phone.click('恢复桌面')
    await landscape.waitFor()
    assert.deepEqual(actions.slice(start),['landscape','release'])
  }
  console.log('Remote workspace automatic access, actions, revocation, portrait, original, fixed and adaptive landscape passed')
} finally {await browser.close()}
