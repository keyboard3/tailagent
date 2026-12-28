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
  const peer={name:'Test PC',id:'z'.repeat(43),os:'Windows',online:true,shared:true,disabled:false}
  const prefix='/api/owner/via/'+peer.id+'/shared'
  const id=randomUUID(),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    const send=json=>route.fulfill({json})
    if(url.origin!=='https://mac.example.ts.net:10443')return route.abort()
    if(!path.startsWith('/api/'))return route.fulfill(await assets(path))
    if(path==='/api/owner/devices')return send({autoShared:true,devices:[peer]})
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
      if(target==='/threads')return send({threads:[{id,title,project:'demo',updatedAt:1750000000}]})
      if(target==='/threads/'+id)return send({requests:[],settings:{},turns:[{id:'turn',status:'completed',items:[{id:'answer',kind:'answer',text:title+'正文'}]}]})
      if(['/models','/account','/projects'].includes(target))return send({models:[],projects:[],limits:[]})
    }
    errors.push(path)
    return route.fulfill({status:403,json:{}})
  })
  await page.goto('https://mac.example.ts.net:10443/')
  const btn=name=>page.getByRole('button',{name,exact:true}).first()
  try{
    await btn('全部设备').click()
    const list=page.getByRole('navigation',{name:'全部设备会话'})
    await list.getByText('本机测试',{exact:true}).waitFor()
    await list.getByText('远端测试',{exact:true}).click()
    await page.getByText('远端测试正文',{exact:true}).first().waitFor()
    await btn('Mac · 本机').click()
    await btn('设备管理').click()
    await page.getByRole('dialog').getByRole('button',{name:/禁用/}).click()
    await page.getByRole('dialog').getByRole('button',{name:/恢复|启用/}).click()
    await btn('关闭设备管理').click()
    await btn('Test PC').click()
    await page.getByText('远端测试正文',{exact:true}).first().waitFor()
    assert.deepEqual(errors,[])
    console.log('Shared device navigation passed')
  }catch(e){console.log(errors,(await page.locator('body').innerText()).slice(0,500));throw e}
}finally{await browser.close()}
