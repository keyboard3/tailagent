import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {createRemoteGrants} from '../src/remote-grants.mjs'

test('node revocation covers both addresses across restarts and excludes unrelated devices',async t=>{
  await mkdir('.tmp',{recursive:true})
  const directory=await mkdtemp('.tmp/remote-node-')
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const state={BackendState:'Running',Self:{ID:'mac',Online:true,UserID:1,TailscaleIPs:['100.64.0.1']},Peer:{
    phone:{ID:'phone',UserID:1,TailscaleIPs:['100.64.0.2','fd7a::2']},
    other:{ID:'other',UserID:2,TailscaleIPs:['100.64.0.3']},
    tagged:{ID:'tagged',Tags:['tag:example'],UserID:1,TailscaleIPs:['100.64.0.4']}
  }}
  const open=()=>createRemoteGrants({directory,read:async()=>state})
  const grants=open()
  assert.equal((await grants.list()).length,2)
  for(const ip of [undefined,'100.64.0.3','100.64.0.4','100.64.0.1,100.64.0.2']){
    await assert.rejects(grants.check(ip),{statusCode:403})
  }
  const {id}=await grants.check('100.64.0.2')
  assert.equal((await grants.check('100.64.0.1')).self,true)
  assert.equal((await grants.check('100.64.0.2')).self,false)
  await grants.set(id,true)
  await assert.rejects(open().check('fd7a::2'),{statusCode:403})
  assert.notEqual((await grants.check('100.64.0.1')).id,id)
  await grants.set(id,false)
  assert.equal((await grants.check('fd7a::2')).id,id)
})
