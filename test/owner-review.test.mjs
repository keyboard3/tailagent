import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createOwnerSession} from '../src/owner-session.mjs'

async function reviewFixture(t){
  const id=randomUUID(),cwd=process.cwd()
  const account={userId:'u',sessionId:'s',accountId:'a'}
  const directory=await mkdtemp(join(tmpdir(),'relay-owner-review-'))
  const turns=[]
  const submissions=[]
  const sessions=[]
  let identity=account
  const status=()=>({type:turns[0]?.status==='inProgress'?'active':'idle'})
  const client={alive:true,pid:7,async request(method,p){
    assert.equal(p.threadId,id)
    if(method==='thread/read')return {thread:{id,status:status()}}
    if(method==='thread/turns/list'){
      const page=turns.slice(0,p.limit)
      return {data:p.itemsView==='summary'?page.map(({id,status})=>({id,status})):page}
    }
    if(method==='thread/queue/list')return {data:[]}
    if(method==='turn/start'){
      submissions.push(p)
      const turn={id:randomUUID(),status:'inProgress',items:[{
        id:randomUUID(),type:'userMessage',clientId:p.clientUserMessageId,content:p.input,
      }]}
      turns.unshift(turn)
      if(client.loseReceipt)throw Object.assign(Error('lost'),{dispatched:true})
      return {turn}
    }
    assert.fail(method)
  }}
  function open(current=account){
    identity=current
    const session=createOwnerSession({client,account:current,verify:async()=>identity,
      lookup:async()=>[{id,cwd,status:status()}],host:{running:async()=>false,owners:async()=>[7]},
      directory,legacy:join(directory,'legacy')})
    session.loaded.add(id)
    sessions.push(session)
    return session
  }
  const session=open()
  t.after(async()=>{
    for(const session of sessions)session.dispose()
    await rm(directory,{recursive:true,force:true})
  })

  const send=(fields={},current=session)=>current.action(id,{action:'send',text:'Prepare the change',
    clientId:randomUUID(),expectedTurnId:turns[0]?.id??null,...fields})
  const accept=(turnId,current=session)=>current.action(id,{action:'review',decision:'accept',expectedTurnId:turnId})
  const detail=(current=session)=>current.detail(id)
  const summary=async(current=session)=>(await current.list()).threads.find(row=>row.id===id)
  function finish(status='completed',current=session){
    const turn=turns[0]
    assert.equal(turn.status,'inProgress')
    const reply={type:'agentMessage',id:randomUUID(),phase:'final_answer',text:'The change is ready to review.'}
    turn.items.push(reply)
    current.event('item/completed',{threadId:id,turnId:turn.id,item:reply})
    turn.status=status
    current.event('turn/completed',{threadId:id,turn})
    return {turnId:turn.id,itemId:reply.id}
  }
  return {id,session,submissions,send,accept,detail,summary,finish,open,turns,client}
}

test('only a matching user-message echo restores a review after a lost send receipt',async t=>{
  const {send,open,summary,client,turns,submissions}=await reviewFixture(t)
  client.loseReceipt=true
  await assert.rejects(send({review:true}),{uncertain:true})
  const head=turns[0]
  head.status='completed'
  head.items.push({type:'agentMessage',phase:'final_answer',text:'ready',id:randomUUID()})
  const key=head.items[0].clientId
  head.items[0].clientId=randomUUID()
  const restored=open()
  assert.notEqual((await summary(restored)).reviewPending,true)
  head.items[0].clientId=key
  assert.equal((await summary(restored)).reviewPending,true)
  assert.equal(submissions.length,1)
})

test('reading a result without a visible final reply cannot approve it',async t=>{
  const {send,finish,turns,summary,detail,accept,open}=await reviewFixture(t)
  await send({review:true})
  const {turnId}=finish()
  turns[0].items.at(-1).phase='partial_answer'
  const restored=open()
  assert.notEqual((await summary(restored)).reviewPending,true)
  assert.equal((await detail(restored)).review.state,'incomplete')
  await assert.rejects(accept(turnId,restored),{statusCode:409})
})

test('review tracks a Web turn, survives a read receipt and clears the review badge when accepted',async t=>{
  const {id,session,send,accept,detail,summary,finish}=await reviewFixture(t)
  const started=await send({review:true})
  assert.equal(started.state,'accepted')
  assert.equal((await detail()).review.state,'tracking')
  assert.notEqual((await summary()).reviewPending,true)
  await assert.rejects(accept(started.turnId),{statusCode:409})

  const reply=finish()
  assert.equal(reply.turnId,started.turnId)
  assert.deepEqual((await detail()).review,{turnId:reply.turnId,state:'pending',replyId:reply.itemId,checks:[]})
  assert.equal((await summary()).reviewPending,true)
  assert.deepEqual(await session.markRead(id,reply),{cleared:true})
  assert.equal((await summary()).reviewPending,true)
  assert.equal((await detail()).review.state,'pending')

  assert.deepEqual(await accept(reply.turnId),{state:'confirmed'})
  assert.equal((await detail()).review.state,'accepted')
  assert.notEqual((await summary()).reviewPending,true)
  await assert.rejects(send({reviewOf:reply.turnId}),{statusCode:409})
})

test('review feedback starts a new tracked turn in the same thread and rejects stale feedback',async t=>{
  const {id,submissions,send,accept,detail,summary,finish}=await reviewFixture(t)
  await send({review:true})
  const first=finish()
  const feedback='Keep the heading and revise the summary.'
  const next=await send({reviewOf:first.turnId,expectedTurnId:first.turnId,text:feedback})
  assert.equal(next.state,'accepted')
  assert.notEqual(next.turnId,first.turnId)
  assert.equal(submissions[1].threadId,id)
  assert.equal(submissions[1].input[0].text,feedback)
  assert.equal((await detail()).review.state,'tracking')
  assert.notEqual((await summary()).reviewPending,true)

  const second=finish()
  assert.equal(second.turnId,next.turnId)
  assert.equal((await detail()).review.state,'pending')
  await assert.rejects(accept(first.turnId),{statusCode:409})
  await assert.rejects(send({reviewOf:first.turnId,expectedTurnId:first.turnId,text:feedback}),{statusCode:409})
  assert.equal(submissions.length,2)
  assert.equal((await detail()).review.turnId,second.turnId)
})

for(const status of ['failed','interrupted']){
  test(`a ${status} turn cannot be accepted, even if it emitted a final reply`,async t=>{
    const {send,accept,summary,finish}=await reviewFixture(t)
    await send({review:true})
    const {turnId}=finish(status)
    assert.notEqual((await summary()).reviewPending,true)
    await assert.rejects(accept(turnId),{statusCode:409})
  })
}

test('a rebuilt Web session restores reviews only for the original account',async t=>{
  const {session,send,accept,detail,summary,finish,open}=await reviewFixture(t)
  await send({review:true})
  const {turnId}=finish()
  assert.equal((await detail()).review.state,'pending')

  const other=open({userId:'other-user',sessionId:'other-session',accountId:'other-account'})
  await assert.rejects(detail(session),{statusCode:409})
  assert.equal((await detail(other)).review,undefined)
  assert.notEqual((await summary(other)).reviewPending,true)
  await assert.rejects(accept(turnId,other),{statusCode:409})

  const restored=open()
  assert.equal((await summary(restored)).reviewPending,true)
  assert.equal((await detail(restored)).review.turnId,turnId)
  assert.deepEqual(await accept(turnId,restored),{state:'confirmed'})
  assert.equal((await detail(open())).review.state,'accepted')
})
