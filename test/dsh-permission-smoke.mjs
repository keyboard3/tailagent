import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const browser=await chromium.launch({channel:'chrome'})
const asset=createWebAssets({dist:resolve(process.argv[2]||'dist')})
const scope='s'.repeat(43)
const origin='https://fixture.invalid'
try{
  for(const mobile of [true,false]){
    const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1280,height:850}},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    const row={id:'a'.repeat(43),project:'workspace',title:'测试审批',running:true}
    const view={...row,revision:1,runId:'run',messages:[],tools:0,phase:'等待工具审批'}
    const answers=[]
    await page.addInitScript(scope=>localStorage.setItem('tailagent:active:'+scope,'dshphone'),scope)
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      assert.equal(url.origin,origin)
      if(!path.startsWith('/api/'))return route.fulfill(await asset(path))
      const reply=json=>route.fulfill({json})
      if(path.endsWith('/status'))return reply({mode:'phone',generation:'one',platforms:true,
        paired:true,trusted:true,workspace:true,scope,host:'Windows'})
      if(path.endsWith('/platforms'))return reply({scope,installed:['dshphone']})
      if(path.endsWith('/dshphone')||path.endsWith('/activity'))return reply({rows:[row],epoch:'connection'})
      if(!path.includes('/dshphone/'))return reply({threads:[],models:[],limits:[]})
      const data=req.postDataJSON()
      if(data?.action==='open')return reply(view)
      if(data?.action==='permission')answers.push(data)
      return reply({...view,revision:2+answers.length,permission:answers.length<2?
        {id:'request-'+answers.length,title:'dsh_app_build'}:undefined})
    })
    await page.goto(origin)
    await page.locator('.ext-row').first().click()
    for(const name of ['拒绝','仅允许本次']){
      await page.getByText('dsh_app_build',{exact:true}).waitFor()
      await page.getByRole('button',{name,exact:true}).click()
      await page.waitForFunction(()=>!document.querySelector('.tool-permission button:disabled'))
    }
    await page.locator('.tool-permission').waitFor({state:'detached'})
    assert.deepEqual(answers,[false,true].map((allow,i)=>({action:'permission',epoch:'connection',
      runId:'run',requestId:'request-'+i,allow})))
    await page.close()
    console.log(mobile?'mobile OK':'desktop OK')
  }
}finally{await browser.close()}
