// Run against built assets. No network requests leave the mock origin.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium, devices } from 'playwright'
import { createWebAssets } from '../src/web-assets.mjs'

const assets=createWebAssets({dist:resolve(process.argv[2]||'dist')})
const browser=await chromium.launch({channel:'chrome'})
const origin='https://relay.invalid'
async function scene(mobile){
  const context=await browser.newContext({...(mobile?devices['iPhone 13']:{viewport:{width:1260,height:850}}),
    serviceWorkers:'block',colorScheme:mobile?'dark':'light'})
  const page=await context.newPage()
  page.setDefaultTimeout(4500)
  const errors=[], sent=[], paths=new Set()
  const generation=randomUUID(), scope='p'.repeat(43), destination='d'.repeat(43)
  const id=randomUUID(), run=randomUUID(), epoch='fixture', host='Mac'
  const thread={id,title:'原会话',updatedAt:Date.now()/1000}
  const row={id:'h'.repeat(43),title:'交接任务',running:false}
  const old={id:'o'.repeat(43),title:'旧任务',running:false}
  const catalog={epoch,desktop:true,rows:[old,row],more:false,capabilities:{projects:true,transport:'gateway',account:false}}
  const answer='第一部分 仅交接这一句 最后一段'
  const text='编辑后唯一交接正文'
  const originalTurn={
    editItemId:'user',
    id:run,status:'completed',finalId:'answer',steps:[],items:[{id:'user',kind:'user',text:'原始问题'},{id:'answer',kind:'answer',text:answer}]
  }
  const latestTurn={
    ...originalTurn,id:randomUUID(),items:[{id:'answer',kind:'answer',text:'新一轮回复 '.repeat(220)}]
  }
  const historyRequests=[]
  const codexSends=[]
  let paged=false
  const checks=[], locations=[]
  let current={destination,profile:'default'}
  let ticket, matched=false, serial=0
  await page.addInitScript(({scope,old})=>localStorage.setItem('tailagent:external:'+scope+':hermes:last',old.id),{scope,old})
  page.on('pageerror',e=>errors.push(e))
  await page.route('**/*',async route=>{
    try{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      assert.equal(url.origin,origin)
      if(!path.startsWith('/api/')){
        const {status,headers,body}=await assets(path)
        return await route.fulfill({status,headers,body})
      }
      const reply=json=>route.fulfill({json})
      const body=req.postData()?req.postDataJSON():{}
      paths.add(path+' '+(body.action||''))
      if(path==='/api/owner/status')return await reply({mode:'desktop',host,trusted:true,sharedWorkspace:true,generation,platforms:true,platformOverview:true})
      if(path==='/api/shared/status')return await reply({available:true})
      if(path==='/api/push')return await reply({available:false})
      const base='/api/owner/platforms'
      if(path===base)return await reply({scope,installed:['hermes'],autoConnect:false})
      if(path===base+'/hermes'){
        if(req.method()==='GET')return await reply({scope,connected:true,rows:[]})
        if(body.action==='connect')checks.push(body)
        if(body.action==='handoffPrepare'){
          assert.deepEqual(body,{action:'handoffPrepare',epoch})
          checks.push(body)
          ticket=String(++serial).padStart(43,'t')
          return await reply({ticket,...current})
        }
        if(body.action==='handoffSend'){
          sent.push(body)
          assert.deepEqual(body,{action:'handoffSend',epoch,ticket,text:sent.length>=3?answer:text})
          if(sent.length===1)return await route.abort('failed')
          return await reply({status:'accepted',id:row.id})
        }
        if(body.action==='handoffLocate'){
          locations.push(body.destination)
          assert.deepEqual(body,{action:'handoffLocate',epoch,destination,id:row.id})
          return await reply({matched})
        }
        assert.ok(['connect','ensure'].includes(body.action))
        return await reply(catalog)
      }
      if(path===base+'/hermes/activity')return await reply(catalog)
      if(path===base+'/hermes/'+row.id)return await reply({...row,revision:1,desktop:true,messages:[{role:'answer',text:'Hermes 合成结果'}]})
      if(path===base+'/hermes/'+row.id+'/1')return await reply({unchanged:true})
      if(path===base+'/hermes/'+old.id)return await reply({...old,revision:1,desktop:true,messages:[{role:'answer',text:'旧任务结果'}]})
      if(path===base+'/hermes/'+old.id+'/1')return await reply({unchanged:true})
      const target=path.replace('/api/shared/workspace','')
      if(target==='/status')return await reply({host,available:true,scope:'a'.repeat(43),generation:'b'.repeat(43)})
      if(target==='/threads')return await reply({threads:[thread]})
      if(target.endsWith('/live'))return await route.fulfill({status:204})
      if(target.endsWith('/summary'))return await reply({thread})
      if(target==='/threads/'+id){
        if(body.action==='send'){
          codexSends.push(body.text)
          return await reply({state:'accepted'})
        }
        if(url.searchParams.has('cursor')){
          historyRequests.push(url.searchParams.get('historyOnly'))
          const pageNo=historyRequests.length
          assert.equal(url.searchParams.get('cursor'),pageNo===1?'older':'older'+Math.min(4,pageNo))
          if(mobile&&pageNo<=3)return await reply({turns:[],nextCursor:'older'+(pageNo+1)})
          if(mobile&&pageNo===4)return await route.fulfill({status:503,json:{message:'暂时无法读取'}})
          return await reply({turns:[originalTurn]})
        }
        return await reply({
          activeId:null,requests:[],settings:{version:'v1',model:'mock-model'},
          turns:[paged?latestTurn:originalTurn],nextCursor:paged?'older':undefined
        })
      }
      if(['/models','/projects','/account'].includes(target))return await reply({models:[],projects:[],limits:[]})
      return await route.fulfill({status:404,json:{message:'mock'}})
    }catch(error){errors.push(error);await route.abort().catch(()=>{})}
  })
  const original=page.locator('[data-turn-id="'+run+'"] article[data-message="answer"]')
  const trigger=original.locator('.hermes-handoff-trigger')
  const more=original.locator('summary[aria-label="更多操作"]')
  async function openMenu(){
    if(!await trigger.isVisible())await more.click()
    await trigger.waitFor()
  }
  async function handoff(){
    await openMenu()
    await trigger.click()
  }
  const input=page.locator('.hermes-handoff-dialog textarea')
  const confirm=page.locator('.hermes-handoff-confirm')
  const summary=page.locator('.phone-message',{hasText:answer}).locator('button.handoff-summary')
  const orphan=page.locator('button.handoff-summary:not(.phone-message *)')
  const history=page.locator('dialog.handoff-history')
  const records=history.locator('.hermes-handoff-record')
  const closeHistory=history.locator('button[aria-label="关闭交接记录"]')
  const button=name=>page.getByRole('button',{name,exact:true})
  const directLabel='交给 Hermes'
  const defaultLabel='交给默认基座 Hermes'
  async function manageBase(){
    if(mobile)await page.locator('[aria-controls="phone-navigation"][aria-expanded="false"]').click()
    await button('切换平台').click()
    await button('智能体管理').click()
    const dialog=page.getByRole('dialog',{name:'智能体管理'})
    await dialog.waitFor()
    return dialog
  }
  async function saveBase(){
    const dialog=await manageBase()
    const before=checks.length
    await dialog.getByTestId('base-inspect').click()
    const save=dialog.getByTestId('base-save')
    const target=current.profile
    await dialog.getByText('已核对 Hermes · '+target,{exact:true}).waitFor()
    assert.ok(!await dialog.getByText(current.destination,{exact:false}).count())
    if(!mobile)await save.hover()
    assert.ok(await save.evaluate(el=>getComputedStyle(el).backgroundColor===getComputedStyle(el.closest('.agent-management')).color))
    if(process.env.HANDOFF_SCREENSHOTS)await dialog.locator('.base').screenshot({path:'.tmp/c2c-'+(mobile?'mobile':'desktop')+'.png',scale:'css'})
    await save.click()
    assert.deepEqual(checks.slice(before),[{action:'connect',reuse:true},{action:'handoffPrepare',epoch}])
    await dialog.getByText('默认 Hermes · '+target,{exact:true}).waitFor()
    await source()
    assert.equal(await trigger.getAttribute('aria-label'),defaultLabel)
  }
  async function source(){
    await page.goto(origin)
    const button=page.locator('[data-thread-id="'+id+'"] .phone-thread').first()
    await button.filter({visible:true}).or(more).first().waitFor()
    if(!await more.isVisible())await button.click()
    await more.waitFor()
    assert.ok(!await trigger.isVisible())
  }
  async function showHistory(entry,count){
    await entry.click()
    await history.waitFor()
    assert.equal(await records.count(),count)
  }
  async function hideHistory(){
    await closeHistory.click()
    await history.waitFor({state:'hidden'})
  }
  async function screenshot(name){
    if(process.env.HANDOFF_SCREENSHOTS)await page.screenshot({path:'.tmp/b12-'+name+'-'+(mobile?'mobile':'desktop')+'.png',scale:'css'})
  }
  async function b4Screenshot(name){
    if(process.env.HANDOFF_SCREENSHOTS)await page.screenshot({path:'.tmp/b4-'+name+'-'+(mobile?'mobile':'desktop')+'.png',scale:'css'})
  }
  async function checkTrigger(){
    await openMenu()
    assert.match(await trigger.innerText(),/Hermes/)
    assert.ok(await trigger.evaluate(el=>{
      const box=el.getBoundingClientRect()
      return box.left>=0 && box.right<=innerWidth && el.scrollWidth<=el.clientWidth+1 &&
        el.scrollHeight<=el.clientHeight+1 && el.closest('article').scrollWidth<=el.closest('article').clientWidth+1
    }))
  }
  try{
    await source()
    const userMessage=page.locator('article[data-message="user"]',{hasText:'原始问题'})
    const pencil=userMessage.getByLabel('编辑消息',{exact:true})
    const userMenu=userMessage.locator('summary[aria-label="更多操作"]')
    const editBox=await pencil.boundingBox(), menuBox=await userMenu.boundingBox()
    assert.equal(editBox.y,menuBox.y)
    assert.equal(editBox.x+editBox.width,menuBox.x)
    assert.equal(editBox.height,menuBox.height)
    if(mobile)assert.ok(editBox.height>=44)
    await pencil.click()
    await userMessage.getByLabel('编辑消息正文').waitFor()
    assert.ok(!await userMenu.isVisible())
    await userMessage.getByText('取消',{exact:true}).click()
    await userMenu.waitFor()
    assert.equal(await trigger.getAttribute('aria-label'),directLabel)
    await checkTrigger()
    await b4Screenshot('trigger')
    assert.deepEqual(checks,[])
    await trigger.click()
    assert.equal(await input.inputValue(),answer)
    await input.fill('@file')
    assert.ok(await confirm.isDisabled())
    await page.locator('.hermes-handoff-cancel').click()
    assert.equal(sent.length,0)
    for(const outcome of ['待核对','已受理']){
      if(outcome==='已受理'){
        await saveBase()
        if(mobile){
          const viewport=page.viewportSize()
          await page.setViewportSize({...viewport,width:320})
          await page.waitForFunction(()=>innerWidth===320)
          await checkTrigger()
          await b4Screenshot('trigger-320')
          await page.setViewportSize(viewport)
        }
      }
      if(await trigger.isVisible())await more.click()
      await trigger.evaluate(el=>{
        const body=el.closest('.phone-message').querySelector('.markdown')
        const node=document.createTreeWalker(body,NodeFilter.SHOW_TEXT).nextNode()
        const start=node.data.indexOf('仅交接这一句')
        window.getSelection().setBaseAndExtent(node,start,node,start+'仅交接这一句'.length)
      })
      await handoff()
      assert.equal(await input.inputValue(),'仅交接这一句')
      await input.fill(text)
      await page.locator('.hermes-handoff-confirm:enabled').waitFor()
      if(process.env.HANDOFF_SCREENSHOTS&&!sent.length)await page.locator('dialog[open]').screenshot({path:'.tmp/t1-'+(mobile?'mobile':'desktop')+'.png'})
      assert.ok(await page.locator('dialog[open]').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await confirm.evaluate(el=>{el.click();el.click()})
      await page.locator('.hermes-handoff-dialog').waitFor({state:'hidden'})
      await summary.waitFor()
      assert.ok(!await history.isVisible())
      assert.equal(sent.length,outcome==='已受理'?2:1)
      await showHistory(summary,sent.length)
      await records.first().getByText(outcome,{exact:false}).waitFor()
      await hideHistory()
    }
    await source()
    await showHistory(summary,2)
    await hideHistory()
    const stored=await page.evaluate(()=>JSON.stringify(localStorage))
    assert.ok(!stored.includes(text)&&!stored.includes(ticket))
    const storageKey=await page.evaluate(id=>Object.keys(localStorage).find(key=>
      key.startsWith('tailagent:hermes-links:')&&key.endsWith(':'+encodeURIComponent(id))),id)
    assert.ok(storageKey)
    const links=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),storageKey)
    assert.equal(new Set(links.map(link=>link.key)).size,2)
    for(const link of links){
      assert.ok(link.key)
      assert.deepEqual(link.source,{turn:run,item:'answer',kind:'answer',mode:'edited'})
    }
    // Changing the default in another tab must invalidate a pending confirmation.
    await handoff()
    await page.locator('.hermes-handoff-confirm:enabled').waitFor()
    const other=await page.context().newPage()
    await other.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<body></body>'}))
    await other.goto(origin)
    const saved=await other.evaluate(()=>{
      const key=Object.keys(localStorage).find(key=>key.startsWith('tailagent:collaboration:'))
      const value=localStorage.getItem(key)
      localStorage.removeItem(key)
      return {key,value}
    })
    assert.deepEqual(JSON.parse(saved.value),{platform:'hermes',profile:'default',destination})
    await page.locator('.hermes-handoff-dialog [role=alert]').waitFor()
    assert.ok(await confirm.isDisabled())
    await other.evaluate(({key,value})=>localStorage.setItem(key,value),saved)
    await other.close()
    await page.locator('.hermes-handoff-cancel').click()
    await openMenu()
    await trigger.and(page.locator('[aria-label="'+defaultLabel+'"]')).waitFor()
    current={destination:'e'.repeat(43),profile:'second'}
    await handoff()
    await page.locator('.hermes-handoff-dialog [role=alert]').waitFor()
    assert.ok(await confirm.isDisabled())
    await page.locator('.hermes-handoff-cancel').click()
    assert.equal(sent.length,2)
    await saveBase()
    await handoff()
    await page.locator('.hermes-handoff-confirm:enabled').waitFor()
    await page.locator('.hermes-handoff-cancel').click()
    // Exercise a scrollable history and both kinds of detached records.
    const accepted=links.find(link=>link.status==='accepted')
    const rows=Array.from({length:10},(_,index)=>({
      ...accepted,key:randomUUID(),at:accepted.at-index,
      source:{...accepted.source,mode:index%2?'selection':'whole'}
    }))
    const user={...accepted,key:randomUUID(),source:{turn:run,item:'user',kind:'user',mode:'whole'}}
    const legacy={...accepted,key:randomUUID()}
    delete legacy.source
    const missing={...accepted,key:randomUUID(),source:{...accepted.source,item:'removed'}}
    await page.evaluate(({key,rows})=>localStorage.setItem(key,JSON.stringify(rows)),{
      key:storageKey,rows:[...rows,user,legacy,missing]
    })
    await source()
    await showHistory(orphan,2)
    await hideHistory()
    await showHistory(page.locator('.phone-message').filter({hasText:'原始问题'}).locator('button.handoff-summary'),1)
    await hideHistory()
    await showHistory(summary,10)
    const open=records.first().getByRole('button')
    await open.click()
    const alert=records.first().getByRole('alert')
    await alert.waitFor()
    assert.equal(await history.getByRole('alert').count(),1)
    assert.match(await open.innerText(),/重新打开/)
    assert.ok(await alert.evaluate(el=>{
      const rect=el.getBoundingClientRect()
      const dialog=el.closest('dialog').getBoundingClientRect()
      return rect.top>=dialog.top && rect.bottom<=dialog.bottom && rect.bottom<=innerHeight
    }))
    await screenshot('history')
    await hideHistory()
    const dialog=await manageBase()
    await dialog.getByTestId('base-clear').click()
    await dialog.getByTestId('base-clear').waitFor({state:'hidden'})
    await source()
    assert.equal(await trigger.getAttribute('aria-label'),directLabel)
    // Simulate a full storage quota only for the links in this thread.
    await page.evaluate(key=>{
      const setItem=Storage.prototype.setItem
      Storage.prototype.setItem=function(name,value){
        if(name===key)throw new DOMException('Full','QuotaExceededError')
        return setItem.call(this,name,value)
      }
    },storageKey)
    for(const proceed of [false,true]){
      await handoff()
      await page.locator('.hermes-handoff-confirm:enabled').waitFor()
      await confirm.evaluate(el=>{el.click();el.click()})
      await confirm.filter({hasText:'仍然发送'}).waitFor()
      assert.equal(sent.length,2)
      assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).length,storageKey),13)
      if(!proceed){
        await screenshot('quota')
        await page.locator('.hermes-handoff-cancel').click()
        await showHistory(summary,10)
        await hideHistory()
      }else{
        await page.locator('.hermes-handoff-confirm:enabled').waitFor()
        await confirm.evaluate(el=>{el.click();el.click()})
        await page.locator('.hermes-handoff-dialog').waitFor({state:'hidden'})
        assert.equal(sent.length,3)
        assert.ok(!await history.isVisible())
        await showHistory(summary,11)
        await records.first().getByText('仅本页',{exact:false}).waitFor()
        await screenshot('temporary')
        await hideHistory()
      }
    }
    await source()
    await showHistory(summary,10)
    await hideHistory()
    // Simulate old receipts from before a clock correction. Fail only the
    // final receipt write, after the reservation and a successful dispatch.
    const future=Array.from({length:40},(_,index)=>({
      ...accepted,key:randomUUID(),at:Date.now()+86400000-index
    }))
    await page.evaluate(({key,future})=>localStorage.setItem(key,JSON.stringify(future)),{key:storageKey,future})
    await source()
    await page.evaluate(key=>{
      const set=Storage.prototype.setItem
      let writes=0
      Storage.prototype.setItem=function(name,value){
        if(name===key&&++writes===2)throw new DOMException('Full','QuotaExceededError')
        return set.call(this,name,value)
      }
    },storageKey)
    await handoff()
    await confirm.click()
    await page.locator('.hermes-handoff-dialog').waitFor({state:'hidden'})
    await showHistory(summary,40)
    await history.getByText('仅本页有效',{exact:false}).first().waitFor()
    const reserved=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),storageKey)
    assert.equal(reserved.length,40)
    assert.equal(reserved[0].status,'unknown')
    assert.equal(reserved[0].source.mode,'whole')
    await hideHistory()
    await source()
    await showHistory(summary,40)
    await records.first().getByText('待核对',{exact:true}).waitFor()
    await hideHistory()
    await page.evaluate(({key,links})=>localStorage.setItem(key,JSON.stringify(links)),{key:storageKey,links})
    await source()
    matched=true
    await page.getByLabel('附件文件',{exact:true}).setInputFiles({
      name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')
    })
    const removeDraft=button('移除 draft.txt')
    await removeDraft.waitFor()
    await showHistory(summary,2)
    await open.click()
    await alert.filter({hasText:'未发送的附件'}).waitFor()
    assert.deepEqual(locations,[destination])
    assert.equal(await page.locator('.external-main').count(),0)
    assert.ok(await original.isVisible())
    await hideHistory()
    await removeDraft.click()
    await removeDraft.waitFor({state:'detached'})
    await showHistory(summary,2)
    await open.click()
    await page.getByText('Hermes 合成结果').first().waitFor()
    assert.deepEqual(locations,[destination,destination])
    assert.equal(sent.length,4)
    const backToMessage=button('返回 Codex 原消息')
    const backToThread=button('返回 Codex 原会话')
    const highlighted=original.and(page.locator('[data-handoff-origin]'))
    await backToMessage.waitFor()
    await b4Screenshot('target')
    // The latest reply has the same item ID. Only the older turn is the source.
    paged=true
    await button('回传结果').click()
    if(mobile){
      await button('继续查找原消息').click()
      await button('重试查找原消息').click()
    }
    await highlighted.waitFor()
    const composer=page.getByLabel('会话草稿',{exact:true})
    assert.equal(await composer.inputValue(),'来自 Hermes 的结果：\nHermes 合成结果')
    assert.deepEqual(historyRequests,Array(mobile?5:1).fill('1'))
    assert.equal(await page.locator('article[data-message="answer"]').count(),2)
    assert.equal(await page.locator('[data-handoff-origin]').count(),1)
    assert.ok(await highlighted.evaluate(el=>{
      const box=el.getBoundingClientRect()
      return document.activeElement===el && box.top>=0 && box.bottom<=innerHeight
    }))
    paged=false
    assert.equal(await page.locator('[data-thread-id="'+id+'"] .phone-thread').first().getAttribute('aria-current'),'true')
    await b4Screenshot('origin')
    await composer.fill('保留原草稿')
    assert.equal(sent.length,4)

    // Keep one detached record at a time so both use the same Hermes destination.
    async function openDetached(record){
      await page.evaluate(({key,record})=>localStorage.setItem(key,JSON.stringify([record])),{key:storageKey,record})
      await source()
      await showHistory(orphan,1)
      await open.click()
      await page.getByText('Hermes 合成结果').first().waitFor()
    }
    await openDetached(legacy)
    await backToThread.waitFor()
    assert.equal(await backToMessage.count(),0)
    await button('回传结果').click()
    await original.waitFor()
    assert.equal(await composer.inputValue(),'保留原草稿')
    await composer.fill('')
    await button('填入结果').click()
    assert.equal(await composer.inputValue(),'来自 Hermes 的结果：\nHermes 合成结果')
    await composer.fill('')
    assert.equal(await page.locator('[data-handoff-origin]').count(),0)
    await openDetached(missing)
    await backToMessage.click()
    await page.getByText('未找到原消息',{exact:false}).first().waitFor()
    assert.equal(await page.locator('[data-handoff-origin]').count(),0)
    await b4Screenshot('missing')

    await openDetached(legacy)
    await backToThread.waitFor()
    if(mobile)await button('会话列表').click()
    await page.locator('.ext-row').filter({hasText:old.title}).click()
    await page.getByText('旧任务结果').first().waitFor()
    assert.equal(await backToThread.or(backToMessage).count(),0)
    assert.equal(await button('回传结果').count(),0)
    await page.evaluate(scope=>localStorage.setItem('tailagent:active:'+scope,'codex'),scope)
    await openDetached(legacy)
    await button('回传结果').click()
    await page.waitForFunction(()=>document.querySelector('[aria-label="会话草稿"]')?.value.includes('Hermes 合成结果'))
    await composer.fill('已核对的 Hermes 结果')
    assert.deepEqual(codexSends,[])
    const posted=page.waitForResponse(r=>r.url().endsWith('/threads/'+id)&&r.request().method()==='POST')
    await button('发送消息').click()
    await posted
    assert.deepEqual(codexSends,['已核对的 Hermes 结果'])
    assert.equal(sent.length,4)
    assert.deepEqual(errors,[])
    console.log(mobile?'mobile dark':'desktop light','handoff ok')
  }catch(e){
    console.error([...paths],errors,(await page.locator('body').innerText()).slice(-440))
    throw e
  }finally{await context.close()}
}
try{await scene(false);await scene(true)}finally{await browser.close()}
