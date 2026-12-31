import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createOwnerSession} from '../src/owner-session.mjs'

test('owner grants only the displayed permissions for the active turn',async t=>{
  const id=randomUUID(),turnId=randomUUID(),cwd=process.cwd()
  const directory=join(tmpdir(),'owner-permission-'+randomUUID())
  const account={userId:'u',sessionId:'s',accountId:'a'}
  const client={alive:true,pid:7,async request(method){
    if(method==='thread/read')return {thread:{id,status:{type:'active'}}}
    if(method==='thread/turns/list'||method==='thread/queue/list')return {data:[]}
    assert.fail(method)
  }}
  const session=createOwnerSession({account,client,verify:async()=>account,lookup:async()=>[{id,cwd}],
    host:{running:async()=>false,owners:async()=>[7]},directory,legacy:join(directory,'legacy')})
  t.after(()=>session.dispose())
  session.loaded.add(id)
  session.event('turn/started',{threadId:id,turn:{id:turnId}})
  const request=(profile,turn=turnId)=>session.onRequest('item/permissions/requestApproval',{
    threadId:id,turnId:turn,itemId:'item',cwd,reason:'read selected folder',environmentId:'local',permissions:profile})
  const expected={fileSystem:{read:[cwd]}}
  assert.throws(()=>request(expected,'stale'))
  assert.throws(()=>request({device:{all:true}}))
  for(const accept of [true,false]){
    const profile=structuredClone(expected)
    const pending=request(profile)
    profile.network={enabled:true}
    const [view]=(await session.detail(id)).requests
    assert.ok(view.detail.includes(JSON.stringify(expected,null,2)))
    assert.ok(view.detail.includes('local'))
    const answer=fields=>session.action(id,{action:'answer',turnId,requestId:view.id,accept,...fields})
    await assert.rejects(answer({forSession:true}),{statusCode:409})
    await answer({permissions:{network:{enabled:true}},scope:'session'})
    assert.deepEqual(await pending,{permissions:accept?expected:{},scope:'turn'})
    await assert.rejects(answer({}),{statusCode:409})
  }
})
