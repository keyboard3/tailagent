// Build both clients first. Every request is fulfilled locally, including sends.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'


const scope='s'.repeat(43)
const epoch='fixture-epoch'
const root={key:'r'.repeat(43),name:'work',root:true}
const folder={key:'f'.repeat(43),name:'已有目录',root:false}
const added={key:'a'.repeat(43),name:folder.name}
const created={key:'c'.repeat(43),name:'新项目'}
const info={model:'demo-model',provider:'demo-provider',totalTokens:12345,contextUsed:0,contextSize:64000}
const draft='第一行\n第二行\n第三行'
const code='const value = "<demo>"'
const answer=['模拟回复完成','','~~~js',code,'~~~','','- **D1（推荐）**：保留图片。','- **D2**：到期删除。'].join('\n')

async function checkComposer(page,mobile){
  const input=page.getByLabel('平台消息',{exact:true})
  const send=page.getByRole('button',{name:'发送',exact:true})
  const attach=page.getByRole('button',{name:'添加附件',exact:true})
  await input.waitFor()
  await page.locator('.attachment-toggle:enabled').waitFor()
  assert.ok(await attach.isEnabled())
  assert.ok(await send.isDisabled())
  const composer=page.locator('.external-main footer form')
  const frame=await composer.evaluate(form=>{
    const style=getComputedStyle(form)
    return {border:style.borderTopStyle,width:parseFloat(style.borderTopWidth),
      radius:parseFloat(style.borderTopLeftRadius),color:style.borderTopColor}
  })
  assert.equal(frame.border,'solid')
  assert.ok(frame.width>0&&frame.radius>0&&frame.color!=='rgba(0, 0, 0, 0)',JSON.stringify(frame))
  const size=()=>composer.evaluate(form=>{
    const rect=selector=>{
      const {left,right,top,bottom,height}=form.querySelector(selector).getBoundingClientRect()
      return {left,right,top,bottom,height,center:(top+bottom)/2}
    }
    return {form:form.getBoundingClientRect().height,input:rect('textarea'),
      plus:rect('.attachment-toggle'),send:rect('button[type=submit]')}
  })
  await input.fill('单行消息')
  assert.ok(await send.isEnabled())
  const one=await size()
  assert.ok(one.input.height>=30&&one.input.height<=46,JSON.stringify(one))
  assert.ok(one.form<=(mobile?110:66),JSON.stringify(one))
  assert.ok(one.plus.right<=one.input.left,JSON.stringify(one))
  assert.ok(Math.abs(one.plus.center-one.input.center)<=4,JSON.stringify(one))
  if(mobile){
    // The phone has a separate toolbar under the input.
    assert.ok(one.send.top>=one.input.bottom,JSON.stringify(one))
    assert.ok(Math.abs(one.send.right-one.input.right)<=4,JSON.stringify(one))
  }else{
    assert.ok(one.input.right<=one.send.left,JSON.stringify(one))
    assert.ok(Math.abs(one.send.center-one.input.center)<=4,JSON.stringify(one))
  }
  await input.fill(draft)
  const multi=await size()
  assert.ok(multi.input.height>=one.input.height+30&&multi.form>one.form,JSON.stringify(multi))
  assert.ok(Math.abs(multi.plus.center-multi.input.center)<=4,JSON.stringify(multi))
  if(mobile)assert.ok(multi.send.top>=multi.input.bottom,JSON.stringify(multi))
  else assert.ok(Math.abs(multi.send.center-multi.input.center)<=4,JSON.stringify(multi))
  assert.ok(await send.isEnabled())
  await input.fill('单行消息')
  assert.ok(Math.abs((await size()).input.height-one.input.height)<=2)
  await input.fill(draft)
  await send.click()
  await page.getByText('模拟回复完成',{exact:true}).waitFor()
  await page.getByRole('button',{name:'复制回答',exact:true}).click()
  assert.equal(await page.evaluate(()=>window.copiedText),answer)
  await page.getByRole('button',{name:'复制代码',exact:true}).click()
  assert.equal(await page.evaluate(()=>window.copiedText.trimEnd()),code)
  assert.equal(await input.inputValue(),'')
  assert.ok(await send.isDisabled())
}

