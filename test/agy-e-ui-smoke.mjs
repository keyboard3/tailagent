// Mock every HTTP request. Advance the desktop snapshot only after each UI check.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const dist=process.env.PLATFORM_EXPERIENCE_SMOKE_DIST||fileURLToPath(new URL('../dist/',import.meta.url))
const asset=createWebAssets({dist})
const scope='s'.repeat(43),epoch='desktop',id='d'.repeat(43)
const api='/api/owner/platforms',origin='https://relay.example.ts.net:10443'
const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({...devices['Pixel 7'],serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const errors=[],sends=[]
  const row={id,title:'桌面会话',running:false}
  const view={...row,desktop:true,live:true,revision:1,messages:[],tools:0,phase:'',info:{modelPending:true}}
  const catalog={epoch,desktop:true,rows:[row],capabilities:{transport:'gateway',create:false,send:true,models:true}}
  const modelId='gemini-4-hydrogen-low'
  const delays=[]
  await page.addInitScript(scope=>{
    localStorage.setItem('tailagent:active:'+scope,'antigravitydesktop')
    const schedule=window.setTimeout
    window.delays=[]
    window.setTimeout=(callback,ms,...args)=>{
      if(ms===16||ms===240||ms===2700)window.delays.push(ms)
      return schedule(callback,ms,...args)
    }
  },scope)
  page.on('pageerror',error=>errors.push(error))
  await page.route('**/*',async route=>{
    try{
      const req=route.request(),url=new URL(req.url())
      assert.equal(url.origin,origin)
      const path=url.pathname
      const reply=json=>route.fulfill({json})
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      if(path===api)return await reply({scope,installed:['antigravitydesktop']})
      if(!path.startsWith(api+'/'))return await reply(path.endsWith('/status')?
        {mode:'phone',trusted:true,paired:true,platforms:true,platformOverview:true,antigravityDesktop:true,workspace:true,generation:'a',scope,host:'Mac'}:
        {threads:[],models:[],limits:[]})
      const [platform,target,version]=path.slice(api.length+1).split('/')
      if(platform!=='antigravitydesktop')return await reply({scope,connected:false,rows:[]})
      if(req.method()==='GET'){
        if(!target)return await reply({scope,connected:true,rows:[row]})
        if(target==='activity')return await reply(catalog)
        assert.equal(target,id)
        return await reply(Number(version)===view.revision?{unchanged:true}:view)
      }
      const data=req.postDataJSON()
      if(data.action==='connect')return await reply(catalog)
      if(data.action==='open')return await reply(view)
      if(data.action==='models')return await reply({models:[{value:modelId,label:'Gemini Hydrogen (Low)'}]})
      sends.push(data)
      assert.deepEqual(data,{epoch,action:'send',revision:2,text:'继续',modelId})
      row.running=true
      Object.assign(view,{running:true,revision:3,phase:'正在使用工具',tools:1,info:{contextUsed:1,contextSize:4},
        activity:[{name:'读取文件',state:'running'}],messages:[{role:'user',text:data.text}]})
      return await reply(view)
    }catch(error){errors.push(error);await route.abort()}
  })
  await page.goto(origin)
  await page.getByText('桌面会话',{exact:true}).click()
  await page.locator('.breadcrumb').getByText('Antigravity 桌面 · 实时').waitFor()
  await page.getByLabel('平台消息').fill('继续')
  const send=page.getByRole('button',{name:'发送',exact:true})
  await page.getByRole('button',{name:'模型，等待实际模型',exact:true}).waitFor()
  assert(await send.isDisabled())
  Object.assign(view,{revision:2,info:{model:'Gemini Hydrogen (Low)',modelId}})
  await page.getByRole('button',{name:'思考强度，低思考',exact:true}).waitFor()
  await send.click()
  await page.getByRole('button',{name:/读取文件.*运行中/}).waitFor()
  await page.getByRole('button',{name:/上下文已用 25%/}).waitFor()
  assert.equal(await send.count(),0)
  view.messages.push({role:'answer',text:'回复中'})
  view.revision++
  view.phase='正在回答'
  view.info.model='Gemini Hydrogen (Low)'
  view.info.modelId=modelId
  view.activity[0].state='done'
  await page.getByText('回复中',{exact:true}).waitFor()
  await page.getByRole('button',{name:'思考强度，低思考',exact:true}).waitFor()
  assert.equal(await page.locator('footer').getByText(/实际生成模型/).count(),0)
  await page.getByRole('button',{name:/读取文件.*已完成/}).waitFor()
  delays.push(await page.evaluate(()=>window.delays.at(-1)))
  view.revision++
  view.live=false
  view.notice='已降级至桌面索引'
  await page.getByText(view.notice).waitFor()
  await page.locator('.breadcrumb').getByText('Antigravity 桌面 · 索引').waitFor()
  delays.push(await page.evaluate(()=>window.delays.at(-1)))
  row.running=false
  Object.assign(view,{revision:6,running:false,live:true,notice:'',info:{contextUsed:2,contextSize:4}})
  view.messages.at(-1).text='完整回复'
  await page.getByText('完整回复',{exact:true}).waitFor()
  await page.getByRole('button',{name:/上下文已用 50%/}).waitFor()
  await page.getByRole('group',{name:'本次发送模型'}).getByText('桌面默认').waitFor()
  await send.waitFor()
  delays.push(await page.evaluate(()=>window.delays.at(-1)))
  assert.deepEqual(delays,[16,240,2700])
  Object.assign(view,{revision:7,live:false,notice:'已降级至桌面索引'})
  await page.getByText(view.notice).waitFor()
  const input=page.getByLabel('平台消息')
  await input.fill('待核对')
  assert(await send.isDisabled())
  Object.assign(view,{revision:8,live:true,notice:''})
  await page.locator('.breadcrumb').getByText('Antigravity 桌面 · 实时').waitFor()
  assert.equal(await input.inputValue(),'待核对')
  assert(await send.isEnabled())
  assert.equal(await page.locator('.phone-message--answer').count(),1)
  assert.equal(await page.locator('.phone-message--user').count(),1)
  assert.equal(sends.length,1)
  assert.deepEqual(errors,[])
  console.log('Desktop live reply, context, tools and index fallback passed')
}finally{await browser.close()}
