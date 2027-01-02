import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const principal='a'.repeat(43),target='b'.repeat(64),base='/platforms/hermes'
const direct={authorize:async()=>{}}
for(const dir of ['src','platform-companion/src']){
  const {createPlatforms}=await import('../'+dir+'/platforms.mjs')
  test(dir+' only a fresh direct profile offer permits one sessionless key write',async t=>{
    const root=await mkdtemp(join(tmpdir(),'hermes-provider-'))
    const secret='synthetic-key-only'
    const writes=[]
    let reply={status:'saved',private:secret}
    const api=createPlatforms({home:root,workspace:root,discover:async()=>({hermes:{desktop:{}}}),
      makeClient:()=>({start:async()=>({protocolVersion:1}),close:async()=>{},
        async request(method,args){
          if(method==='catalog')return {rows:[]}
          if(method==='providerList')return {target,profile:'default',providers:[
            {id:'deepseek',name:'DeepSeek',kind:'key',configured:false,writable:true,raw:secret},
            {id:'login',name:'Login',kind:'login',configured:true,writable:true}]}
          if(method==='providerSave'){
            writes.push(args)
            if(!reply)throw Error(secret)
            return reply
          }
          throw Error(method)
        }})})
    t.after(async()=>{await api.close();await rm(root,{recursive:true,force:true})})
    const call=(body,access=direct,actor=principal,path=base)=>api.request(path,body,actor,undefined,access)
    const {epoch}=await call({action:'connect'})
    const list={action:'providerList',epoch}
    const offer=await call(list)
    assert.ok(offer.ticket)
    assert.equal(offer.providers[1].writable,false)
    assert.ok(!JSON.stringify(offer).includes(secret)&&!JSON.stringify(offer).includes(target))
    const save={action:'providerSave',epoch,id:'deepseek',secret,ticket:offer.ticket}
    for(const body of [list,save]){
      await assert.rejects(call(body,{...direct,proxy:true}))
      await assert.rejects(call(body,{}))
      await assert.rejects(call(body,direct,'local'))
      await assert.rejects(call(body,direct,'x'.repeat(43)))
      await assert.rejects(call(body,direct,principal,base+'/'+principal))
      await assert.rejects(call({...body,epoch:'old'}))
      await assert.rejects(call({...body,profile:'another'}))
    }
    for(const invalid of ['line\nbreak','a b c','${TEST}','a'.repeat(2049)])await assert.rejects(call({...save,secret:invalid}))
    assert.equal((await call({...save,id:'login'})).status,'rejected')
    assert.equal(writes.length,0)
    assert.deepEqual(await call(save),{status:'saved'})
    assert.equal((await call(save)).status,'rejected')
    assert.deepEqual(writes,[{target,id:'deepseek',secret}])
    save.ticket=(await call(list)).ticket
    const denied=async()=>{throw Error('revoked')}
    await assert.rejects(call(save,{authorize:denied}))
    assert.equal((await call(save)).status,'rejected')
    assert.equal(writes.length,1)
    save.ticket=(await call(list)).ticket
    let n=0
    assert.deepEqual(await call(save,{authorize:async()=>{if(++n>1)await denied()}}),{status:'unknown'})
    reply=null
    save.ticket=(await call(list)).ticket
    assert.deepEqual(await call(save),{status:'unknown'})
    assert.equal((await call(save)).status,'rejected')
    assert.equal(writes.length,3)
    reply={status:'rejected',reason:'managed'}
    save.ticket=(await call(list)).ticket
    assert.deepEqual(await call(save),reply)
    const expired=(await call(list)).ticket
    const now=Date.now()
    const clock=t.mock.method(Date,'now',()=>now+300_001)
    try{
      assert.equal((await call({...save,ticket:expired})).status,'rejected')
      const fresh=await call(list)
      const newer=await call(list)
      assert.equal((await call({...save,ticket:fresh.ticket})).status,'rejected')
      const changed={authorize:async()=>clock.mock.mockImplementation(()=>now+600_002)}
      assert.equal((await call({...save,ticket:newer.ticket},changed)).status,'rejected')
      assert.equal(writes.length,4)
    }finally{clock.mock.restore()}
  })
}
