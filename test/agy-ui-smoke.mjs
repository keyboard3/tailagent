// Mock every request, including desktop sends. Build the main client first.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const dist=process.env.PLATFORM_EXPERIENCE_SMOKE_DIST||fileURLToPath(new URL('../dist/',import.meta.url))
const asset=createWebAssets({dist})
const scope='s'.repeat(43),epoch='gateway',id='d'.repeat(43)
const api='/api/owner/platforms'
const origin='https://relay.example.ts.net:10443'
const browser=await chromium.launch({channel:'chrome'})
async function scene(mobile,installed,send,race=false){
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1260,height:850}},serviceWorkers:'block'})
  page.setDefaultTimeout(7000)
  const errors=[],sends=[]
  let release
  const delayed=new Promise(resolve=>{release=resolve})
  const row={id,title:'桌面原会话',running:false}
  const view={...row,desktop:true,revision:1,messages:[{role:'answer',text:'原会话历史'}]}
  const catalog={epoch,desktop:true,rows:[row],capabilities:{transport:'gateway',create:false,projects:false,send,account:false}}
  const button=name=>page.getByRole('button',{name,exact:true})
  page.on('pageerror',error=>errors.push(error))
  await page.addInitScript(scope=>localStorage.setItem('tailagent:active:'+scope,'antigravitydesktop'),scope)
  await page.route('**/*',async route=>{
    try{
      const req=route.request(),url=new URL(req.url())
      assert.equal(url.origin,origin)
      const path=url.pathname
      const reply=json=>route.fulfill({json})
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      if(path===api)return await reply({scope,installed:installed?['antigravity','antigravitydesktop']:['antigravity']})
      if(!path.startsWith(api+'/'))return await reply(path.endsWith('/status')?
        {mode:'phone',trusted:true,paired:true,platforms:true,platformOverview:true,antigravityDesktop:installed,workspace:true,generation:'a',scope,host:'Mac'}:
        {threads:[],models:[],limits:[]})
      const [platform,target]=path.slice(api.length+1).split('/')
      if(platform!=='antigravitydesktop')return await reply({scope,connected:false,rows:[]})
      assert.ok(installed)
      if(req.method()==='GET'){
        if(!target)return await reply({scope,connected:true,rows:[row]})
        if(race&&target===id&&view.revision===1){
          await delayed
          view.revision++
          view.messages.push({role:'answer',text:'桌面新增回复'})
          return await reply(view)
        }
        return await reply(target==='activity'?catalog:{unchanged:true})
      }
      const data=req.postDataJSON()
      if(data.action==='connect')return await reply(catalog)
      assert.equal(target,id)
      if(data.action==='open')return await reply(view)
      assert.ok(send)
      sends.push(data)
      assert.deepEqual(data,{epoch,action:'send',revision:race?2:1,text:'接着说'})
      view.messages.push({role:'user',text:data.text})
      view.running=true
      view.revision++
      return await reply(view)
    }catch(error){errors.push(error);await route.abort()}
  })
  try{
    await page.goto(origin)
    await button('切换平台').click()
    await button('Antigravity CLI').waitFor()
    assert.equal(await button('Antigravity 桌面').count(),Number(installed))
    await button('切换平台').click()
    if(installed){
      assert.equal(await button('新建会话').count(),0)
      assert.equal(await button('选择项目').count(),0)
      await page.getByText('桌面原会话',{exact:true}).click()
      await page.getByText('原会话历史',{exact:true}).waitFor()
      assert.equal(await button('添加附件').count(),0)
      assert.equal(await page.locator('.tool-permission,.model-trigger,.effort-trigger').count(),0)
      if(send){
        await page.getByLabel('平台消息').fill('接着说')
        if(race){
          const polling=page.waitForRequest(req=>req.url().endsWith('/antigravitydesktop/'+id+'/1'))
          await button('刷新正文').click()
          await polling
          await button('发送').click()
          release()
          await page.getByText('桌面新增回复',{exact:true}).waitFor()
          await page.getByText(/桌面会话已更新，消息未发送/).waitFor()
          assert.equal(sends.length,0)
          assert.equal(await page.getByLabel('平台消息').inputValue(),'接着说')
          await button('重新核对').click()
        }
        await button('发送').click()
        await page.getByText('仅跟踪，请在原端停止').waitFor()
        assert.equal(await button('停止当前轮次').count(),0)
        assert.equal(sends.length,1)
      }else{
        await page.getByText(/当前连接仅供查看/).waitFor()
        assert.equal(await page.getByLabel('平台消息').count(),0)
      }
    }
    assert.deepEqual(errors,[])
    console.log('PASS', {mobile,installed,send,race})
  }finally{
    release()
    if(errors.length)console.error(errors)
    await page.close()
  }
}
try{
  await scene(false,true,true)
  await scene(false,true,true,true)
  await scene(true,true,true)
  await scene(true,true,false)
  await scene(false,false,false)
}finally{await browser.close()}
