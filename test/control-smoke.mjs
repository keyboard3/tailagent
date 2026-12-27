import assert from 'node:assert/strict'
import {ownerControl,calculator} from '../src/owner-control.mjs'
import {isolatedBrowser} from '../src/control-browser.mjs'

const page='<input aria-label="Search"><button onclick="document.body.textContent=document.querySelector(\'input\').value">Show</button>'
const seen=[]
const driver=ownerControl(process.platform,{open:(url,signal)=>isolatedBrowser(url,signal,async route=>{
  seen.push(route.request().url())
  await route.fulfill({contentType:'text/html',body:page})
})})
driver.enabled.add('t')
let seq=0
async function run(name,args){
  const step=driver.plan({threadId:'t',turnId:'r',callId:String(++seq),tool:'mobidesk_'+name,arguments:args})
  const reply=await step.run(true,async()=>{})
  assert.equal(reply.success,true,name)
  return reply.contentItems[0].text
}
try{
  assert.match(await run('open',{url:'https://isolated.example.test/'}),/Search/)
  await run('fill',{role:'textbox',name:'Search',text:'MobiDesk verified'})
  assert.match(await run('click',{role:'button',name:'Show'}),/MobiDesk verified/)
  assert.match(await run('read',{}),/MobiDesk verified/)
  assert.ok(seen.length&&seen.every(url=>new URL(url).origin==='https://isolated.example.test'))
  console.log('PASS clean browser, open / read / fill / click / read-back on a synthetic document')
}finally{driver.dispose()}
if(process.platform==='win32'){
  await calculator('read',new AbortController().signal,true)
  console.log('PASS Windows UI Automation read / invoke / read-back on an isolated WPF window')
}
