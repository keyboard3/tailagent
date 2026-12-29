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
  let shifted=false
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
    if(path==='/api/owner/status')return send({sharedWorkspace:true,host:'Mac',mode:'desktop',trusted:true,generation:randomUUID()})
    const remote=path.startsWith(prefix+'/')
    const root=remote?prefix:'/api/shared'
    const title=remote?'远端测试':'本机测试'
    const generation=(remote?'a':'b').repeat(43)
    if(path===root+'/status')return send({available:true})
    if(path===root+'/workspace/status')return send({host:remote?'Windows':'Mac',available:true,scope:'x'.repeat(43),generation})
    if(path.startsWith(root+'/workspace/')&&req.headers()['x-owner-generation']===generation&&req.method()==='GET'){
      const target=path.slice(root.length+10)
      if(target==='/threads'){
        if(remote)return send({threads:[{...first,title}]})
        const cursor=url.searchParams.get('cursor')
        if(cursor==='tail')return send({threads:[older]})
        if(cursor==='second')return send(shifted?{threads:[first],nextCursor:'tail'}:{threads:[older]})
        return send({threads:[shifted?fresh:first],nextCursor:'second',projects:[{key:'demo',name:'demo'}]})
      }
      if(target==='/threads/'+id)return send({requests:[],settings:{},turns:[{id:'turn',status:'completed',items:[{id:'answer',kind:'answer',text:title+'正文'}]}]})
      if(['/models','/account','/projects'].includes(target))return send({models:[],projects:[],limits:[]})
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
    assert.equal(await list.locator('section').count(),2)
    assert.equal(await list.locator('section').filter({hasText:'本机测试'}).locator('h3').innerText(),'Mac（本机） · demo')
    assert.match(await list.locator('section').filter({hasText:'远端测试'}).locator('h3').innerText(),/Mac（远端.*） · demo/)
    await list.getByText('远端测试',{exact:true}).click()
    await page.getByText('远端测试正文',{exact:true}).first().waitFor()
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
    await menu.click()
    const bounds=await page.locator('.device-choices').boundingBox()
    const drawer=await page.locator('#phone-navigation').boundingBox()
    assert.ok(bounds.x>=drawer.x && bounds.x+bounds.width<=drawer.x+drawer.width)
    assert.equal((await menu.boundingBox()).y,(await btn('切换平台').boundingBox()).y)
    await btn('管理设备').click()
    await btn('关闭设备管理').click()
    await menu.click()
    await btn('Mac 本机').click()
    await page.locator('.device-trigger strong',{hasText:'Mac · 本机'}).waitFor()
    assert.ok(await page.locator('.device-trigger strong').evaluate(el=>el.scrollWidth<=el.clientWidth))
    assert.deepEqual(errors,[])
    console.log('Shared device navigation passed')
  }catch(e){console.log(errors,(await page.locator('body').innerText()).slice(0,500));throw e}
}finally{await browser.close()}
