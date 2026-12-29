import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fixture} from './platform-fixture.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {discoverPlatforms} from '../src/platform-discovery.mjs'

async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'tailagent-platforms-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const db=fixture(dir)
  const call=(path,data)=>db.platforms.request('/platforms'+path,data,'desktop')
  return {...db,call}
}
test('discovery checks only known local launchers and returns working macOS candidate',async()=>{
  for(const platform of ['win32','darwin']){
    const found=await discoverPlatforms({platform,home:tmpdir(),env:{PATH:'/unknown'},available:async f=>!f.includes('deepseek')&&!f.includes('DeepSeek')&&!f.endsWith('dsh')})
    assert.deepEqual(Object.keys(found),['hermes'])
    assert.ok(!found.hermes.executable.includes('unknown'))
  }
})
test('platform calls require a local or verified identity and current generation',async t=>{
  const {platforms}=await setup(t)
  const owner=createOwnerMode({platforms})
  await assert.rejects(owner.request('/platforms',undefined,{}),{statusCode:403})
  const ctx={local:true}
  const state=await owner.request('/status',undefined,ctx)
  assert.ok(state.platforms)
  await assert.rejects(owner.request('/platforms/hermes',{action:'connect'},ctx),{statusCode:409})
  ctx.generation=state.generation
  assert.deepEqual((await owner.request('/platforms',undefined,ctx)).installed,['hermes','deepseek'])
  await owner.close()
})
test('ACP replay, opaque session ownership, no user supplied paths or silent permission grants',async t=>{
  const {call,platforms,events,pending}=await setup(t)
  const a=await call('/hermes',{action:'connect'}),b=await call('/deepseek',{action:'connect'})
  const aa='/hermes/'+a.rows[0].id,bb='/deepseek/'+b.rows[0].id
  assert.notEqual(a.rows[0].id,b.rows[0].id)
  await assert.rejects(call('/hermes/'+b.rows[0].id,{action:'open',epoch:a.epoch}),{statusCode:404})
  await assert.rejects(platforms.request('/platforms/hermes',{action:'connect'},'elsewhere'),{statusCode:403})
  const h=await call(aa,{action:'open',epoch:a.epoch,cwd:'NOT_ALLOWED'})
  const d=await call(bb,{action:'open',epoch:b.epoch})
  assert.equal(h.messages[0].role,'user')
  assert.equal(d.partial,true)
  assert.deepEqual(events.map(e=>e.method),['session/list','session/list','session/load','session/resume'])
  assert.ok(!JSON.stringify(events).includes('NOT_ALLOWED'))
  const body={action:'send',epoch:b.epoch,text:'test',revision:d.revision}
  const started=await call(bb,body)
  assert.ok(started.running)
  assert.equal(started.tools,1)
  assert.ok(!JSON.stringify(started).includes('private'))
  assert.ok(platforms.busy())
  await assert.rejects(platforms.close())
  await assert.rejects(call(bb,body))
  await assert.rejects(call(bb,{action:'cancel',epoch:b.epoch,runId:'old'}))
  const p=pending.get('deepseek')
  assert.deepEqual(p.onRequest('session/request_permission',{sessionId:'same-id'}),{outcome:{outcome:'cancelled'}})
  await call(bb,{action:'cancel',epoch:b.epoch,runId:started.runId})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await call(bb)).stop,'cancelled')
  assert.equal((await call(aa)).messages.length,2)
  await assert.rejects(call(bb,body))
  assert.equal(events.filter(e=>e.method==='session/prompt').length,1)
  assert.equal(platforms.busy(),false)
  await platforms.close()
})
