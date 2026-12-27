import {chromium} from 'playwright'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'

const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const page=await browser.newPage({viewport:{width:380,height:760},isMobile:true,hasTouch:true})
  page.setDefaultTimeout(7000)
  const origin='https://test.invalid'
  const shell=(await readFile('dist/index.html','utf8')).replace('<html ','<html data-windows ')
  const row={id:'00000000-0000-4000-8000-000000000001',title:'测试会话',project:'demo',updatedAt:1}
  const writes=[]
  await page.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url()),path=url.pathname
    if(url.origin!==origin)return r.abort()
    if(path==='/')return r.fulfill({contentType:'text/html',body:shell})
    if(!path.startsWith('/api/'))return r.fulfill({path:join('dist',path)}).catch(()=>r.abort())
    if(req.method()==='POST')writes.push(req.postDataJSON())
    const reply=json=>r.fulfill({json})
    if(path.endsWith('/status'))return reply({mode:'phone',generation:'test',scope:'s'.repeat(43),workspace:true,
      paired:true,trusted:true,host:'Windows',platforms:true})
    if(path.endsWith('/projects'))return reply({computer:'windows',projects:[{key:'p'.repeat(43),name:'demo',source:row.id,parent:'local'}]})
    if(path.endsWith('/platforms'))return reply({scope:'s'.repeat(43),installed:[]})
    if(path.endsWith('/models'))return reply({models:[]})
    if(path.endsWith('/threads'))return reply(req.method()==='POST'?{state:'accepted',threadId:row.id}:{threads:writes.length?[row]:[]})
    if(path.endsWith('/live'))return r.fulfill({status:404})
    if(path.endsWith(row.id))return reply({computer:true,settings:{},turns:[],activeId:'turn',
      requests:writes.length===1?[{kind:'approval',computer:true,title:'允许这一次电脑操作？',id:'req',detail:'Windows 计算器 · 按键 7'}]:[]})
    return reply({})
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  await page.goto(origin)
  await button('新建会话').tap()
  const toggle=page.getByRole('switch',{name:'电脑操作'})
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  await toggle.tap()
  await page.getByLabel('新会话草稿').fill('测试')
  await button('创建并发送').tap()
  await page.getByText('Windows 计算器 · 按键 7',{exact:true}).waitFor()
  assert.equal(writes.length,1)
  assert.equal(writes[0].computer,true)
  await button('批准').tap()
  await button('取消').tap()
  assert.equal(writes.length,1)
  await button('批准').tap()
  await button('确认发送').tap()
  await page.getByText('允许这一次电脑操作？').waitFor({state:'hidden'})
  assert.equal(writes.length,2)
  assert.equal(writes[1].action,'answer')
  assert.equal(writes[1].accept,true)
  console.log('PASS mobile opt-in and exact one-step approval')
}finally{await browser.close()}
