import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {createPlatforms} from '../src/platforms.mjs'
import {discoverPlatforms} from '../src/platform-discovery.mjs'

async function scratch(t){
  await mkdir('.tmp',{recursive:true})
  const home=await mkdtemp(resolve('.tmp/agy-gateway-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  return home
}

test('Mac desktop discovery requires the installed sidecar and app, independent of CLI',async t=>{
  const home=await scratch(t)
  const app='/Applications/Antigravity.app/Contents/Resources/bin/language_server'
  const files=new Set([join(home,'.local/bin/agy'),app,'/usr/bin/python3'])
  const discover=(platform='darwin')=>discoverPlatforms({home,platform,available:async file=>files.has(file)})
  assert.equal((await discover()).antigravitydesktop,undefined)
  const dir=join(home,'.gemini/config/sidecars/tailagent-desktop')
  await mkdir(dir,{recursive:true})
  await writeFile(join(dir,'sidecar.json'),'{}')
  const {antigravity,antigravitydesktop:{desktop}}=await discover()
  assert.equal(antigravity.executable,join(home,'.local/bin/agy'))
  assert.equal(desktop.executable,'/usr/bin/python3')
  assert.deepEqual(desktop.acpArgs,['-I','-B',resolve('src/agy_client.py')])
  assert.equal(desktop.env.HOME,home)
  assert.equal((await discover('win32')).antigravitydesktop,undefined)
  files.delete(app)
  assert.equal((await discover()).antigravitydesktop,undefined)
})

const base='/platforms/antigravitydesktop'
const sid='private-session-id'
const rev=2**51
async function fixture(t,send,offline=false){
  const workspace=await scratch(t)
  const calls=[]
  const state={sessionId:sid,revision:rev,running:false,messages:[{role:'assistant',text:'hello',raw:sid}],
    admission:sid,owned:true,permission:{id:sid},modelOptions:[sid],attachments:true}
  const api=createPlatforms({workspace,discover:async()=>({antigravitydesktop:{desktop:{executable:'bridge'}}}),
    makeClient:({executable})=>{
      calls.push(executable)
      return {start:async()=>({protocolVersion:1}),close:async()=>{},
        async request(method,params){
          calls.push(method)
          if(method==='catalog'){
            if(offline)throw Error('offline')
            return {rows:[{sessionId:sid,title:'Demo',project:'Example',projectKey:sid,running:false,ts:100}]}
          }
          assert.equal(params.sid,sid)
          if(method==='send')return send(params,state)
          if(method==='read'&&params.revision===state.revision)return {unchanged:true,sessionId:sid}
          assert.ok(['read','open'].includes(method))
          return state
        }}
    }})
  t.after(()=>api.close())
  const call=(path,data,proxy=false)=>api.request(base+path,data,'device',undefined,{proxy,authorize:async()=>{}})
  return {call,calls,state}
}

test('offline desktop presents a reconnect error without ACP fallback',async t=>{
  const {call,calls}=await fixture(t,null,true)
  await assert.rejects(call('',{action:'connect'}),/Antigravity.*重新连接/)
  assert.deepEqual(calls,['bridge','catalog'])
})

test('opaque desktop ids, proxy reads, strict actions, current revision only',async t=>{
  const {call,calls}=await fixture(t,(params,state)=>{
    assert.deepEqual(params,{sid,revision:rev,text:'hello'})
    return {...state,revision:rev-1,running:true}
  })
  const page=await call('',{action:'connect'})
  const {epoch,rows:[{id}]}=page
  assert.equal(id.length,43)
  assert.ok(!JSON.stringify(page).includes(sid))
  assert.deepEqual(page.capabilities,{transport:'gateway',send:true,projects:false,create:false,account:false})
  const path='/'+id
  assert.equal((await call('',{action:'connect',reuse:true},true)).capabilities.send,false)
  const detail=await call(path,{action:'open',epoch},true)
  assert.ok(!JSON.stringify(detail).includes(sid))
  assert.deepEqual(detail.messages,[{role:'answer',text:'hello'}])
  assert.equal(detail.attachments,undefined)
  assert.deepEqual(await call(path+'/'+rev),{unchanged:true})
  const body={epoch,action:'send',text:'hello',revision:rev}
  await assert.rejects(call(path,body,true),{statusCode:403})
  for(const action of ['cancel','model','effort','permission','older','new','create','browse','add','read'])
    await assert.rejects(call(action==='new'?'':path,{...body,action}))
  for(const fields of [{files:[]},{projectKey:'test'},{epoch:'stale'},{revision:1}])
    await assert.rejects(call(path,{...body,...fields}))
  const sent=await call(path,body)
  assert.equal(sent.running,true)
  assert.equal(sent.runId,undefined)
  await assert.rejects(call(path,body))
  await assert.rejects(call(path,{...body,revision:rev-1}))
  assert.deepEqual(calls,['bridge','catalog','open','read','send'])
})

test('ambiguous send cannot replay the same snapshot even on reconnect',async t=>{
  const {call,calls}=await fixture(t,()=>{throw Error('lost reply')})
  const {epoch,rows:[{id}]}=await call('',{action:'connect'})
  const path='/'+id
  const body={epoch,action:'send',text:'hello',revision:rev}
  await call(path,{epoch,action:'open'})
  await assert.rejects(call(path,body),/不会自动重试/)
  await assert.rejects(call(path,body))
  await call('',{epoch,action:'disconnect'})
  const next=await call('',{action:'connect'})
  assert.equal((await call(path,{epoch:next.epoch,action:'open'})).stop,'unknown')
  await assert.rejects(call(path,{...body,epoch:next.epoch}))
  assert.equal(calls.filter(m=>m==='send').length,1)
})

test('sidecar rejects an externally changed revision and a new open is required',async t=>{
  const {call,calls}=await fixture(t,()=>({conflict:true}))
  const {epoch,rows:[{id}]}=await call('',{action:'connect'})
  const path='/'+id
  const body={epoch,action:'send',text:'draft',revision:rev}
  await call(path,{epoch,action:'open'})
  await assert.rejects(call(path,body),/未受理/)
  await assert.rejects(call(path,body),/重新打开/)
  assert.equal(calls.filter(m=>m==='send').length,1)
})
