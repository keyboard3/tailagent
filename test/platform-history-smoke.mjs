// Build both clients first. All requests stay inside an isolated browser fixture.
import assert from 'node:assert/strict'
import {chromium,devices} from 'playwright'
import {fileURLToPath} from 'node:url'
import {createWebAssets} from '../src/web-assets.mjs'

const browser=await chromium.launch({channel:'chrome'})
const origin='https://fixture.invalid'
const scope='s'.repeat(43)
async function scene(companion,mobile){
  const errors=[],calls=[]
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1280,height:850}},serviceWorkers:'block'})
  page.setDefaultTimeout(6500)
  page.on('pageerror',err=>errors.push(err))
  const asset=createWebAssets({dist:(!companion&&process.env.PLATFORM_EXPERIENCE_SMOKE_DIST)||fileURLToPath(new URL(companion?'../platform-companion/dist/':'../dist/',import.meta.url))})
  const rows=Array.from({length:9},(_,i)=>({id:String(i).repeat(43),project:'demo',
    projectKey:(i===8?'BBBBBB':'AAAAAA').repeat(6),title:'原始会话 '+i,updatedAt:1750000010-i,running:false}))
  const api=companion?'/api/platforms':'/api/owner/platforms'
  const body=(role,text)=>({role,text})
  const enter=async name=>page.getByRole('button',{name,exact:true}).click()
  let attempts=0,olderBusy=false,polls=0,removed=false
  await page.addInitScript(scope=>localStorage.setItem('tailagent:active:'+scope,'deepseek'),scope)
  await page.route('**/*',async route=>{
    try{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      assert.equal(url.origin,origin)
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      const reply=(json,status=200)=>route.fulfill({json,status})
      if(path===api)return await reply({scope,installed:['deepseek','hermes']})
      if(!path.startsWith(api+'/')){
        assert.equal(req.method(),'GET')
        if(path.endsWith('/status'))return await reply({mode:'phone',generation:'one',platforms:true,
          paired:true,trusted:true,workspace:true,scope,host:'Mac'})
        return await reply({threads:[],models:[],limits:[]})
      }
      const [name,id]=path.slice(api.length+1).split('/')
      const data=req.postDataJSON()
      if(!data){
        assert.equal(olderBusy,false)
        polls++
        return await reply({unchanged:true})
      }
      calls.push(data.action)
      const isHermes=name==='hermes'
      if(data.action==='connect')return await reply({rows:isHermes?rows.slice(0,2):removed?[]:rows,desktop:isHermes,epoch:name})
      assert.equal(data.epoch,name)
      const row=rows.find(r=>r.id===id)
      assert.ok(row)
      if(data.action==='open')return await reply({...row,running:isHermes,desktop:isHermes,revision:1,partial:false,
        historyCursor:isHermes&&row===rows[0]?'page2':undefined,
        messages:isHermes?[body('answer',row===rows[0]?'当前回复':'另一会话')]:
          [body('answer','较早的消息。'.repeat(3000)),body('user','之前的问题'),body('answer','之前的回答')]})
      assert.equal(data.action,'older')
      assert.equal(id,rows[0].id)
      if(++attempts===1)return await reply({message:'请重试'},503)
      if(attempts===2){
        olderBusy=true
        await new Promise(resolve=>setTimeout(resolve,520))
        olderBusy=false
        assert.equal(data.cursor,'page2')
        return await reply({id,messages:[body('answer','更早的回答'),body('tool','读取文件'),body('tool','执行命令失败')],
          historyCursor:'page3',partial:false})
      }
      assert.equal(data.cursor,'page3')
      return await reply({id,messages:[body('user','最早的问题')],partial:false})
    }catch(e){errors.push(e);await route.abort()}
  })
  try{
    await page.goto(origin)
    const groups=page.locator('.ext-project'),items=page.locator('.ext-row')
    await groups.first().waitFor()
    assert.equal(await groups.count(),2)
    assert.notEqual(await groups.first().innerText(),await groups.last().innerText())
    assert.equal(await items.count(),7)
    const search=page.getByLabel('搜索会话',{exact:true})
    assert.equal(await search.count(),0)
    await enter('搜索会话')
    await search.fill('原始会话 8')
    assert.equal(await items.count(),1)
    await enter('清空搜索')
    await enter('关闭搜索')
    assert.equal(await items.count(),7)
    await page.locator('.ext-more').click()
    assert.equal(await items.count(),9)
    await groups.first().click()
    assert.equal(await items.count(),1)
    await groups.first().click()
    await items.first().click()
    await page.getByText('之前的回答',{exact:true}).waitFor()
    assert.equal(await page.getByText('之前的问题',{exact:true}).count(),1)
    const timeline=page.locator('.ext-timeline'),jump=page.locator('.jump-button')
    await timeline.evaluate(el=>{el.scrollTop=0})
    if(mobile){
      await jump.waitFor({state:'attached'})
      await page.locator('.phone-send').waitFor()
      assert.equal(await jump.isVisible(),false)
      await timeline.dispatchEvent('wheel',{deltaY:-100})
      await jump.waitFor()
      await timeline.dispatchEvent('click')
      assert.equal(await jump.isVisible(),false)
      await timeline.dispatchEvent('wheel',{deltaY:-100})
    }
    await jump.waitFor()
    const bounds=await timeline.boundingBox(),arrow=await jump.boundingBox()
    assert.equal(arrow.width,40)
    assert.ok(arrow.x>bounds.x+bounds.width-90 && arrow.y>bounds.y+bounds.height-90)
    await timeline.evaluate(el=>{el.scrollTop=100})
    await page.locator('.jump-button.bright').waitFor()
    await page.locator('.jump-button:not(.bright)').waitFor()
    await jump.click()
    await page.waitForFunction(()=>{
      const el=document.querySelector('.ext-timeline')
      return el.scrollHeight-el.clientHeight-el.scrollTop<3
    })
    await jump.waitFor({state:'hidden'})
    if(mobile){
      await timeline.dispatchEvent('click')
      await enter('会话列表')
    }
    removed=true
    await enter('刷新会话')
    await page.getByText('请选择或新建会话。').waitFor({state:'attached'})
    assert.equal(await items.count(),0)
    await enter('切换平台')
    await enter('Hermes')
    await items.first().click()
    await page.getByText('当前回复',{exact:true}).waitFor()
    const field=page.getByLabel('平台消息')
    await field.fill('保留草稿')
    const older=page.locator('.ext-older')
    await older.click()
    await page.locator('.ext-history [role=alert]').waitFor()
    await older.click()
    const tools=page.locator('.ext-tools')
    const toggle=tools.getByRole('button')
    await toggle.waitFor()
    assert.equal(await tools.count(),1)
    assert.equal(await tools.getByText('读取文件').isVisible(),false)
    await toggle.click()
    await tools.getByText('执行命令失败').waitFor()
    await older.click()
    await page.getByText('最早的问题',{exact:true}).waitFor()
    assert.equal(await older.count(),0)
    const before=polls
    await page.waitForTimeout(650)
    assert.ok(polls>before)
    const text=await page.locator('.ext-transcript').innerText()
    assert.ok(text.indexOf('最早的问题')<text.indexOf('更早的回答')&&text.indexOf('更早的回答')<text.indexOf('当前回复'))
    assert.equal(await field.inputValue(),'保留草稿')
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(mobile)await enter('会话列表')
    await items.nth(1).click()
    await page.getByText('另一会话',{exact:true}).waitFor()
    assert.equal(await page.getByText('更早的回答').count(),0)
    assert.deepEqual(errors,[])
    assert.ok(calls.every(action=>['connect','open','older'].includes(action)))
    console.log('PASS',companion?'companion':'main',mobile?'mobile':'PC','groups, history, retry, tool summary, draft, isolation')
  }finally{
    if(errors.length)console.error(errors)
    await page.close()
  }
}
try{
  for(const companion of [false,true])for(const mobile of [false,true])await scene(companion,mobile)
}finally{await browser.close()}
