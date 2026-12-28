import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {ownerRecovery} from '../src/owner-recovery.mjs'
import {accountKey} from '../src/owner-session.mjs'

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'owner-restore-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const file=join(root,'state.json'),id=randomUUID(),key='a'.repeat(43)
  const f={file,id,key,account:{userId:'user',accountId:'account',sessionId:'login'},
    principal:key,running:false,instance:'original',saved:[],closed:0,launches:0}
  const store=ownerRecovery({file,device:'host',platformKey:async()=>f.principal})
  function start(currentAccountOnly){
    const owner=createOwnerMode({
      currentAccountOnly,
      recovery:store,
      host:{platform:'win32',writersReleased:async()=>true,inspect:async()=>({running:f.running,executable:'app',instance:f.instance})},
      gateway:{ownerThreadDesktop(){throw Error('no automatic open')}},
      verify:async()=>f.account,
      makeClient:()=>({alive:true,async start(){f.launches++},async close(){this.alive=false;f.closed++}}),
      makeSession:({remember,currentAccountOnly})=>({
        currentAccountOnly,
        active:new Map(),loaded:new Set(),dispose(){},async list(){f.onList?.();return {threads:[]}},
        async restoreDesktop(ids,present){f.restored={ids,present};f.saved=ids},
        desktopIds:()=>f.saved,async action(thread){f.saved=[thread];remember(f.saved)},
        async canRelease(options){f.preserve=options?.preserveDesktop===true}
      }),
      platforms:{busy:()=>false,close:async()=>{}}
    })
    const ctx={local:false,principal:{key,recheck:async()=>true},setTicket(value){this.token=value}}
    const status=()=>owner.request('/status',undefined,ctx)
    const post=async(path,data={})=>{
      ctx.generation=(await status()).generation
      return owner.request(path,{generation:ctx.generation,...data},ctx)
    }
    return {owner,status,post,ctx}
  }
  return Object.assign(f,{start,store})
}

test('Windows restart preserves Web ownership and desktop markers without carrying tickets or re-opening tasks',async t=>{
  const f=await fixture(t)
  const a=f.start()
  assert.equal(await a.owner.restore(),false)
  await a.post('/claim')
  await a.post('/take')
  const prior=await a.status()
  assert.equal(prior.currentAccountOnly,false)
  await a.post('/threads/'+f.id,{action:'desktop'})
  assert.ok(!(await readFile(f.file,'utf8')).includes(a.ctx.token))
  await a.owner.close({maintenance:true})
  assert.equal(f.preserve,true)
  f.running=true
  const b=f.start(true)
  const boot=b.owner.restore()
  assert.equal((await b.status()).restoring,true)
  assert.equal(await boot,true)
  assert.deepEqual(f.restored,{ids:[f.id],present:true})
  const next=await b.status()
  assert.equal(next.mode,'phone')
  assert.equal(next.currentAccountOnly,true)
  assert.equal(next.scope,prior.scope)
  assert.notEqual(next.generation,prior.generation)
  assert.equal(next.workspace,true)
  assert.equal(next.paired,false)
  assert.equal(await b.owner.restore(),false)
  await assert.rejects(b.owner.request('/threads',undefined,a.ctx),{statusCode:409})
  await b.post('/release')
  assert.equal(f.preserve,false)
  assert.equal(await f.store.read(),undefined)
  assert.equal(await f.start().owner.restore(),false)
})

test('restore rejects changed account, device, principal, instance or damaged markers',async t=>{
  for(const scenario of ['account','principal','host','instance','multiple','damaged']){
    const f=await fixture(t)
    f.store.save(accountKey(f.account),f.key,[f.id])
    if(scenario==='account')f.account={...f.account,sessionId:'new-login'}
    if(scenario==='principal')f.principal='b'.repeat(43)
    if(scenario==='host')ownerRecovery({file:f.file,device:'other'}).save(accountKey(f.account),f.key,[])
    if(scenario==='damaged')await writeFile(f.file,'{')
    if(scenario==='instance'){f.running=true;f.onList=()=>{f.instance='changed'}}
    if(scenario==='multiple'){f.running=true;f.instance=null}
    const a=f.start()
    assert.equal(await a.owner.restore(),false)
    assert.equal((await a.status()).mode,'desktop')
    assert.equal(f.closed,f.launches)
    assert.equal(await f.store.read(),undefined)
  }
})

test('local recovery with no desktop starts one verified Web owner, without a ticket',async t=>{
  const f=await fixture(t)
  f.store.save(accountKey(f.account),undefined,[])
  const a=f.start()
  assert.equal(await a.owner.restore(),true)
  assert.equal(f.launches,1)
  assert.equal((await a.owner.request('/status',undefined,{local:true})).workspace,true)
  assert.equal((await a.owner.request('/status',undefined,{})).workspace,false)
  assert.deepEqual(f.restored,{ids:[],present:false})
})
