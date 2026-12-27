import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {mkdir} from 'node:fs/promises'
const origin=process.env.COMPANION_ORIGIN
if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:10444$/.test(origin))throw Error('Bad host')
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
 await mkdir('.tmp',{recursive:true})
 const page=await browser.newPage({viewport:{width:390,height:820},isMobile:true,hasTouch:true,locale:'zh-CN'})
 const errors=[]
 page.on('pageerror',()=>errors.push('UI'))
 const btn=name=>page.getByRole('button',{name,exact:true})
 page.setDefaultTimeout(18000)
 await page.goto(origin+'/#platforms')
 await page.locator('button[aria-label="Hermes"]:enabled').waitFor()
 for(const name of ['Codex','Hermes','DeepSeek Harness']){
   assert.ok(await btn(name).isVisible() && await btn(name).isEnabled())
 }
 await page.screenshot({path:'.tmp/private-chooser.png'})
 console.log('Enabled on Serve via HTTPS: Codex, Hermes, DeepSeek Harness')
 for(const width of [320,390,430]){
   await page.setViewportSize({width,height:820})
   assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
 }
 await page.setViewportSize({width:390,height:820})
 for(const [name,platform] of [['Hermes','hermes'],['DeepSeek Harness','deepseek']]){
   const pending=page.waitForResponse(res=>res.url()===origin+'/api/platforms/'+platform && res.request().method()==='POST',{timeout:70000})
   await btn(name).click()
   const res=await pending
   console.log(name,'catalog HTTP',res.status())
   if(!res.ok()){process.exitCode=1;break}
   const data=await res.json()
   assert.equal(Array.isArray(data.rows),true)
   console.log(name,'catalog valid; history support:',data.replay)
   await page.locator('.external-side > .ext-new:enabled').waitFor()
   await btn('切换平台').click()
   await btn('全部平台').click()
 }
 assert.deepEqual(errors,[])
 console.log('Mobile navigation checked. No conversation opened, created or sent.')
}finally{await browser.close()}
