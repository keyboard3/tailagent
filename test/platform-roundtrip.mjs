// Run after building both web apps. All traffic is fulfilled locally.
import {chromium} from 'playwright'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {reports,checkReports} from './hermes-reports.mjs'
const origin='https://test-machine.sample.ts.net:10443'
const browser=await chromium.launch({channel:'msedge',headless:true})
try {
 const page=await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true})
 page.setDefaultTimeout(6500)
 const errors=[],writes=[]
 page.on('pageerror',e=>errors.push(e.message))
 const id='00000000-0000-4000-8000-000000000000'
 const threads=[{id,title:'编辑器主题',project:'sample',updatedAt:1}]
 const edits={limited:false,files:[{kind:'update',path:'web/App.vue',text:'@@ -1 +1 @@\n-old\n+<img src=x onerror=alert(1)>',truncated:false}]}
 await page.route('**/*',async r=>{
   const req=r.request(),url=new URL(req.url()),path=url.pathname
   if(url.hostname!=='test-machine.sample.ts.net')return r.abort()
   const ext=url.port==='10444'
   const data=req.postDataJSON()
   if(data&&!['connect','open'].includes(data.action))writes.push(path)
   if(!path.startsWith('/api/')){
     const file=join(ext?'platform-companion/dist':'dist',path==='/'?'index.html':path)
     if(path==='/')return r.fulfill({contentType:'text/html',body:(await readFile(file,'utf8')).replace('<html ','<html data-windows data-companion ')})
     return r.fulfill({path:file}).catch(()=>r.abort())
   }
   const reply=json=>r.fulfill({json})
   if(ext){
     if(path==='/api/platforms')return reply({scope:'e'.repeat(43),installed:['hermes','deepseek']})
     const name=path.split('/')[3],rows=[1,2].map(i=>({id:String(i).repeat(43),title:name+' 会议 '+i,project:'sample',running:false}))
     if(data?.action==='connect')return reply({epoch:'v1',rows,more:false})
     if(data?.action==='open')return reply({...rows.find(row=>row.id===path.split('/')[4]),revision:1,messages:[...reports,{role:'answer',text:'```patch\n-old\n+companion\n```'}]})
     return reply({unchanged:true})
   }
   if(path.endsWith('/images/'+'d'.repeat(32)))return r.fulfill({contentType:'text/plain; charset=utf-8',body:'-old\n+sent'})
   if(path.endsWith('/status'))return reply({mode:'phone',host:'Windows',paired:true,trusted:true,generation:'one',scope:'a'.repeat(43)})
   if(path.endsWith('/threads'))return reply({threads})
   if(path.endsWith('/models'))return reply({models:[]})
   if(path.endsWith('/live'))return r.fulfill({status:404})
   if(path.endsWith(id))return reply({turns:[{id:'change',status:'completed',
     edits:{...edits,files:edits.files.map(f=>({...f,afterItemId:'note'}))},
     items:[{kind:'user',id:'question',text:'修改',files:['sent.diff'],diffPreviews:{0:'d'.repeat(32)}},{kind:'progress',id:'note',text:'正在修改'},
       {kind:'user',id:'more',text:'追加说明'},{kind:'answer',id:'result',text:'修复完成'}]}],requests:[],settings:{}})
   return reply({})
 })
 const button=name=>page.getByRole('button',{name,exact:true})
 const menu=async name=>{await button('切换平台').tap();await button(name).tap()}
 const quick=async (platform,title)=>{
   await button('快速切换会话').tap()
   const row=page.locator('.quick-row').filter({hasText:title})
   await row.locator('.'+platform).waitFor()
   await row.tap()
 }
 await page.goto(origin)
 await page.locator('.phone-thread').first().tap()
 const changes=page.locator('.changes')
 await changes.locator('summary').waitFor()
 await button('预览 sent.diff').tap()
 assert.equal(await page.locator('dialog[open] code.plus').textContent(),'+sent')
 await button('关闭附件差异预览').tap()
 assert.equal(await changes.locator('.diff-file > button').isVisible(),false)
 await changes.locator('summary').tap()
 await changes.locator('.diff-file > button').tap()
 assert.equal(await page.locator('[data-message="note"] + .changes + [data-message="more"]').count(),1)
 assert.equal(await page.locator('code.plus').innerText(),'+<img src=x onerror=alert(1)>')
 assert.equal(await page.locator('.patch img').count(),0)
 await changes.locator('summary').tap()
 assert.equal(await changes.locator('.patch').isVisible(),false)
 await button('最近会话').tap()
 await menu('Hermes')
 await page.locator('.ext-row').first().tap()
 await checkReports(page)
 assert.equal(await page.locator('.diff-view code.plus').textContent(),'+companion')
 await page.getByLabel('平台消息').fill('草稿 A')
 await button('会话列表').tap()
 await page.locator('.ext-row').nth(1).tap()
 await page.getByLabel('平台消息').fill('草稿 B')
 await quick('codex','编辑器主题')
 await page.locator('.changes summary').waitFor()
 await quick('hermes','hermes 会议 1')
 await page.getByLabel('平台消息').waitFor()
 assert.equal(await page.getByLabel('平台消息').inputValue(),'草稿 A')
 await button('会话列表').tap()
 await menu('Codex')
 await button('最近会话').tap()
 await menu('DeepSeek Harness')
 await page.locator('.ext-row').first().tap()
 await page.getByLabel('平台消息').waitFor()
 assert.equal(await page.locator('.hermes-report').count(),0)
 await quick('hermes','hermes 会议 2')
 await page.getByLabel('平台消息').waitFor()
 assert.equal(await page.getByLabel('平台消息').inputValue(),'草稿 B')
 assert.deepEqual(writes,[])
 assert.deepEqual(errors,[])
 assert.equal((await page.context().cookies()).filter(c=>c.name.startsWith('__Host-md-')).length,0)
 console.log('PASS two HTTPS origins, three platforms, exact recent target, isolated drafts, no writes, text-only diff')
}finally{await browser.close()}
