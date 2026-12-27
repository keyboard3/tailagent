import {createPlatforms} from '../src/platforms.mjs'
import {chromium} from 'playwright'
import {resolve} from 'node:path'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const b=await chromium.launch({channel:'msedge',headless:true})
const desktop={executable:process.env.FIXTURE_PY,env:process.env,acpArgs:['-I','-X','utf8','-B',resolve('test/hermes_fixture.py')]}
const api=createPlatforms({workspace:resolve('.tmp/test'),discover:async()=>({hermes:{desktop}})})
const url='https://sample.example.ts.net:10444'
const calls=[]
try{
 const page=await b.newPage({viewport:{width:360,height:770},isMobile:true,hasTouch:true})
 page.setDefaultTimeout(6500)
 await page.route('**/*',async route=>{
  const r=route.request(),path=new URL(r.url()).pathname
  if(!r.url().startsWith(url+'/'))return route.abort()
  if(path.startsWith('/api/')){
   const data=r.postDataJSON()||undefined
   if(data?.action==='send')calls.push(data.text)
   try{return await route.fulfill({json:await api.request(path.slice(4),data,'isolated')})}
   catch(e){return route.fulfill({status:e.statusCode||500,json:{message:e.publicMessage||'fixture failure'}})}
  }
  const file=path==='/'?'/index.html':path
  return route.fulfill({path:resolve('dist'+file)})
 })
 await page.goto(url+'/#hermes')
 const button=name=>page.getByRole('button',{name,exact:true})
 await page.locator('.ext-row').first().click()
 const draft=page.getByLabel('平台消息')
 await draft.fill('reject')
 await button('发送').click()
 await page.locator('footer').getByText(/拒绝了消息格式/).waitFor()
 assert.equal(await draft.inputValue(),'reject')
 await button('重新核对').click()
 await page.getByRole('alert').waitFor({state:'hidden'})
 for (const word of ['one','two','three']){
  if(word==='three'){
   await button('会话列表').click()
   await button('新建会话').click()
   await page.getByText('可以发送第一条消息了。').waitFor()
  }
  await draft.fill(word)
  await button('发送').evaluate(el=>{el.click();el.click()})
  await page.locator('.progress').getByText('未成功').waitFor()
  await page.locator('.phone-message--answer strong').filter({hasText:'开始结束'}).last().waitFor()
  await page.getByText('已处理 '+word,{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'')
  assert.equal(await page.locator('.phone-message--user').getByText(word,{exact:true}).count(),1,word)
 }
 assert.deepEqual(calls,['reject','one','two','three'])
 console.log('PASS installed attachment admission, refused submit, draft, recheck, existing, followup, fresh, live markdown + failed tool, double click')
}finally{await b.close();if(!api.busy())await api.close()}
