// Production bundle, isolated HTTP handler, no real queue writes.
import { chromium,devices } from 'playwright'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { mobileServer } from '../src/http.mjs'

await mkdir('.tmp',{recursive:true})
const records=await mkdtemp('.tmp/upload-ui-')
const threads=['A','B'].map(label=>({id:randomUUID(),title:'测试'+label,project:'test',updatedAt:1}))
const id=threads[0].id
const turns=[{id:'one',status:'completed',items:[{id:'msg',kind:'answer',text:'就绪'}]}]
const submissions=[]
const server=mobileServer({
  replies:async()=>({now:Date.now(),replies:[]}),
  list:async()=>({threads,nextCursor:null}),
  projects:async()=>({projects:[]}),
  history:async target=>({turns:target===id?turns:turns.slice(0,1),writable:true,reason:'',nextCursor:null}),
  send:async(target,{clientId,text,files})=>{
    submissions.push({target,clientId,text,files})
    if(submissions.length===1) throw Object.assign(new Error('附件被拒绝'),{statusCode:415})
    turns.push({id:clientId,status:'completed',items:[{kind:'user',id:clientId,clientId,text,files:files.map(f=>f.name)}]})
    return {state:'accepted'}
  }
},{records,interval:100})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try{
 browser=await chromium.launch({channel:'chrome'})
 const p=await browser.newPage({...devices['Pixel 7'],deviceScaleFactor:1})
 p.setDefaultTimeout(6000)
 const issues=[]
 p.on('pageerror',e=>issues.push(e.message))
 p.on('console',m=>{if(m.text().includes('Content Security Policy'))issues.push(m.text().slice(0,140))})
 await p.goto('http://127.0.0.1:'+server.address().port)
 await p.locator('.thread-button').filter({hasText:'测试A'}).first().tap()
 const add=p.getByRole('button',{name:'添加附件',exact:true})
 const chips=p.locator('.composer-attachment')
 const camera=p.locator('input[capture]')
 const button=p.locator('.send-button')
 const input=p.locator('.composer textarea')
 const menu=async(name,files)=>{
   await add.tap()
   const [chooser]=await Promise.all([p.waitForEvent('filechooser'),p.getByText(name,{exact:true}).tap()])
   await chooser.setFiles(files)
 }
 const doc={name:'数据.txt',mimeType:'text/plain',buffer:Buffer.from('text secret')}
 const pic={name:'照片.png',mimeType:'image/png',buffer:await readFile('web/public/icon-180.png')}
 await add.waitFor()
 assert.equal(await camera.getAttribute('capture'),'environment')
 await menu('从相册选择',[pic,{...pic,name:'相册.png'}])
 await chips.nth(1).waitFor()
 await menu('选择文件',doc)
 await chips.nth(2).waitFor()
 await p.getByRole('button',{name:'移除 相册.png'}).tap()
 assert.equal(await chips.count(),2)
 await input.evaluate((el,img)=>{
   const clipboardData=new DataTransfer()
   clipboardData.items.add(new File([Uint8Array.from(atob(img),c=>c.charCodeAt(0))],'paste.png',{type:'image/png'}))
   el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
 },pic.buffer.toString('base64'))
 await chips.nth(2).waitFor()
 for(const width of [320,390,740]){
   await p.setViewportSize({width,height:720})
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   if(width===390)await p.screenshot({path:'.tmp/upload-smoke.png'})
 }
 await p.setViewportSize({width:390,height:780})
 const switchTo=async title=>{
   await p.locator('.conversation-header .mobile-menu').tap()
   await p.getByRole('dialog').locator('.thread-button').filter({hasText:title}).tap()
 }
 await switchTo('测试B')
 await chips.first().waitFor({state:'detached'})
 await switchTo('测试A')
 await chips.nth(2).waitFor()
 await button.tap()
 await p.getByText('附件被拒绝',{exact:false}).first().waitFor()
 assert.equal(await chips.count(),3)
 await p.getByRole('button',{name:'重试发送'}).tap()
 await p.locator('.sent-file').first().waitFor()
 await chips.first().waitFor({state:'detached'})
 assert.equal(submissions.length,2)
 assert.notEqual(submissions[0].clientId,submissions[1].clientId)
 assert.equal(submissions[1].target,id)
 assert.equal(submissions[1].text,'')
 assert.equal(submissions[1].files.length,3)
 assert.equal(await submissions[1].files.find(x=>x.name===doc.name).text(),'text secret')
 assert.deepEqual(issues,[])
 console.log('upload smoke passed')
}finally{
 await browser?.close()
 server.closeAllConnections()
 server.close()
 await rm(records,{recursive:true,force:true})
}
