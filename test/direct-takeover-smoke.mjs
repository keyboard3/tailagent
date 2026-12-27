// Run after build. Only the in-process fixture receives HTTP requests.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {fixture} from './device-fixture.mjs'

const browser=await chromium.launch({channel:'chrome'})
const html=await readFile('dist/index.html','utf8')

async function check(layout,entry,legacy=false){
  const devices=await fixture()
  const host=devices[layout]
  const origin=entry==='tailnet'?host.origin:entry==='unverified'?'https://unknown.sample.ts.net':
    'http://'+entry+':'+host.port
  const errors=[],writes=[]
  let generation

  async function open(first=false){
    const page=await browser.newPage({serviceWorkers:'block',viewport:{width:1280,height:820}})
    page.setDefaultTimeout(7000)
    page.on('pageerror',error=>errors.push(error.message))
    page.on('dialog',dialog=>{
      errors.push(dialog.message())
      void dialog.dismiss()
    })
    let cookie=''
    if(first&&legacy){
      const local='127.0.0.1:'+host.port
      const {generation}=await host.sync()
      const pin=await host.call('/code',{generation},{Origin:'http://'+local,Host:local})
      assert.equal(pin.code,200)
      const pair=await host.call('/pair',{generation,code:pin.data.code},{Origin:origin,Host:new URL(origin).host})
      assert.equal(pair.code,200)
      cookie=pair.cookie.split(';')[0]
    }
    await page.route('**/*',async route=>{
      try{
        const request=route.request()
        const url=new URL(request.url())
        assert.equal(url.origin,origin)
        const path=url.pathname
        if(!path.startsWith('/api/')){
          if(path==='/'){
            const body=layout==='win'?html.replace('<html ','<html data-windows '):html
            return await route.fulfill({contentType:'text/html',body})
          }
          return await route.fulfill({path:join('dist',path)})
        }
        if(!path.startsWith('/api/owner/')){
          assert.equal(request.method(),'GET',path)
          return await route.fulfill({status:404,json:{}})
        }
        const endpoint=path.slice('/api/owner'.length)
        if(endpoint.endsWith('/live'))return await route.fulfill({status:404})
        const data=request.postDataJSON()
        if(request.method()==='POST'){
          writes.push(endpoint)
          assert.ok(entry!=='unverified'&&['/claim','/take'].includes(endpoint),endpoint)
          if(endpoint==='/take')assert.equal(data.automatic,true)
        }
        // The fixture always identifies its tailnet peer. Omit the principal
        // at the owner boundary to simulate an unverified browser.
        if(entry==='unverified'){
          if(endpoint!=='/status')return await route.fulfill({status:403,json:{}})
          const status=await host.owner.request(endpoint,undefined,{local:false})
          assert.equal(status.trusted,false)
          return await route.fulfill({json:status})
        }
        const result=await host.call(endpoint,data,{
          Origin:origin,Host:url.host,Cookie:cookie,
          'X-Owner-Generation':request.headers()['x-owner-generation']||''
        })
        if(result.cookie)cookie=result.cookie.split(';')[0]
        if(endpoint==='/status'){
          assert.equal(result.code,200,origin+' '+JSON.stringify(result.data))
          const status=result.data
          assert.equal(status.host,host.os)
          assert.equal(status.local,entry!=='tailnet')
          if(status.mode==='phone'){
            assert.ok(status.workspace&&status.scope)
            generation??=status.generation
            assert.equal(status.generation,generation)
          }
        }
        return await route.fulfill({json:result.data,status:result.code})
      }catch(error){
        errors.push(error.message)
        await route.abort()
      }
    })
    const ready=page.waitForResponse(response=>response.url().endsWith('/api/owner/status'))
    await page.goto(origin)
    await ready
    return page
  }

  try{
    const page=await open(true)
    const button=page.locator('.owner-switch:not(.owner-new)').first()
    assert.equal(await page.locator('.sidebar input[type="search"]').count(),0)
    if(entry==='unverified'){
      await page.locator(layout==='win'?'.session':'.sidebar').first().waitFor()
      await button.filter({hasText:'查看连接'}).click()
      await page.getByText(/无法验证当前浏览器/).waitFor()
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      assert.equal(await page.getByText(/配对码/).filter({visible:true}).count(),0)
      assert.equal(await page.locator('input[aria-label*="配对码"]').count(),0)
      assert.deepEqual(writes,[])
    }else{
      await button.filter({hasText:'接管电脑'}).click()
      async function checkWorkspace(client){
        await client.locator('.phone-thread').first().click()
        assert.equal(await client.locator('.phone-navigation input[type="search"]').count(),0)
        await client.getByText(host.name+' 正文',{exact:true}).waitFor()
        assert.equal(await client.locator('dialog[open]').count(),0)
      }
      await checkWorkspace(page)
      await checkWorkspace(await open())
      assert.deepEqual(writes,['/claim','/take'])
      assert.ok(generation)
    }
    assert.deepEqual(host.actions,[])
    assert.deepEqual(errors,[])
    console.log('PASS',layout,entry,legacy?'legacy':'fresh')
  }catch(error){
    throw new Error(layout+' '+entry+' '+errors.join(' '),{cause:error})
  }finally{
    await Promise.all(browser.contexts().map(context=>context.close()))
    await devices.close()
  }
}

// Use the browser's own cookie jar and a real loopback HTTP connection for a new draft.
async function openLocalDraft(hostname){
  const devices=await fixture()
  const origin='http://'+hostname+':'+devices.mac.port
  const page=await browser.newPage({serviceWorkers:'block'})
  page.setDefaultTimeout(8000)
  const writes=[]
  try{
    await page.route('**/*',async route=>{
      const request=route.request()
      const url=new URL(request.url())
      if(url.origin!==origin)return route.abort()
      const path=url.pathname
      if(request.method()!=='GET'){
        writes.push(path)
        if(!['/api/owner/claim','/api/owner/take'].includes(path))return route.abort()
      }
      if(path==='/api/owner/projects')return route.fulfill({json:{projects:[]}})
      if(path.startsWith('/api/')&&!path.startsWith('/api/owner/'))return route.fulfill({status:404,json:{}})
      return route.continue()
    })
    await page.goto(origin)
    await page.getByRole('button',{name:'接管后新建会话'}).click()
    await page.getByLabel('新会话草稿').waitFor()
    assert.deepEqual(writes,['/api/owner/claim','/api/owner/take'])
    assert.equal(await page.locator('dialog[open]').count(),0)
    assert.deepEqual(devices.mac.actions,[])
    console.log('PASS HTTP cookie and new draft',hostname)
  }finally{
    await page.close()
    await devices.close()
  }
}

try{
  for(const hostname of ['127.0.0.1','localhost'])await openLocalDraft(hostname)
  for(const layout of ['mac','win']){
    for(const entry of ['127.0.0.1','localhost','tailnet','unverified'])await check(layout,entry)
    for(const entry of ['127.0.0.1','tailnet'])await check(layout,entry,true)
  }
}finally{
  await browser.close()
}