async function scene(browser,companion,mobile,name){
  const origin=companion?'https://fixture.invalid':mobile?'https://relay.example.ts.net:10443':'http://127.0.0.1:4327'
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1260,height:850}},serviceWorkers:'block'})
  page.setDefaultTimeout(8500)
  const errors=[]
  page.on('pageerror',error=>errors.push(error))
  const asset=createWebAssets({dist:fileURLToPath(new URL(companion?'../platform-companion/dist/':'../dist/',import.meta.url))})
  const api=companion?'/api/platforms':'/api/owner/platforms'
  const other=name==='hermes'?'deepseek':'hermes'
  const desktop=name==='hermes'
  const rows=[]
  const views=new Map()
  const selected=[]
  const ensured=[]
  let sends=0
  const button=name=>page.getByRole('button',{name,exact:true})
  const panel=page.locator('dialog.platform-panel[open]')
  const panelButton=name=>panel.getByRole('button',{name,exact:true})
  const list=async()=>{if(mobile)await button('会话列表').click()}
  const catalog=()=>({epoch,rows,desktop,more:false,
    capabilities:{projects:true,transport:desktop?'gateway':'acp',account:false}})
  const fields=async expected=>{
    const data=await panel.locator('dl div').evaluateAll(items=>Object.fromEntries(items.map(item=>[
      item.querySelector('dt').textContent.trim(),item.querySelector('dd').textContent.trim()
    ])))
    assert.deepEqual(data,expected)
  }
  const account=async expected=>{
    await button('账号与用量').click()
    await panel.waitFor()
    await fields({
      来源:desktop?'Hermes · 桌面网关':'DeepSeek Harness · ACP',
      ...expected
    })
    await panel.getByText(/当前连接未提供账号身份和剩余额度/).waitFor()
    await panelButton('关闭账号与用量').click()
    await panel.waitFor({state:'detached'})
  }
  await page.addInitScript(({scope,name})=>localStorage.setItem('tailagent:active:'+scope,name),{scope,name})
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){window.copiedText=text}}})
  })
  await page.route('**/*',async route=>{
    try{
      const req=route.request()
      const url=new URL(req.url())
      assert.equal(url.origin,origin)
      const path=url.pathname
      const reply=json=>route.fulfill({json})
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      if(path===api)return await reply({scope,installed:[name,other],autoConnect:true})
      if(!path.startsWith(api+'/')){
        assert.equal(req.method(),'GET')
        return await reply(path.endsWith('/status')?
          {mode:'phone',local:!mobile,trusted:mobile,paired:true,platforms:true,platformOverview:true,workspace:true,generation:'a',scope,host:'Mac'}:
          {threads:[],models:[],limits:[]})
      }
      const [platform,id,revision]=path.slice(api.length+1).split('/')
      const data=req.postDataJSON()
      if(platform===other){
        if(req.method()==='GET')return await reply({scope,connected:true,rows:ensured.length?[{
          id:'z'.repeat(43),title:'另一平台的历史会话',project:'模拟项目',running:false
        }]:[]})
        assert.equal(id,undefined)
        assert.deepEqual(data,{action:'ensure'})
        ensured.push(platform)
        return await reply({epoch,rows:[]})
      }
      assert.equal(platform,name)
      if(req.method()==='GET'){
        if(id==='activity')return await reply(catalog())
        if(!id)return await reply({scope,connected:true,rows})
        assert.ok(views.has(id))
        return await reply(revision?{unchanged:true}:views.get(id))
      }
      assert.equal(req.method(),'POST')
      if(data.action==='connect'){
        assert.equal(id,undefined)
        return await reply(catalog())
      }
      assert.equal(data.epoch,epoch)
      if(data.action==='send'){
        const view=views.get(id)
        assert.deepEqual(data,{epoch,action:'send',revision:view.revision,text:sends===0?draft:'D1 保留图片。'})
        sends++
        view.revision++
        if(sends===1){
          view.messages=[{role:'user',text:draft},{role:'tool',text:'查看文件成功'},
            {role:'tool',text:'运行命令失败'},{role:'answer',text:answer}]
        }else{
          view.messages.push({role:'user',text:data.text},{role:'answer',text:'已收到快捷回复'})
        }
        return await reply(view)
      }
      assert.equal(id,undefined)
      if(data.action==='browse'){
        assert.deepEqual(data,{action:'browse',epoch,...(data.key?{key:data.key}:{})})
        if(!data.key)return await reply({folders:[root]})
        if(data.key===root.key)return await reply({folders:[folder]})
        assert.equal(data.key,folder.key)
        return await reply({folders:[]})
      }
      if(data.action==='add'){
        assert.deepEqual(data,{action:'add',epoch,key:folder.key})
        return await reply({project:added})
      }
      if(data.action==='create'){
        assert.deepEqual(data,{action:'create',epoch,key:root.key,name:created.name})
        return await reply({project:created})
      }
      assert.equal(data.action,'new')
      const project=[added,created,undefined][selected.length]
      assert.deepEqual(data,{action:'new',epoch,...(project?{projectKey:project.key}:{})})
      selected.push(project?.key)
      const row={id:String(selected.length).repeat(43),title:'会话 '+selected.length,project:project?.name,running:false}
      rows.push(row)
      const view={...row,revision:1,desktop,attachments:true,messages:[],...(project===added?{info}:{})}
      views.set(row.id,view)
      return await reply(view)
    }catch(error){
      errors.push(error)
      await route.abort().catch(()=>{})
    }
  })
  try{
    const auto=page.waitForResponse(response=>response.url()===origin+api+'/'+other&&response.request().method()==='POST')
    await page.goto(origin)
    await auto
    assert.ok(ensured.includes(other))
    await button('选择项目').waitFor()
    await account({})
    await button('选择项目').click()
    await panelButton('添加已有项目').click()
    await panelButton(root.name).click()
    await panelButton(folder.name).click()
    await panelButton('将此文件夹添加为项目').click()
    await panelButton('在所选项目中新建会话').click()
    await page.getByLabel('平台消息').waitFor()
    await list()
    await account({模型:info.model,供应商:info.provider,会话总用量:'12,345 tokens',
      上下文已用:'0 tokens',上下文容量:'64,000 tokens'})
    await button('选择项目').click()
    await panelButton('创建新项目').click()
    await panelButton(root.name).click()
    await panel.getByLabel('项目名称').fill(created.name)
    await panelButton('在这里创建并选用').click()
    await panelButton('在所选项目中新建会话').click()
    await page.getByLabel('平台消息').waitFor()
    await list()
    await account({})
    await button('新建会话').click()
    await checkComposer(page,mobile)
    const tools=page.locator('.phone-message--tool')
    const toggle=tools.locator('summary,button').first()
    const detail=tools.getByText('运行命令失败',{exact:true})
    assert.equal(await detail.isVisible(),false)
    await toggle.click()
    await detail.waitFor()
    await toggle.click()
    await detail.waitFor({state:'hidden'})
    const input=page.getByLabel('平台消息',{exact:true})
    await input.fill('保留这段草稿')
    await button('采用').evaluate(el=>{el.click();el.click()})
    await page.getByText('已收到快捷回复',{exact:true}).waitFor()
    assert.equal(await input.inputValue(),'保留这段草稿')
    assert.equal(await button('采用').count(),0)
    if(!companion){
      await button('快速切换会话').click()
      await button('全部会话').click()
      await page.locator('.quick-row').filter({hasText:'另一平台的历史会话'}).waitFor()
      await button('关闭常用会话').click()
    }
    assert.deepEqual(selected,[added.key,created.key,undefined])
    assert.equal(sends,2)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.deepEqual(errors,[])
    console.log('PASS',companion?'companion':'main',mobile?'mobile':'desktop',name,'projects, account, auto-connect and composer')
  }finally{
    if(errors.length)console.error(errors)
    await page.close()
  }
}

const browser=await chromium.launch({channel:'chrome'})
try{
  for(const companion of [false,true])for(const mobile of [false,true]){
    for(const name of ['hermes','deepseek'])await scene(browser,companion,mobile,name)
  }
}finally{await browser.close()}
