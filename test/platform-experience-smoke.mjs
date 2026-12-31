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
const info={model:'demo-model',provider:'demo-provider',totalTokens:12345,contextUsed:0,contextSize:64000}
const modelOptions=[
  {value:'["provider","flash"]',label:'DeepSeek Flash'},
  {value:'["provider","pro"]',label:'DeepSeek Pro'},
]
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
  const quick=composer.getByRole('button',{name:'快速切换会话',exact:true})
  await quick.waitFor()
  assert.ok(await quick.isEnabled())
  assert.equal(await page.locator('.external-side').getByRole('button',{name:'快速切换会话',exact:true}).count(),0)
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

async function scene(browser,companion,mobile,name,preview=false){
  const origin=companion?'https://fixture.invalid':mobile?'https://relay.example.ts.net:10443':'http://127.0.0.1:4327'
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1260,height:850}},serviceWorkers:'block'})
  page.setDefaultTimeout(8500)
  const errors=[]
  page.on('pageerror',error=>errors.push(error))
  const dist=companion?fileURLToPath(new URL('../platform-companion/dist/',import.meta.url)):
    process.env.PLATFORM_EXPERIENCE_SMOKE_DIST||fileURLToPath(new URL('../dist/',import.meta.url))
  const asset=createWebAssets({dist})
  const api=companion?'/api/platforms':'/api/owner/platforms'
  const other=name==='hermes'?'deepseek':'hermes'
  const desktop=name==='hermes'
  const rows=[]
  const views=new Map()
  const selected=[]
  const ensured=[]
  let sends=0
  let switches=0
  let loads=0,release
  const gate=new Promise(resolve=>{release=resolve})
  if(preview){
    const row={id:'p'.repeat(43),title:'历史预览',running:false}
    rows.push(row)
    views.set(row.id,{...row,revision:1,canLoadSettings:true,messages:[{role:'answer',text:'历史内容'}]})
    await page.addInitScript(({scope,id})=>localStorage.setItem('tailagent:external:'+scope+':deepseek:last',id),{scope,id:row.id})
  }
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
      来源:desktop?'Hermes · 桌面网关':name==='antigravity'?(companion?'Antigravity · ACP':'Antigravity CLI · ACP'):'DeepSeek Harness · ACP',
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
      if(!companion&&platform!==name&&platform!==other&&['dshphone','antigravity','deepseek'].includes(platform)&&req.method()==='GET')return await reply({scope,connected:false,rows:[]})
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
        return await reply(Number(revision)===views.get(id).revision?{unchanged:true}:views.get(id))
      }
      assert.equal(req.method(),'POST')
      if(data.action==='connect'){
        assert.equal(id,undefined)
        return await reply(catalog())
      }
      assert.equal(data.epoch,epoch)
      if(preview&&data.action==='open'){
        const view=views.get(id)
        if(!data.loadSettings)return await reply(view)
        assert.equal(data.revision,1)
        loads++
        if(mobile&&loads===1)return await reply({state:'rejected'})
        await gate
        delete view.canLoadSettings
        Object.assign(view,{modelOptions,modelValue:modelOptions[0].value})
        return await reply(view)
      }
      if(data.action==='model'){
        const view=views.get(id)
        if(desktop&&!data.confirm)return await reply({confirmationRequired:'确认切换模型？'})
        if(desktop)assert.equal(data.confirm,true)
        delete data.confirm
        assert.deepEqual(data,{epoch,action:'model',revision:view.revision,value:modelOptions[1].value})
        switches++
        view.revision++
        view.modelValue=modelOptions[1].value
        view.info={model:modelOptions[1].label}
        return await reply(view)
      }
      if(data.action==='effort'){
        const view=views.get(id)
        assert.equal(view.running,false)
        assert.deepEqual(data,{epoch,action:'effort',revision:view.revision,value:sends?'low':'high'})
        view.revision++
        view.effortValue=data.value
        return await reply(view)
      }
      if(data.action==='send'){
        const view=views.get(id)
        assert.deepEqual(data,{epoch,action:'send',revision:view.revision,text:[draft,'D1 保留图片。','保留这段草稿'][sends]})
        sends++
        view.revision++
        if(sends===1){
          view.messages=[{role:'user',text:draft},{role:'tool',text:'查看文件成功'},
            {role:'tool',text:'运行命令失败'},{role:'answer',text:answer}]
        }else if(sends===2){
          view.running=true
          rows.find(row=>row.id===id).running=true
          view.messages.push({role:'user',text:data.text},{role:'answer',text:'已收到快捷回复'})
        }else{
          assert.equal(view.effortValue,'low')
          view.messages.push({role:'answer',text:'已使用预选设置'})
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
      assert.equal(data.action,'new')
      const project=[added,added,undefined][selected.length]
      assert.deepEqual(data,{action:'new',epoch,...(project?{projectKey:project.key}:{})})
      selected.push(project?.key)
      const row={id:String(selected.length).repeat(43),title:'会话 '+selected.length,project:project?.name,running:false}
      rows.push(row)
      const view={...row,revision:1,desktop,attachments:true,messages:[],...(selected.length===1?{info}:{})}
      if(!project)Object.assign(view,{modelOptions:[...modelOptions,...Array.from({length:10},(_,i)=>({
        group:'demo',label:'demo '+i,value:'demo-'+i}))],modelValue:modelOptions[0].value,
        effortOptions:[{value:'low',label:'低思考'},{value:'high',label:'高思考'}],effortValue:'low'})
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
    if(preview){
      await page.getByText('历史内容',{exact:true}).waitFor()
      if(mobile)await button('重新加载').click()
      await page.getByRole('status').filter({hasText:'加载模型中'}).waitFor()
      const input=page.getByLabel('平台消息',{exact:true})
      await input.fill(draft)
      if(!mobile)await button('发送').click()
      assert.equal(sends,0)
      release()
      await button('模型，DeepSeek Flash').waitFor()
      if(mobile)assert.equal(await input.inputValue(),draft)
      else await page.getByText('模拟回复完成',{exact:true}).waitFor()
      assert.equal(sends,mobile?0:1)
      assert.equal(loads,mobile?2:1)
      assert.deepEqual(errors,[])
      console.log('PASS preview',companion,mobile)
      return
    }
    await button('选择项目').waitFor()
    assert.equal(await page.locator('.external-side .quick-trigger').count(),0)
    await account({})
    await button('选择项目').click()
    await panelButton('添加已有项目').click()
    await panelButton(root.name).click()
    await panelButton(folder.name).waitFor()
    assert.equal(await panel.getByText('创建新项目').count(),0)
    const query=panel.getByLabel('搜索当前目录')
    await query.fill('不存在')
    await query.press('Enter')
    await panel.getByText('没有匹配的文件夹').waitFor()
    assert.equal(await panelButton(folder.name).count(),0)
    await query.fill('已有')
    await panelButton(folder.name).click()
    await panelButton('将此文件夹添加为项目').waitFor()
    await query.fill('不存在')
    assert.equal(await panelButton('将此文件夹添加为项目').count(),0)
    await panel.getByLabel('清空搜索').click()
    await panelButton('将此文件夹添加为项目').click()
    await panelButton('在所选项目中新建会话').click()
    await page.getByLabel('平台消息').waitFor()
    await list()
    await account({模型:info.model,供应商:info.provider,会话总用量:'12,345 tokens',
      上下文已用:'0 tokens',上下文容量:'64,000 tokens'})
    await button('选择项目').click()
    const search=panel.getByLabel('搜索项目')
    await search.fill('无此项目')
    await panel.getByText('没有匹配的项目').waitFor()
    await search.fill('已有')
    await panel.getByRole('button',{name:/已有目录/}).click()
    await panelButton('在所选项目中新建会话').click()
    await page.getByLabel('平台消息').waitFor()
    await list()
    await account({})
    await button('新建会话').click()
    {
      const input=page.getByLabel('平台消息',{exact:true})
      await input.fill('保留这段草稿')
      await button('模型，DeepSeek Flash').click()
      const picker=page.getByRole('dialog',{name:'选择模型'})
      await picker.getByLabel('搜索模型或供应商').fill('Pro')
      if(desktop)page.once('dialog',dialog=>dialog.accept())
      await picker.getByRole('button',{name:'DeepSeek Pro',exact:true}).click()
      await button('模型，DeepSeek Pro').waitFor()
      assert.equal(await input.inputValue(),'保留这段草稿')
      await button('思考强度，低思考').click()
      await button('高思考').click()
      await button('思考强度，高思考').waitFor()
      assert.equal(await input.inputValue(),'保留这段草稿')
      await input.fill('')
    }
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
    await button('思考强度，高思考').click()
    await button('低思考').click()
    await button('取消预选').click()
    await button('思考强度，高思考').click()
    await button('低思考').click()
    await button('取消预选').waitFor()
    const active=views.get(rows.at(-1).id)
    assert.equal(active.effortValue,'high')
    active.running=rows.at(-1).running=false
    active.revision++
    await button('发送').click()
    await page.getByText('已使用预选设置',{exact:true}).waitFor()
    if(!companion){
      await button('快速切换会话').click()
      await button('全部会话').click()
      await page.locator('.quick-row').filter({hasText:'另一平台的历史会话'}).waitFor()
      await button('关闭常用会话').click()
    }
    assert.deepEqual(selected,[added.key,added.key,undefined])
    assert.equal(switches,1)
    assert.equal(sends,3)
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
    await scene(browser,companion,mobile,'deepseek',true)
    for(const name of ['hermes','deepseek','antigravity'])await scene(browser,companion,mobile,name)
  }
}finally{await browser.close()}
