import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const browser=await chromium.launch({channel:'chrome'})
try{
  const page=await browser.newPage({viewport:{width:1250,height:820}})
  page.setDefaultTimeout(8000)
  const assets=createWebAssets({dist:resolve('dist'),windows:false})
  const peer={name:'Test PC',alias:'Mac',id:'z'.repeat(43),os:'Windows',online:true,shared:true,disabled:false}
  let localAlias=''
  const offline={...peer,alias:'',id:'s'.repeat(43),name:'Studio Mac',os:'Mac',online:false}
  const prefix='/api/owner/via/'+peer.id+'/shared'
  const id=randomUUID(),errors=[]
  const first={id,title:'本机测试',project:'demo',projectKey:'demo',updatedAt:1750000000}
  const older={...first,id:randomUUID(),title:'历史会话',project:'older',projectKey:'older'}
  const fresh={...first,id:randomUUID(),title:'新增会话',project:'new',projectKey:'new'}
  let shifted=false, failRemote=false, holdRemote=false
  const writes=[]
  let remoteError=0, remoteScope='x'.repeat(43), failNextPage=true
  const remoteOlder={...first,id:randomUUID(),title:'远端历史'}
  let holdList=false, releaseList
  const listGate=new Promise(resolve=>{releaseList=resolve})
  let releaseRemote
  const delayed=new Promise(resolve=>{releaseRemote=resolve})
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    const send=json=>route.fulfill({json})
    if(url.origin!=='https://mac.example.ts.net:10443')return route.abort()
    if(!path.startsWith('/api/'))return route.fulfill(await assets(path))
    if(path==='/api/owner/devices')return send({autoShared:true,alias:localAlias,devices:[peer,offline]})
    if(path==='/api/owner/devices/alias'){
      const {id,alias}=req.postDataJSON()
      if(id==='local')localAlias=alias
      else if(id===peer.id)peer.alias=alias
      else return route.fulfill({status:403,json:{}})
      return send({alias})
    }
    if(path==='/api/owner/devices/disable'){
      peer.disabled=req.postDataJSON().disabled
      peer.shared=!peer.disabled
      return send({disabled:peer.disabled})
    }
    if(path==='/api/owner/status')return send({sharedWorkspace:true,platforms:true,platformOverview:true,host:'Mac',mode:'desktop',trusted:true,generation:randomUUID()})
    if(path==='/api/owner/platforms')return send({scope:'e'.repeat(43),installed:['hermes','deepseek']})
    if(req.method()==='GET' && ['/api/owner/platforms/antigravity','/api/owner/platforms/dshphone'].includes(path)){
      return send({scope:'e'.repeat(43),connected:false,rows:[]})
    }
    if(path==='/api/owner/platforms/hermes/'+'h'.repeat(43)){
      return send({id:'h'.repeat(43),title:'整理会议纪要',pinned:true,revision:1,messages:[{role:'answer',text:'会议正文'}]})
    }
    if(path==='/api/owner/platforms/hermes'||path==='/api/owner/platforms/deepseek'){
      const hermes=path.endsWith('hermes')
      return send({scope:'e'.repeat(43),connected:true,epoch:'epoch',rows:[{id:'h'.repeat(43),title:hermes?'整理会议纪要':'分析行业趋势',running:false,pinned:true,updatedAt:1750000000}]})
    }
    const remote=path.startsWith(prefix+'/')
    const root=remote?prefix:'/api/shared'
    const title=remote?'远端测试':'本机测试'
    const generation=(remote?'a':'b').repeat(43)
    if(remote&&path===root+'/workspace/threads/'+id){
      if(req.method()==='POST'){
        writes.push([path,req.headers()['x-owner-generation'],req.postDataJSON().text])
        return send({state:'rejected',message:'模拟拒绝'})
      }
      if(failRemote)return route.fulfill({status:403,json:{}})
      if(holdRemote)await delayed
    }
    if(path===root+'/status')return send({available:true})
    if(path===root+'/workspace/status')return send({host:remote?'Windows':'Mac',available:true,scope:remote?remoteScope:'x'.repeat(43),generation})
    if(path.startsWith(root+'/workspace/')&&req.headers()['x-owner-generation']===generation&&req.method()==='GET'){
      const target=path.slice(root.length+10)
      if(target==='/threads/'+id+'/live')return send({items:[]})
      if(target==='/threads'){
        if(remote&&holdList)await listGate
        if(remote&&remoteError)return route.fulfill({status:remoteError,json:{}})
        if(remote&&url.searchParams.has('cursor')){
          assert.equal(url.searchParams.get('cursor'),'remote+/=')
          if(failNextPage){failNextPage=false;return route.fulfill({status:503,json:{}})}
          return send({threads:[remoteOlder]})
        }
        if(remote)return send({threads:[{...first,title}],nextCursor:'remote+/='})
        const cursor=url.searchParams.get('cursor')
        if(cursor==='tail')return send({threads:[older]})
        if(cursor==='second')return send(shifted?{threads:[first],nextCursor:'tail'}:{threads:[older]})
        return send({threads:[shifted?fresh:first],nextCursor:'second',projects:[{key:'demo',name:'demo'}]})
      }
      if(target==='/threads/'+id)return send({requests:[],settings:{},turns:[{id:'turn',status:'completed',items:[{id:'answer',kind:'answer',text:title+'正文'}]}]})
      if(target==='/projects')return send({projects:[{groupKey:'demo',key:'pick',name:remote?'远端目录':'本机目录',source:'',parent:''}]})
      if(['/models','/account'].includes(target))return send({models:[],projects:[],limits:[]})
    }
    errors.push(path)
    return route.fulfill({status:403,json:{}})
  })
  await page.goto('https://mac.example.ts.net:10443/')
  const btn=name=>page.getByRole('button',{name,exact:true}).first()
  try{
    const menu=btn('切换设备')
    await menu.waitFor()
    assert.equal(await menu.innerText(),'Mac · 本机')
    await menu.click()
    assert.ok(await btn('Studio Mac 离线').isDisabled())
    await page.keyboard.press('Escape')
    assert.equal(await menu.getAttribute('aria-expanded'),'false')
    await menu.click()
    await btn('切换平台').click()
    assert.equal(await menu.getAttribute('aria-expanded'),'false')
    await menu.click()
    assert.equal(await btn('切换平台').getAttribute('aria-expanded'),'false')
    // A new first page pushes the former first chat into a previously loaded page.
    // The server deliberately reuses the same cursor.
    await page.keyboard.press('Escape')
    const nav=page.locator('#phone-navigation')
    await btn('加载更多会话').click()
    await nav.locator('[data-thread-id="'+older.id+'"]').waitFor()
    shifted=true
    await btn('刷新会话').click()
    await nav.locator('[data-thread-id="'+fresh.id+'"]').waitFor()
    assert.equal(await nav.locator('[data-thread-id="'+first.id+'"]').count(),1)
    assert.equal(await nav.locator('[data-thread-id="'+older.id+'"]').count(),1)
    assert.equal(await nav.locator('[data-thread-id]').count(),3)
    shifted=false
    await btn('刷新会话').click()
    await nav.locator('[data-thread-id="'+fresh.id+'"]').waitFor({state:'detached'})
    await menu.click()
    await btn('全部设备').click()
    const list=page.getByRole('navigation',{name:'全部设备会话'})
    await list.getByText('本机测试',{exact:true}).waitFor()
    await list.getByText('远端测试',{exact:true}).waitFor()
    assert.equal(await list.locator('.phone-folder').filter({hasText:'demo'}).count(),2)
    const folders=list.locator('.phone-folder-toggle').filter({hasText:'demo'})
    assert.match(await folders.filter({hasText:'本机'}).innerText(),/demo.*Mac（本机）/s)
    assert.match(await folders.filter({hasText:'远端'}).innerText(),/demo.*Mac（远端.*）/s)
    assert.equal((await menu.boundingBox()).y,(await btn('切换平台').boundingBox()).y)
    await folders.filter({hasText:'远端'}).click()
    assert.equal(await list.locator('.phone-folder-list').count(),1)
    await folders.filter({hasText:'远端'}).click()
    await btn('切换平台').click()
    await btn('全部智能体').click()
    await list.locator('.phone-thread').getByText('整理会议纪要',{exact:true}).waitFor()
    await list.locator('.phone-thread').getByText('分析行业趋势',{exact:true}).waitFor()
    await page.waitForFunction(()=>['codex','hermes','deepseek'].every(n=>document.querySelector('.combined-list img.'+n)?.naturalWidth>0))
    const pins=list.locator('[data-group="已置顶"]')
    const recent=list.locator('[data-group="最近会话"]')
    for(const title of ['整理会议纪要','分析行业趋势']){
      const row=pins.locator('.phone-thread').filter({hasText:title})
      await row.dispatchEvent('pointerdown',{pointerType:'touch',isPrimary:true})
      const menu=page.getByRole('dialog',{name:'置顶会话操作'})
      await menu.getByRole('button',{name:'取消置顶',exact:true}).click()
      await recent.getByText(title,{exact:true}).waitFor()
    }
    await btn('新建会话').click()
    assert.equal(await page.getByRole('dialog',{name:'选择执行设备和智能体'}).locator('button').count(),5)
    await btn('关闭').click()
    await page.reload()
    await recent.getByText('整理会议纪要',{exact:true}).waitFor()
    await recent.getByText('分析行业趋势',{exact:true}).waitFor()
    await list.locator('.phone-thread').getByText('整理会议纪要',{exact:true}).click()
    await page.getByText('会议正文',{exact:true}).first().waitFor()
    assert.equal(await page.locator('.current-thread').count(),0)
    const meeting=recent.locator('.phone-row').filter({hasText:'整理会议纪要'})
    const pinMeeting=meeting.getByRole('button',{name:'置顶：整理会议纪要',exact:true})
    await page.mouse.move(800,400)
    await page.getByText('会议正文',{exact:true}).first().click()
    assert.equal(await pinMeeting.evaluate(el=>getComputedStyle(el).opacity),'0')
    const beforeHover=await meeting.boundingBox()
    await meeting.hover()
    assert.deepEqual(await meeting.boundingBox(),beforeHover)
    await pinMeeting.click()
    await pins.locator('.phone-thread').getByText('整理会议纪要',{exact:true}).waitFor()
    assert.equal(await recent.getByText('分析行业趋势',{exact:true}).count(),1)
    await list.locator('.phone-folder-add').filter({visible:true}).last().waitFor()
    await list.getByRole('button',{name:/在 Mac（远端.*） 的 demo 新建会话/}).click()
    await page.locator('.new-project',{hasText:'远端目录'}).waitFor()
    await list.getByText('本机测试',{exact:true}).click()
    await page.getByText('本机测试正文',{exact:true}).first().waitFor()
    await btn('切换平台').click()
    await page.locator('.platform-choices button').filter({hasText:'DeepSeek'}).click()
    assert.equal(await list.getByText('本机测试',{exact:true}).count(),0)
    assert.equal(await list.locator('.phone-thread').getByText('整理会议纪要',{exact:true}).count(),0)
    assert.equal(await list.locator('.phone-thread').getByText('分析行业趋势',{exact:true}).count(),1)
    await btn('切换平台').click()
    await page.locator('.platform-choices button').filter({hasText:'Codex'}).click()
    const local=list.getByText('本机测试',{exact:true})
    const remote=list.getByText('远端测试',{exact:true})
    const draft=page.getByRole('textbox',{name:'会话草稿'})
    const body=title=>page.getByText(title+'正文',{exact:true}).first()
    await local.click()
    await body('本机测试').waitFor()
    await draft.fill('本机草稿')
    const sync=()=>page.evaluate(()=>window.dispatchEvent(new Event('platform-ready')))
    const remoteMore=list.getByRole('button',{name:/加载更多会话 · Mac（远端/})
    const localMore=list.getByRole('button',{name:/加载更多会话 · Mac（本机/})
    await remoteMore.click()
    await list.getByRole('button',{name:/加载失败，点击重试 · Mac（远端/}).click()
    await list.getByText('远端历史',{exact:true}).waitFor()
    assert.ok(await localMore.isVisible())
    assert.ok(await body('本机测试').isVisible())
    assert.equal(await draft.inputValue(),'本机草稿')
    remoteError=503
    await sync()
    await list.getByText(/同步失败，保留上次列表/).waitFor()
    assert.ok(await remote.isVisible())
    assert.ok(await list.getByText('远端历史',{exact:true}).isVisible())
    remoteScope='q'.repeat(43)
    await sync()
    await remote.waitFor({state:'detached'})
    assert.equal(await list.getByText('远端历史',{exact:true}).count(),0)
    remoteError=0
    remoteScope='x'.repeat(43)
    await sync()
    await remote.waitFor()
    remoteError=403
    await sync()
    await remote.waitFor({state:'detached'})
    remoteError=0
    await sync()
    await remote.waitFor()
    await page.evaluate(()=>{
      window.launches=[]
      new MutationObserver(records=>{
        for(const record of records)for(const node of record.addedNodes){
          if(node.nodeType===1&&node.matches('.control-landing'))window.launches.push(node.textContent)
        }
      }).observe(document.body,{childList:true,subtree:true})
    })
    failRemote=true
    await remote.click()
    await page.locator('.switch-notice').getByText('关闭').click()
    assert.ok(await body('本机测试').isVisible())
    assert.equal(await draft.inputValue(),'本机草稿')
    failRemote=false
    holdRemote=true
    await remote.click()
    await btn('取消切换').click()
    assert.ok(await body('本机测试').isVisible())
    await remote.click()
    await page.locator('.switch-progress').waitFor()
    assert.ok(await body('本机测试').isVisible())
    assert.ok(await draft.evaluate(el=>!!el.closest('[inert]')))
    const narrow=await page.addStyleTag({content:'.combined-list {max-height:110px;overflow-y:auto;}'})
    const snapshot=()=>list.evaluate(el=>({
      scroll:el.scrollTop,
      titles:Array.from(el.querySelectorAll('.phone-folder-thread span'),n=>n.textContent)
    }))
    await list.evaluate(el=>{el.scrollTop=25})
    const before=await snapshot()
    assert.ok(before.scroll>0)
    holdList=true
    holdRemote=false
    releaseRemote()
    await body('远端测试').waitFor()
    assert.ok(await remote.isVisible())
    assert.deepEqual(await snapshot(),before)
    holdList=false
    releaseList()
    await narrow.evaluate(el=>el.remove())
    assert.equal(await draft.inputValue(),'')
    await draft.fill('远端草稿')
    await page.locator('.phone-send').click()
    await page.getByText('模拟拒绝',{exact:false}).first().waitFor()
    assert.deepEqual(writes,[[prefix+'/workspace/threads/'+id,'a'.repeat(43),'远端草稿']])
    await btn('快速切换会话').click()
    await page.locator('dialog[open] .quick-row',{hasText:'本机测试'}).first().click()
    await body('本机测试').waitFor()
    assert.equal(await draft.inputValue(),'本机草稿')
    await remote.click()
    await body('远端测试').waitFor()
    assert.equal(await draft.inputValue(),'远端草稿')
    assert.deepEqual(await page.evaluate(()=>window.launches),[])
    // Restoring the remote workspace must still discover the entry Mac's agents.
    await page.reload()
    await remote.waitFor()
    await btn('切换平台').click()
    await page.locator('.platform-choices button').filter({hasText:'Hermes Agent'}).waitFor()
    await page.locator('.platform-choices button').filter({hasText:'DeepSeek'}).waitFor()
    await page.keyboard.press('Escape')
    await localMore.click()
    await list.getByText('历史会话',{exact:true}).waitFor()
    assert.ok(await body('远端测试').isVisible())
    assert.equal(await draft.inputValue(),'远端草稿')
    await menu.click()
    await btn('Mac 本机').click()
    await btn('设备管理').click()
    const input=page.getByRole('textbox',{name:'设备名称'})
    await btn('编辑本机名称').click()
    await input.fill('我的电脑')
    await btn('保存').click()
    await btn('编辑 Test PC 名称').click()
    await input.fill('工作电脑')
    await btn('保存').click()
    await btn('关闭设备管理').click()
    assert.equal(await menu.innerText(),'我的电脑')
    await page.reload()
    await menu.waitFor()
    assert.equal(await menu.innerText(),'我的电脑')
    await menu.click()
    await btn('工作电脑 在线').waitFor()
    await btn('管理设备').click()
    await btn('编辑本机名称').click()
    await btn('恢复默认').click()
    await btn('编辑 Test PC 名称').click()
    await btn('恢复默认').click()
    await page.getByRole('dialog').getByRole('button',{name:/禁用 Test PC/}).click()
    await page.getByRole('dialog').getByRole('button',{name:/恢复|启用/}).click()
    await btn('关闭设备管理').click()
    await menu.click()
    await btn('Test PC 在线').click()
    await page.getByText('远端测试正文',{exact:true}).first().waitFor()
    await page.setViewportSize({width:320,height:580})
    if (!await menu.isVisible()) await btn('最近会话').click()
    await btn('切换平台').click()
    assert.equal(await btn('智能体管理').count(),0)
    await page.keyboard.press('Escape')
    await menu.click()
    const bounds=await page.locator('.device-choices').boundingBox()
    const drawer=await page.locator('#phone-navigation').boundingBox()
    assert.ok(bounds.x>=drawer.x && bounds.x+bounds.width<=drawer.x+drawer.width)
    assert.equal((await menu.boundingBox()).y,(await btn('切换平台').boundingBox()).y)
    await btn('管理设备').click()
    await btn('关闭设备管理').click()
    await menu.click()
    await btn('Mac 本机').click()
    await body('本机测试').waitFor()
    if(!await menu.isVisible())await btn('最近会话').click()
    await page.locator('.device-trigger strong',{hasText:'Mac · 本机'}).waitFor()
    assert.ok(await page.locator('.device-trigger strong').evaluate(el=>el.scrollWidth<=el.clientWidth))
    await btn('切换平台').click()
    await btn('智能体管理').click()
    const management=page.getByRole('dialog',{name:'智能体管理'})
    await management.locator('[data-agent="hermes"]').getByText('Hermes',{exact:true}).waitFor()
    await page.goBack()
    await management.waitFor({state:'hidden'})
    await btn('切换平台').waitFor()
    assert.deepEqual(errors,[])
    console.log('Shared device navigation passed')
  }catch(e){console.log(errors,(await page.locator('body').innerText()).slice(0,500));throw e}
}finally{await browser.close()}
