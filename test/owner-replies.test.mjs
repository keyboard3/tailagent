import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,realpath,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createOwnerSession} from '../src/owner-session.mjs'

const answer=(id,fields={})=>({id,type:'agentMessage',phase:'final_answer',text:'private body',...fields})

async function fixture(t){
  const cwd=await mkdtemp(join(await realpath(tmpdir()),'relay-replies-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const id=randomUUID(),other=randomUUID()
  const account={userId:'u',sessionId:'s',accountId:'a'}
  const rows=[id,other].map(id=>({id,cwd,ephemeral:false,parentThreadId:null,status:{type:'idle'}}))
  const state={account,rows,historyReads:0}
  const client={alive:true,pid:7,async request(method,p){
    if(method==='thread/read')return {thread:{id:p.threadId,status:{type:'idle'}}}
    if(method==='thread/queue/list')return {data:[]}
    if(method==='thread/turns/list'){
      state.historyReads++
      if(state.page)return state.page(p)
      return {data:[{id:'old',status:'completed',items:[answer('history')]}]}
    }
    if(method==='thread/start'){
      const thread={...rows[0],id:randomUUID(),turns:[]}
      rows.push(thread)
      return {thread}
    }
    if(method==='turn/start'){
      state.beforeAck?.(p.threadId)
      return {turn:{id:'sent'}}
    }
    assert.fail(method)
  }}
  const options={client,account,verify:async()=>state.account,lookup:async()=>state.rows,
    host:{running:async()=>false,owners:async()=>[7]},directory:join(cwd,'store'),legacy:join(cwd,'legacy')}
  const session=createOwnerSession(options)
  t.after(()=>session.dispose())
  session.loaded.add(id)
  const start=turnId=>session.event('turn/started',{threadId:id,turn:{id:turnId}})
  const item=(turnId,item)=>session.event('item/completed',{threadId:id,turnId,item})
  const finish=(turnId,items=[],status='completed')=>session.event('turn/completed',{threadId:id,turn:{id:turnId,items,status}})
  const row=async()=>(await session.list()).threads[0]
  return {id,other,state,session,options,start,item,finish,row}
}

test('only live replies are shared, and only an exact authorized read clears one',async t=>{
  const {id,other,state,session,options,start,item,finish,row}=await fixture(t)
  assert.ok(!('unreadReply' in await session.detail(id)))
  assert.equal(session.activityRevision,0)
  start('one')
  start('one')
  item('one',answer('a'))
  assert.equal(session.activityRevision,1)
  assert.equal((await row()).running,true)
  assert.ok(!('unreadReply' in await row()))
  finish('one')
  const reply={turnId:'one',itemId:'a'}
  const {threads}=await session.list()
  assert.deepEqual(threads.map(r=>r.id),[id,other])
  assert.ok(!('running' in threads[0]))
  assert.deepEqual(threads[0].unreadReply,reply)
  assert.ok(!('unreadReply' in threads[1]))
  assert.deepEqual((await session.detail(id)).unreadReply,reply)
  assert.equal(state.historyReads,2)
  assert.equal(session.activityRevision,2)
  assert.deepEqual(await session.markRead(other,reply),{cleared:false})
  assert.deepEqual(await session.markRead(id,{...reply,itemId:'wrong'}),{cleared:false})
  state.account={...state.account,userId:'changed'}
  await assert.rejects(session.markRead(id,reply))
  state.account=options.account
  state.rows=[{id:other}]
  await assert.rejects(session.markRead(id,reply),{statusCode:404})
  state.rows=[{id},{id:other}]
  assert.deepEqual((await row()).unreadReply,reply)
  assert.deepEqual(await Promise.all([session.markRead(id,reply),session.markRead(id,reply)]),[{cleared:true},{cleared:false}])
  assert.equal(session.activityRevision,3)
  assert.ok(!('unreadReply' in await row()))
  assert.ok(!('unreadReply' in await session.detail(id)))
  start('two')
  finish('two',[answer('b')])
  const fresh=createOwnerSession(options)
  t.after(()=>fresh.dispose())
  assert.ok(!('unreadReply' in (await fresh.list()).threads[0]))
  session.dispose()
  assert.ok(!('unreadReply' in await row()))
})

test('stale events and reads cannot overwrite a newer reply or reopen a completed turn',async t=>{
  const {id,session,start,item,finish,row}=await fixture(t)
  finish('orphan',[answer('x')])
  start('one')
  finish('one',[answer('a')])
  start('two')
  start('one')
  item('one',answer('stale'))
  finish('one',[answer('stale')])
  item('two',answer('b'))
  assert.deepEqual((await row()).unreadReply,{turnId:'one',itemId:'a'})
  finish('two')
  assert.deepEqual(await session.markRead(id,{turnId:'one',itemId:'a'}),{cleared:false})
  assert.deepEqual((await row()).unreadReply,{turnId:'two',itemId:'b'})
  await session.markRead(id,{turnId:'two',itemId:'b'})
  start('two')
  finish('two',[answer('b')])
  assert.equal(session.activityRevision,5)
  assert.ok(!('unreadReply' in await row()))
})

test('only completed visible final answers qualify in either event payload',async t=>{
  const {start,item,finish,row,state}=await fixture(t)
  const excluded=[
    {phase:'commentary'},{phase:'partial_answer'},{text:' '},{hidden:true},{restricted:true},
    {moderation:{moderated:true}},{moderation:{display:{mode:'hide'}}},{status:'inProgress'},
    ...['DONT_NOTIFY','NOTIFY'].map(decision=>({text:'<heartbeat><automation_id>a</automation_id>'+
      '<decision>'+decision+'</decision><message>check</message></heartbeat>'}))
  ]
  for(const fields of excluded){
    const turnId=randomUUID(),msg=answer('x',fields)
    start(turnId)
    item(turnId,msg)
    finish(turnId)
    start(turnId+'b')
    finish(turnId+'b',[msg])
    assert.ok(!('unreadReply' in await row()))
  }
  for(const status of ['failed','interrupted']){
    start(status)
    item(status,answer('x'))
    finish(status,[answer('x')],status)
  }
  start('hidden')
  item('hidden',answer('x'))
  finish('hidden',[answer('x',{moderation:{moderated:true}})])
  assert.ok(!('unreadReply' in await row()))
  assert.equal(state.historyReads,0)
})

test('first send registers a running turn and an early terminal event wins over the RPC response',async t=>{
  for(const early of [false,true]){
    const {session,state}=await fixture(t)
    const {projects}=await session.projects()
    if(early)state.beforeAck=threadId=>{
      session.event('turn/started',{threadId,turn:{id:'sent'}})
      session.event('turn/completed',{threadId,turn:{id:'sent',status:'completed',items:[answer('a')]}})
    }
    const result=await session.create({clientId:randomUUID(),projectKey:projects[0].key,text:'hello'})
    assert.equal(result.state,'accepted')
    const thread=(await session.list()).threads.find(r=>r.id===result.threadId)
    assert.equal(session.activityRevision,early?2:1)
    if(early)assert.deepEqual(thread.unreadReply,{turnId:'sent',itemId:'a'})
    else assert.equal(thread.running,true)
  }
})

test('sending to an existing thread registers a turn before its start notification',async t=>{
  const {session,id,row,start,item,finish}=await fixture(t)
  const result=await session.action(id,{action:'send',clientId:randomUUID(),expectedTurnId:'old',text:'hello'})
  assert.equal(result.turnId,'sent')
  assert.equal((await row()).running,true)
  item('sent',answer('a'))
  start('sent')
  finish('sent')
  assert.equal(session.activityRevision,2)
  assert.deepEqual((await row()).unreadReply,{turnId:'sent',itemId:'a'})
})

test('shared detail reaches the unread turn across failed turns without extending private history',async t=>{
  const {id,session,state,start,finish}=await fixture(t)
  const target={id:'target',status:'completed',items:[answer('a')]}
  start(target.id)
  finish(target.id,target.items)
  const newer=Array.from({length:13},(_,index)=>({
    id:'n'+index,status:index%2?'failed':'interrupted',items:[]
  }))
  for(const turn of newer){
    start(turn.id)
    finish(turn.id,[],turn.status)
  }
  newer.reverse()
  const first=newer.slice(0,12)
  state.page=({cursor,limit})=>{
    assert.equal(limit,12)
    if(!cursor)return {data:first,nextCursor:'more'}
    assert.equal(cursor,'more')
    return {data:[newer[11],newer[12],target,{...target,id:'older'}],nextCursor:'unused'}
  }
  const list=await session.list()
  const detail=await session.detail(id)
  assert.equal(list.activityRevision,28)
  assert.equal(detail.activityRevision,28)
  assert.deepEqual(detail.unreadReply,{turnId:'target',itemId:'a'})
  assert.deepEqual(detail.turns.map(t=>t.id),['target',...newer.map(t=>t.id).reverse()])
  assert.equal(state.historyReads,2)
  const privateList=await session.list(false)
  const privateDetail=await session.detail(id,false)
  assert.ok(!('activityRevision' in privateList))
  assert.ok(!('unreadReply' in privateList.threads[0]))
  assert.ok(!('activityRevision' in privateDetail))
  assert.ok(!('unreadReply' in privateDetail))
  assert.equal(privateDetail.turns.length,12)
  assert.equal(state.historyReads,3)
  await session.markRead(id,detail.unreadReply)
  assert.equal((await session.detail(id)).activityRevision,29)
  assert.equal(state.historyReads,4)
})

test('a newly completed reply missing from the first page does not trigger a history scan',async t=>{
  const {id,session,state,start,finish}=await fixture(t)
  start('new')
  finish('new',[answer('a')])
  const data=Array.from({length:12},(_,i)=>({id:'old'+i,status:'failed',items:[]}))
  state.page=()=>({data,nextCursor:'old'})
  const detail=await session.detail(id)
  assert.equal(state.historyReads,1)
  assert.equal(detail.unreadReply.turnId,'new')
})

test('unread history scans stop at five pages or a repeated cursor',async t=>{
  const {id,session,state,start,finish}=await fixture(t)
  start('target')
  finish('target',[answer('a')])
  const data=Array.from({length:12},(_,i)=>({id:'n'+i,status:'failed',items:[]}))
  for(const turn of data){
    start(turn.id)
    finish(turn.id,[],turn.status)
  }
  state.page=()=>({data,nextCursor:String(state.historyReads)})
  assert.equal((await session.detail(id)).turns.length,12)
  assert.equal(state.historyReads,5)
  state.page=()=>({data,nextCursor:'repeat'})
  assert.equal((await session.detail(id)).turns.length,12)
  assert.equal(state.historyReads,7)
})
