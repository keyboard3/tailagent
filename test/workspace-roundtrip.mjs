// Run after build. The browsers only talk to the in-process fixture.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fixture,thread} from './device-fixture.mjs'

const f=await fixture()
const browser=await chromium.launch({channel:'chrome'})
try {
  const {mac}=f
  await mac.take()
  const generation=mac.generation
  const errors=[]
  const statuses=[]
  const desktopOrigin='http://127.0.0.1:'+mac.port
  async function open(origin,paired){
    const mobile=paired
    const page=await browser.newPage({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
      viewport:mobile?{width:390,height:820}:{width:1280,height:820}})
    page.setDefaultTimeout(7000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async route=>{
      try{
        const request=route.request()
        const {origin:target,pathname}=new URL(request.url())
        assert.equal(target,origin)
        if(!pathname.startsWith('/api/')){
          if(pathname==='/')return await route.fulfill({contentType:'text/html',body:await readFile('dist/index.html')})
          return await route.fulfill({path:join('dist',pathname)})
        }
        if(pathname.endsWith('/live'))return await route.fulfill({status:404})
        if(!pathname.startsWith('/api/owner/')){
          assert.equal(request.method(),'GET',pathname)
          // The Mac desktop view can mount briefly while /status is in flight.
          assert.ok(['/api/replies','/api/threads','/api/projects','/api/list-events'].includes(pathname),pathname)
          return await route.fulfill({status:404,json:{}})
        }
        const path=pathname.slice('/api/owner'.length)
        assert.ok(!['/take','/claim','/pair','/release'].includes(path))
        const result=await mac.call(path,request.postDataJSON(),{
          Origin:origin,Host:new URL(origin).host,Cookie:paired?mac.cookie:'',
          'X-Owner-Generation':request.headers()['x-owner-generation']||''
        })
        if(path==='/status'){
          assert.equal(result.data.paired,paired)
          assert.equal(result.data.generation,generation)
          assert.ok(result.data.workspace&&result.data.scope)
          statuses.push(result.data)
        }
        return await route.fulfill({json:result.data,status:result.code})
      }catch(e){errors.push(e.message);await route.abort()}
    })
    await page.goto(origin)
    await page.locator('.phone-thread').first().click()
    await page.getByText('MacBook 正文',{exact:true}).waitFor()
    await page.getByRole('button',{name:'添加附件',exact:true}).waitFor()
    return page
  }
  const first=await open(mac.origin,true)
  const draft=first.getByLabel('会话草稿')
  await draft.fill('手机草稿')
  const local=await open(desktopOrigin,false)
  const remote=await open(mac.origin,false)
  await remote.getByLabel('切换平台',{exact:true}).click()
  await remote.getByRole('button',{name:'设备管理',exact:true}).click()
  await remote.getByText('可以撤销 Windows 对此 Mac 的访问授权。').waitFor()
  const peer=remote.locator('dialog .device').filter({hasText:'未连接'})
  await peer.waitFor()
  assert.equal(await peer.evaluate(el=>el.tagName),'DIV')
  assert.equal(await remote.locator('dialog input, dialog output, dialog .allow-control').count(),0)
  await remote.getByLabel('关闭设备管理').click()
  assert.equal(new Set(statuses.map(s=>s.scope)).size,1)
  for(const [page,text] of [[local,'本机模拟'],[remote,'同账号模拟']]){
    const field=page.getByLabel('会话草稿')
    assert.equal(await field.inputValue(),'')
    await field.fill(text)
    const next=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/threads/'+thread))
    await page.getByRole('button',{name:'发送消息',exact:true}).click()
    assert.equal((await next).status(),200)
    assert.equal(mac.actions.at(-1).text,text)
    assert.equal(await draft.inputValue(),'手机草稿')
  }
  assert.equal(mac.actions.length,2)
  assert.equal((await mac.sync()).paired,true)
  assert.equal(mac.generation,generation)
  assert.deepEqual(errors,[])
  for(const page of [local,remote,first])await page.close()
  assert.equal((await mac.call('/release',{generation,reopen:false})).code,200)
  assert.equal((await mac.sync()).mode,'desktop')
  const stale=await mac.call('/threads/'+thread,{action:'send',text:'stale'},{Cookie:'','X-Owner-Generation':generation})
  assert.ok([403,409].includes(stale.code))
  assert.equal(mac.actions.length,2)
  console.log('PASS three isolated Web clients, shared session, independent drafts, release invalidation')
}finally{
  await browser.close()
  await f.close()
}
