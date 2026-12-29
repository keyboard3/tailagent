// Build both clients first. The browser never talks to a real platform.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium,devices} from 'playwright'
import {fileURLToPath} from 'node:url'
import {createWebAssets} from '../src/web-assets.mjs'

const browser=await chromium.launch({channel:'chrome'})
const origin='https://fixture.invalid'
const scope='s'.repeat(43)
const picture=await readFile('web/public/icon-180.png')
const attachments=[
  {name:'demo.png',mimeType:'image/png',buffer:picture},
  {name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('附件正文\n')}
]
async function scene(companion,mobile){
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1260,height:850}},serviceWorkers:'block'})
  page.setDefaultTimeout(8500)
  const errors=[]
  page.on('pageerror',e=>errors.push(e))
  const asset=createWebAssets({dist:fileURLToPath(new URL(companion?'../platform-companion/dist/':'../dist/',import.meta.url))})
  const platform=mobile?'hermes':'deepseek'
  const api=companion?'/api/platforms':'/api/owner/platforms'
  const desktop=platform==='hermes'
  const epoch='e1'
  const rows=['置顶话题','普通会话','未读会话','本轮任务','外部任务'].map((title,i)=>({
    id:String(i).repeat(43),title,project:'demo',pinned:!i,running:i>=3,unreadReply:i===2?'reply1':undefined}))
  const button=name=>page.getByRole('button',{name,exact:true})
  const item=title=>page.locator('.ext-row').filter({hasText:title})
  const list=async()=>{if(mobile)await button('会话列表').click()}
  let outage=0,reads=0,stops=0,submits=0,revision=1,activityReads=0
  await page.addInitScript(({scope,platform})=>localStorage.setItem('tailagent:active:'+scope,platform),{scope,platform})
  await page.route('**/*',async route=>{
    const req=route.request()
    try{
      const url=new URL(req.url()),path=url.pathname
      assert.equal(url.origin,origin)
      const reply=(json,status=200)=>route.fulfill({json,status})
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      if(path===api)return await reply({scope,installed:[platform]})
      if(!path.startsWith(api+'/')){
        assert.equal(req.method(),'GET')
        return await reply(path.endsWith('/status')?{mode:'phone',generation:'a',trusted:true,paired:true,platforms:true,workspace:true,scope,host:'Mac'}:{threads:[],models:[],limits:[]})
      }
      const [name,id]=path.slice(api.length+1).split('/')
      assert.equal(name,platform)
      const type=req.headers()['content-type']||''
      let data
      if(type.includes('multipart')){
        const form=await new Response(req.postDataBuffer(),{headers:{'content-type':type}}).formData()
        const files=form.getAll('files')
        assert.deepEqual(files.map(file=>file.name),attachments.map(file=>file.name))
        for(const [index,file] of files.entries()){
          assert.deepEqual(Buffer.from(await file.arrayBuffer()),attachments[index].buffer)
        }
        data=JSON.parse(form.get('payload'))
        assert.equal(data.text,'')
        assert.equal(id,rows[1].id)
      }else data=req.postDataJSON()
      if(id==='activity'){
        assert.equal(req.method(),'GET')
        assert.equal(path,api+'/'+platform+'/activity')
        activityReads++
        return await reply({rows,epoch,desktop})
      }
      if(!id){
        assert.equal(req.method(),'POST')
        assert.equal(data.action,'connect')
        return await reply({rows,epoch,desktop})
      }
      const row=rows.find(r=>r.id===id)
      assert.ok(row)
      if(data)assert.equal(data.epoch,epoch)
      if(!data&&row===rows[3]&&outage++===0)return await reply({message:'暂时不可用'},503)
      if(data?.action==='read'){
        assert.equal(row,rows[2])
        assert.equal(data.reply,'reply1')
        reads++
        row.unreadReply=undefined
        revision++
        return await reply({ok:true})
      }
      if(data?.action==='cancel'){
        assert.equal(row,rows[3])
        assert.equal(data.runId,'owned')
        stops++
        row.running=false
        revision++
      }else if(data?.action==='send'){
        assert.ok(type.includes('multipart'))
        submits++
        if(submits===1)return await route.abort('failed')
        revision++
      }else assert.ok(!data||data.action==='open')
      return await reply({...row,revision,desktop,attachments:true,phase:outage>1?'已恢复':'正在处理',
        tools:1,activity:[{name:'读文件',state:'running'}],
        runId:row===rows[3]&&row.running?'owned':undefined,
        messages:[{role:'answer',text:'回复 '+row.title}]})
    }catch(e){errors.push(e);await route.abort().catch(()=>{})}
  })
  try{
    await page.goto(origin)
    await item('本轮任务').waitFor()
    const names=await page.locator('.ext-row .phone-thread-copy strong').allTextContents()
    assert.deepEqual(names.slice(0,4).map(s=>s.trim()),['本轮任务','外部任务','未读会话','置顶话题'])
    await item('本轮任务').click()
    const tool=page.locator('.progress .step-toggle').filter({hasText:'读文件'})
    await tool.waitFor()
    assert.equal(await tool.getAttribute('aria-expanded'),'false')
    await tool.click()
    await page.locator('.progress .shared-step').filter({hasText:'读文件'}).waitFor()
    await page.locator('.phase').filter({hasText:'已恢复'}).waitFor()
    const size=selector=>page.locator(selector).first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize))
    assert.equal(await size('.progress .phase'),mobile?13:15)
    assert.equal(await size('.progress .step-toggle'),14)
    assert.equal(await page.locator('.quick-agree').count(),0)
    assert.ok(await size('.phone-message--answer .markdown p')>13)
    assert.equal(stops,0)
    await page.reload()
    await button('停止当前轮次').waitFor()
    await list()
    await item('外部任务').click()
    await page.locator('.watching').waitFor()
    assert.equal(await button('停止当前轮次').count(),0)
    await list()
    await item('本轮任务').click()
    await button('停止当前轮次').click()
    await button('发送').waitFor()
    assert.equal(stops,1)
    assert.equal(reads,0)
    await list()
    await item('未读会话').click()
    await page.getByText('回复 未读会话',{exact:true}).waitFor()
    for(let i=0;i<45&&!reads;i++)await page.waitForTimeout(100)
    assert.equal(reads,1)
    await list()
    await item('普通会话').click()
    await page.getByText('回复 普通会话',{exact:true}).waitFor()
    const input=page.getByLabel('附件文件',{exact:true})
    const accept=(await input.getAttribute('accept')).split(',')
    assert.ok(accept.includes('.pdf')&&accept.includes('.docx'))
    await button('添加附件').click()
    const picker=page.waitForEvent('filechooser')
    await button('选择文件').click()
    await (await picker).setFiles(attachments)
    await button('预览 demo.png').waitFor()
    await button('移除 notes.txt').waitFor()
    await list()
    await item('置顶话题').click()
    await page.getByText('回复 置顶话题',{exact:true}).waitFor()
    assert.equal(await button('预览 demo.png').count(),0)
    await list()
    await item('普通会话').click()
    await button('预览 demo.png').waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await button('发送').click()
    await button('重新核对').waitFor()
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(550)
    assert.equal(submits,1)
    await button('预览 demo.png').waitFor()
    await button('移除 notes.txt').waitFor()
    await list()
    await item('置顶话题').click()
    await page.getByText('回复 置顶话题',{exact:true}).waitFor()
    await list()
    await item('普通会话').click()
    await button('重新核对').click()
    await button('发送').click()
    await button('预览 demo.png').waitFor({state:'detached'})
    await button('移除 notes.txt').waitFor({state:'detached'})
    assert.equal(submits,2)
    const draft=page.getByLabel('平台消息')
    await draft.fill('带附件的草稿')
    await draft.evaluate(el=>{
      const clipboardData=new DataTransfer()
      clipboardData.items.add(new File(['draft'],'draft.txt',{type:'text/plain'}))
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
    })
    await button('移除 draft.txt').waitFor()
    await page.reload()
    await button('仅保留正文').waitFor()
    assert.equal(await draft.inputValue(),'带附件的草稿')
    assert.equal(await button('发送').isDisabled(),true)
    await button('仅保留正文').click()
    assert.equal(await button('发送').isEnabled(),true)
    assert.ok(activityReads>0)
    assert.equal(reads,1)
    assert.deepEqual(errors,[])
    console.log('PASS',companion?'companion':'main',mobile?'mobile':'desktop',platform,'priority, recovery, scoped stop, unread, uploads, no resubmission')
  }catch(e){
    console.log('Failure context',await page.evaluate(()=>['.ext-timeline','.ext-transcript article','.external-main header','.external-main footer'].map(selector=>{
      const el=document.querySelector(selector)
      if(!el)return selector
      const {left,right,top,bottom}=el.getBoundingClientRect()
      return {selector,left,right,top,bottom,hit:document.elementFromPoint((left+right)/2,(top+bottom)/2)?.className}
    })))
    throw e
  }finally{
    if(errors.length)console.error(errors)
    await page.close()
  }
}
try{
  for(const companion of [false,true])for(const mobile of [false,true])await scene(companion,mobile)
}finally{await browser.close()}
