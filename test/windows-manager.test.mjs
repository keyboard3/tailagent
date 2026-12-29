import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {scheduledLaunch,checkedRelease,managerLog,awaitTailnet} from '../scripts/windows-manager.mjs'

test('the registered task owns its manager and a handoff does not start another',async t=>{
  const old=process.env.SystemRoot
  process.env.SystemRoot??='C:\\Windows'
  t.after(()=>{if(old===undefined)delete process.env.SystemRoot})
  for(const [stdout,start] of [['scheduled',true],['manual',true],['handoff',false]]){
    assert.equal(await scheduledLaunch('path with spaces',async (exe,args,{env})=>{
      assert.equal(env.TAILAGENT_START_ROOT,'path with spaces')
      assert.equal(env.TAILAGENT_START_PARENT,String(process.ppid))
      assert.equal(env.TAILAGENT_START_NODE,process.execPath)
      return {stdout}
    }),start)
  }
  await assert.rejects(scheduledLaunch('root',async()=>({stdout:'unknown'})))
  await assert.rejects(scheduledLaunch('root',async()=>{throw Error('unavailable')}))
})

test('verify both entry points for a private release and log failures without private values',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'w1-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const log=managerLog(dir)
  const calls=[]
  const origin=async()=>'https://private.ts.net:10443'
  const probe=async(root,options)=>{calls.push(options?.origin||'local');return root==='ok'||!options}
  const check=checkedRelease({remote:true,log,probe,origin})
  assert.equal(await check('ok'),true)
  assert.equal(await check('broken'),false)
  assert.equal(await checkedRelease({remote:false,log,probe,origin})('ok'),true)
  assert.equal(await checkedRelease({remote:true,log,probe,origin:async()=>{throw Error('private')}})('ok'),false)
  assert.deepEqual(calls,['local',await origin(),'local',await origin(),'local','local'])
  const text=await readFile(join(dir,'manager.log'),'utf8')
  assert.doesNotMatch(text,/private/)
  const rows=text.trim().split('\n').map(row=>JSON.parse(row))
  assert.deepEqual(rows.map(r=>r.event),['verified','verification-failed','verified','verification-failed'])
  assert.equal(rows[1].tailscale,false)
})

test('Windows checks the same staged routes locally and through Serve',async()=>{
  const calls=[]
  const check=checkedRelease({remote:true,log(){},origin:async()=>'private',
    async probe(dir,options){calls.push(options);return true}})
  assert.equal(await check('release',{token:'candidate'}),true)
  assert.deepEqual(calls,[{token:'candidate'},{token:'candidate',origin:'private'}])
})

test('wait for VPN startup without spawning a worker or resetting routes',async()=>{
  let attempts=0
  const options={log(){},cancel:()=>false,pause:async()=>{},attempts:3,
    async prepare(){if(++attempts<3)throw Error('not ready')}}
  assert.equal(await awaitTailnet(options),true)
  assert.equal(attempts,3)
  assert.equal(await awaitTailnet({...options,cancel:()=>true}),false)
  await assert.rejects(awaitTailnet({...options,prepare:async()=>{throw Error()}}),{code:'TAILNET_NOT_READY'})
})

test('private release probes wait for Serve and reject a superseded worker',async()=>{
  let serving=false
  const route={async ready(){serving=true;return true}}
  let current=route
  const probe=checkedRelease({remote:true,log(){},current:()=>current,origin:async()=>'private',
    async probe(dir,options){return !options||serving}})
  assert.equal(await probe('release'),true)
  current={async ready(){current=route;return true}}
  assert.equal(await probe('release'),false)
})
