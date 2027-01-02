// Build both web clients first. Every request is fulfilled locally.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const browser=await chromium.launch({channel:'chrome'})
const scope='s'.repeat(43),epoch='fixture',id='d'.repeat(43),otherId='e'.repeat(43)
const models=[{value:'helium-high',label:'Gemini Helium (High)'},{value:'other',label:'Other'}]
const desktopModels=[...models,
  {value:'gemini-4-hydrogen-high',label:'Gemini Hydrogen (High)'},
  {value:'gemini-4-hydrogen-low',label:'Gemini Hydrogen (Low)'},
  {value:'gemini-4-hydrogen-tiered-high',label:'Gemini Hydrogen (High)'},
  {value:'future-model',label:'Future Model (Auto)'}]
async function scene(mobile,desktop,companion=false,retry=false){
  const dist=companion?process.env.AGY_COMPANION_DIST||fileURLToPath(new URL('../platform-companion/dist/',import.meta.url)):
    process.env.PLATFORM_EXPERIENCE_SMOKE_DIST||fileURLToPath(new URL('../dist/',import.meta.url))
  const asset=createWebAssets({dist})
  const origin=companion?'https://fixture.invalid':'https://relay.example.ts.net:10443'
  const api=companion?'/api/platforms':'/api/owner/platforms'
  const name=desktop?'antigravitydesktop':'antigravity'
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1260,height:850}},serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const errors=[],sends=[]
  const row={id,title:'历史会话',running:false}
  const otherRow={id:otherId,title:'另一会话',running:false}
  const view={...row,desktop,revision:1,messages:[{role:'answer',text:'原会话历史'}],
    info:{...desktop?{model:'Gemini Hydrogen (High)',modelId:'gemini-4-hydrogen-tiered-high'}:{model:'Reported'},
      contextUsed:100,contextSize:400},
    ...desktop?{}:{modelOptions:models,modelValue:'other',effortOptions:[{value:'xhigh',label:'Extra'}],effortValue:'xhigh'}}
  const otherView={...otherRow,desktop,revision:1,messages:[{role:'answer',text:'另一会话历史'}],
    info:{model:'Gemini Hydrogen (High)',modelId:'unknown-hydrogen-high'}}
  const catalog={epoch,desktop,rows:desktop?[row,otherRow]:[row],capabilities:{transport:desktop?'gateway':'acp',send:true,models:desktop,quota:true}}
  let releaseModels
  const modelGate=new Promise(resolve=>{releaseModels=resolve})
  let queries=0,loads=0
  const button=name=>page.getByRole('button',{name,exact:true})
  page.on('pageerror',error=>errors.push(error))
  await page.addInitScript(({scope,name})=>localStorage.setItem('tailagent:active:'+scope,name),{scope,name})
  await page.route('**/*',async route=>{
    try{
      const req=route.request(),url=new URL(req.url())
      assert.equal(url.origin,origin)
      const path=url.pathname
      const reply=json=>route.fulfill({json})
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      if(path===api)return await reply({scope,installed:[name]})
      if(!path.startsWith(api+'/'))return await reply(path.endsWith('/status')?
        {mode:'phone',trusted:true,paired:true,platforms:true,platformOverview:true,antigravityDesktop:desktop,workspace:true,generation:'a',scope,host:'Mac'}:
        {threads:[],models:[],limits:[]})
      const [platform,target]=path.slice(api.length+1).split('/')
      if(platform!==name)return await reply({scope,connected:false,rows:[]})
      if(req.method()==='GET')return await reply(!target?{scope,connected:true,rows:catalog.rows}:target==='activity'?catalog:{unchanged:true})
      const data=req.postDataJSON()
      if(data.action==='connect')return await reply(catalog)
      if(!target){
        assert.deepEqual(data,{epoch,action:data.action})
        if(data.action==='quota'){
          if(++queries===2)return await route.fulfill({status:503,json:{}})
          return await reply({groups:[{name:'Group',buckets:[{name:'Bucket',remainingFraction:0,resetTime:'2026-12-31T12:45:00Z'},
            {name:'B',remainingFraction:0.675,resetTime:null}]}],checkedAt:1798700000})
        }
        assert.ok(desktop)
        assert.equal(data.action,'models')
        loads++
        if(retry&&loads===1)return await route.fulfill({status:503,json:{}})
        if(retry&&loads===2)await modelGate
        return await reply({models:desktopModels})
      }
      if(data.action==='open'&&target===otherId)return await reply(otherView)
      assert.equal(target,id)
      if(data.action==='open')return await reply(view)
      assert.ok(desktop)
      assert.equal(data.action,'send')
      sends.push(data)
      if(sends.length<=2){
        if(sends.length===2)Object.assign(view.info,{model:'Other',modelId:'other',modelPending:true})
        return await reply({state:'rejected',message:'未发送，桌面不支持。'})
      }
      view.messages.push({role:'user',text:data.text})
      delete view.info.modelPending
      Object.assign(view.info,{model:'Gemini Helium (High)',modelId:'helium-high',requestedModelId:data.modelId})
      view.running=true
      view.revision++
      return await reply(view)
    }catch(error){errors.push(error);await route.abort()}
  })
  try{
    await page.goto(origin)
    await page.getByText('历史会话',{exact:true}).click()
    await page.getByText('原会话历史',{exact:true}).waitFor()
    await page.getByRole('button',{name:/上下文已用 25%/}).waitFor()
    if(desktop){
      if(retry){
        await page.getByLabel('平台消息').fill('等待目录')
        await button('模型加载失败，重试').click()
        await button('加载模型中…').waitFor()
        assert(await button('发送').isDisabled())
        releaseModels()
      }
      await button('模型，Gemini Hydrogen · gemini-4-hydrogen-tiered').waitFor()
      await button('思考强度，高思考').waitFor()
    }
    assert.equal(loads,desktop?(retry?2:1):0)
    if(mobile)await button('会话列表').click()
    assert.equal(queries,0)
    await button('设置与账号').click()
    await button('账号与用量').click()
    const panel=page.locator('dialog.platform-panel[open]')
    await panel.getByText('Antigravity CLI 账号额度',{exact:true}).waitFor()
    await panel.getByText('剩余 0%').waitFor()
    await panel.getByText('剩余 67.5%').waitFor()
    await panel.getByRole('button',{name:'刷新'}).click()
    await panel.getByText(/暂时无法读取 CLI/).waitFor()
    await button('关闭账号与用量').click()
    if(mobile)await button('历史会话').click()
    if(desktop){
      const mismatch=page.locator('footer').getByRole('status').filter({hasText:'实际生成模型'})
      assert.equal(await mismatch.count(),0)
      const modelPicker=page.getByRole('group',{name:'本次发送模型'}).locator('.model-trigger')
      const effortPicker=page.locator('.effort-trigger')
      const input=page.getByLabel('平台消息')
      await input.fill('继续')
      await button('发送').click()
      await page.locator('footer').getByText(/未发送，桌面不支持/).waitFor()
      await button('重新核对').click()
      await modelPicker.click()
      await button('Future Model (Auto)').click()
      await button('模型，Future Model (Auto)').waitFor()
      assert.equal(await effortPicker.count(),0)
      if(mobile)await button('会话列表').click()
      await button('另一会话').click()
      await modelPicker.filter({hasText:'桌面默认'}).waitFor()
      if(mobile)await button('会话列表').click()
      await button('历史会话').click()
      await button('模型，Gemini Hydrogen · gemini-4-hydrogen-tiered').click()
      assert.equal(await button('桌面默认').count(),0)
      await button('Gemini Hydrogen · gemini-4-hydrogen').click()
      await button('思考强度，高思考').click()
      await button('低思考').click()
      await button('发送').click()
      await page.locator('footer').getByText(/未发送，桌面不支持/).waitFor()
      assert.equal(await input.inputValue(),'继续')
      await button('重新核对').click()
      await button('模型，Gemini Hydrogen · gemini-4-hydrogen').waitFor()
      await button('思考强度，低思考').waitFor()
      await button('发送').click()
      await page.locator('.progress .phone-activity').waitFor()
      await button('模型，Gemini Helium').waitFor()
      await button('思考强度，高思考').waitFor()
      await mismatch.getByText('请求模型 Gemini Hydrogen (Low)，实际生成模型 Gemini Helium (High)。',{exact:true}).waitFor()
      assert(await mismatch.evaluate(el=>{
        const rect=el.getBoundingClientRect()
        return rect.left>=0&&rect.right<=innerWidth&&rect.top>=0&&rect.bottom<=innerHeight
      }))
      assert.equal(loads,retry?4:3)
      assert.deepEqual(sends,['gemini-4-hydrogen-tiered-high','gemini-4-hydrogen-low','gemini-4-hydrogen-low']
        .map(modelId=>({action:'send',epoch,revision:1,text:'继续',modelId})))
    }else{
      await button('模型，Other').waitFor()
      await page.locator('.effort-trigger').filter({hasText:'极高思考'}).waitFor()
    }
    assert.equal(queries,2)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.deepEqual(errors,[])
    console.log('PASS',{mobile,desktop,companion,retry})
  }finally{
    releaseModels()
    if(errors.length)console.error(errors)
    await page.close()
  }
}
try{
  for(const mobile of [false,true]){
    await scene(mobile,true)
    await scene(mobile,false)
    await scene(mobile,false,true)
  }
  await scene(true,true,false,true)
}finally{await browser.close()}
