import assert from 'node:assert/strict'
import {resolve,join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createPlatforms} from '../src/platforms.mjs'
import {createPlatforms as createCompanionPlatforms} from '../platform-companion/src/platforms.mjs'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'

const browser=await chromium.launch({channel:'chrome'})
const workspace=await mkdtemp(join(tmpdir(),'acp-ui-'))
// Real stdio transport. Omit optional tool metadata and use opaque IDs.
const agent=String.raw`
const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}))
let prompt
function ask(id){
  send({id,method:'session/request_permission',params:{sessionId:'s',toolCall:{title:'dsh_app_build'},
    options:[{kind:'reject_once',optionId:'deny'},{kind:'allow_once',optionId:'opaque-allow'}]}})
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,result}=JSON.parse(line)
  if(method==='initialize')send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{list:{}}}}})
  if(method==='session/list')send({id,result:{sessions:[{cwd:'/root/workspace',sessionId:'s',title:'测试审批'}]}})
  if(method==='session/load')send({id,result:{}})
  if(method==='session/prompt'){prompt=id;ask('first')}
  if(id==='first'&&result?.outcome?.outcome==='cancelled')ask('second')
  if(id==='second'&&result?.outcome?.outcome==='selected'&&result.outcome.optionId==='opaque-allow'){
    send({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'审批回包正确'}}}})
    send({id:prompt,result:{stopReason:'end_turn'}})
  }
})`
const origin='https://fixture.invalid'
try{
  for(const companion of [true,false])for(const mobile of [true,false]){
    const asset=createWebAssets({dist:resolve(companion?'platform-companion/dist':process.argv[2]||'dist')})
    const name=companion?'deepseek':'dshphone'
    const platforms=(companion?createCompanionPlatforms:createPlatforms)({workspace,home:workspace,
      discover:async()=>({[name]:{executable:process.execPath,acpArgs:['-e',agent]}})})
    const call=(path,data)=>platforms.request(path,data,'test')
    const {scope}=await call('/platforms')
    const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1280,height:850}},serviceWorkers:'block'})
    page.setDefaultTimeout(5000)
    const answers=[]
    await page.addInitScript(({scope,name})=>localStorage.setItem('tailagent:active:'+scope,name),{scope,name})
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      assert.equal(url.origin,origin)
      if(!path.startsWith('/api/'))return route.fulfill(await asset(path))
      const reply=json=>route.fulfill({json})
      if(path.endsWith('/status'))return reply({mode:'phone',generation:'one',platforms:true,
        paired:true,trusted:true,workspace:true,scope,host:'Windows'})
      if(!path.includes('/platforms'))return reply({threads:[],models:[],limits:[]})
      const data=req.postDataJSON()
      if(data?.action==='permission')answers.push(data)
      return reply(await call(path.slice(path.indexOf('/platforms')),data??undefined))
    })
    await page.goto(origin)
    await page.locator('.ext-row').first().click()
    const input=page.getByLabel('平台消息')
    await input.fill('测试审批')
    await page.getByRole('button',{name:'发送',exact:true}).click()
    for(const name of ['拒绝','仅允许本次']){
      await page.getByText('dsh_app_build',{exact:true}).waitFor()
      await page.getByRole('button',{name,exact:true}).click()
      await page.waitForFunction(()=>!document.querySelector('.tool-permission button:disabled'))
    }
    await page.locator('.tool-permission').waitFor({state:'detached'})
    await page.getByText('审批回包正确',{exact:true}).waitFor()
    assert.deepEqual(answers.map(a=>a.allow),[false,true])
    assert.notEqual(answers[0].requestId,answers[1].requestId)
    await page.close()
    await platforms.close()
    console.log(name,mobile?'mobile OK':'desktop OK')
  }
}finally{await browser.close();await rm(workspace,{recursive:true,force:true,maxRetries:2}).catch(()=>{})}
