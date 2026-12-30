// Real browser reloads with synthetic Relay responses. No remote hosts or real sessions.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'

const origin='https://updates.sample.ts.net:10443'
const id='00000000-0000-4000-8000-000000000001'
const other='00000000-0000-4000-8000-000000000002'
const shell=(await readFile('dist/index.html','utf8')).replace('<html ','<html data-windows ')
const css=shell.match(/\/assets\/index-[\w-]+\.css/)[0]
const script=shell.match(/\/assets\/index-[\w-]+\.js/)[0]
const items=Array.from({length:65},(_,i)=>({id:'item-'+i,kind:'answer',text:'第 '+i+' 条消息，用于验证更新后的阅读位置。'}))
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const page=await browser.newPage({viewport:{width:380,height:780},isMobile:true,hasTouch:true,serviceWorkers:'block'})
  page.setDefaultTimeout(14000)
  const errors=[],writes=[]
  let scope='a'.repeat(43),version=0,loads=0,probes=0,offline=false,mode='phone',generation='one'
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url()),path=url.pathname
    if(url.origin!==origin)return r.abort()
    if(path==='/'){
      if(req.isNavigationRequest()){
        loads++
        if(version===4)scope='b'.repeat(43)
      }
      else {probes++;if(offline)return r.fulfill({status:503,body:'starting'})}
      let html=shell
      if(version)html=html.replace(css,'/assets/index-newstyle'+version+'.css')
      if(version>1)html=html.replace(script,'/assets/index-newscript'+version+'.js')
      return r.fulfill({contentType:'text/html',body:html})
    }
    if(!path.startsWith('/api/')){
      const file=path.includes('newstyle')?css:path.includes('newscript')?script:path
      return r.fulfill({path:join('dist',file)}).catch(()=>r.abort())
    }
    if(req.method()!=='GET')writes.push(path)
    const reply=json=>r.fulfill({json})
    if(path==='/api/owner/status')return reply({mode,generation,scope:mode==='phone'?scope:undefined,
      paired:mode==='phone',trusted:true,workspace:mode==='phone',host:'Windows',platforms:true})
    if(path==='/api/owner/platforms')return reply({scope,installed:[]})
    if(path==='/api/owner/devices')return reply({devices:[],directConnect:true})
    if(path==='/api/owner/models')return reply({models:[]})
    if(path==='/api/owner/projects')return reply({projects:[{key:'p'.repeat(22),name:'demo',source:id,parent:'local'}]})
    if(path==='/api/owner/threads')return reply({threads:[id,other].map((value,i)=>({
      id:value,title:'会话 '+i,project:'demo',updatedAt:1}))})
    if(path.endsWith('/live'))return r.fulfill({status:404})
    if(path.endsWith(id)||path.endsWith(other))return reply({turns:[{id:'turn',status:'completed',items}],requests:[],settings:{}})
    if(path==='/api/scope')return r.fulfill({status:409,json:{message:'桌面未启动'}})
    return reply({})
  })
  const wake=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')))
  const draft=page.getByLabel('会话草稿')
  const position=()=>page.locator('[data-message="item-18"]').evaluate(el=>el.getBoundingClientRect().top)
  const go=async v=>{
    const next=page.waitForEvent('domcontentloaded')
    version=v
    await wake()
    await next
  }
  await page.goto(origin)
  await page.locator('.phone-thread').first().tap()
  await draft.fill('更新时保留的未发送草稿')
  version=1
  await wake()
  await page.waitForTimeout(3300)
  assert.ok(probes>0)
  assert.equal(loads,1,'do not refresh during input')
  await draft.blur()
  await page.locator('.phone-timeline').evaluate(el=>{
    el.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}))
    el.scrollTop=785
  })
  await page.waitForTimeout(300)
  const top=await position()
  await page.locator('.phone-reading').waitFor()
  // A reveal/focus during the slide must not pan the header and composer together.
  assert.equal(await page.locator('.phone-mobile-thread').evaluate(el=>{
    el.scrollTop=100
    return el.scrollTop
  }),0)
  await go(1)
  await page.getByText('已自动更新网页',{exact:true}).waitFor()
  await draft.waitFor()
  assert.equal(await draft.inputValue(),'更新时保留的未发送草稿')
  await page.waitForTimeout(500)
  await page.locator('.phone-reading').waitFor()
  const restored=await position()
  assert.ok(Math.abs(restored-top)<6,'preserve reading anchor '+top+' vs '+restored)
  await page.locator('.phone-timeline').tap()
  await page.waitForFunction(()=>{
    const header=document.querySelector('.phone-top').getBoundingClientRect()
    const footer=document.querySelector('.phone-composer-region').getBoundingClientRect()
    return Math.abs(header.top)<1 && Math.abs(footer.bottom-innerHeight)<1
  })
  assert.equal(loads,2)
  await page.getByLabel('附件文件').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('test')})
  await page.getByRole('button',{name:'移除 draft.txt'}).waitFor()
  await page.getByRole('button',{name:'最近会话',exact:true}).tap()
  await page.locator('.phone-thread').filter({hasText:'会话 1'}).first().tap()
  version=2
  await wake()
  await page.getByText(/发送或移除附件后自动更新/).waitFor()
  assert.equal(loads,2,'an attachment in another thread must block reload')
  await page.getByRole('button',{name:'最近会话',exact:true}).tap()
  await page.locator('.phone-thread').filter({hasText:'会话 0'}).first().tap()
  await page.getByRole('button',{name:'移除 draft.txt'}).tap()
  offline=true
  await wake()
  await page.waitForTimeout(2300)
  assert.equal(loads,2)
  offline=false
  await go(2)
  await draft.waitFor()
  assert.equal(await draft.inputValue(),'更新时保留的未发送草稿')
  assert.equal(loads,3)
  generation='two'
  mode='desktop'
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const rejoin=page.getByRole('button',{name:'重新接管',exact:true})
  await rejoin.waitFor()
  await go(3)
  await rejoin.waitFor()
  assert.equal(loads,4,'the new worker can be in desktop mode without a running desktop app')
  mode='phone'
  generation='three'
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await draft.waitFor()
  assert.equal(await draft.inputValue(),'更新时保留的未发送草稿')
  await go(4)
  await page.locator('.phone-thread').first().waitFor()
  assert.equal(await draft.count(),0,'an account change must not reopen the previous thread')
  await page.locator('.phone-thread').first().tap()
  assert.equal(await draft.inputValue(),'')
  await page.getByRole('button',{name:'最近会话',exact:true}).tap()
  await page.getByRole('button',{name:'新建会话',exact:true}).tap()
  const fresh=page.getByLabel('新会话草稿')
  await fresh.fill('新项目的第一条消息')
  await fresh.blur()
  await go(5)
  await fresh.waitFor()
  assert.equal(await fresh.inputValue(),'新项目的第一条消息')
  assert.equal(loads,6)
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log('PASS automatic web update, draft, reading anchor, files, restart and account isolation without writes')
}finally{await browser.close()}
