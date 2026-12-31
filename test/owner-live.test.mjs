import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {randomUUID} from 'node:crypto'
import {createOwnerLive} from '../src/owner-live.mjs'
import {createOwnerSession} from '../src/owner-session.mjs'
import {publicTurn} from '../src/gateway.mjs'

class Response extends EventEmitter {
  frames=[]
  writeHead(status,headers){assert.equal(status,200);assert.match(headers['Cache-Control'],/no-store/)}
  write(line){this.frames.push(JSON.parse(line))}
  end(){this.writableEnded=true;this.emit('close')}
}
const start={threadId:'a',turnId:'t',item:{type:'agentMessage',id:'i',phase:'commentary'}}
const delta={threadId:'a',turnId:'t',itemId:'i',delta:'你好🌱'}
test('live text is scoped to visible agent items and offsets survive reconnect',()=>{
  const live=createOwnerLive(),a=new Response(),b=new Response(),c=new Response()
  live.listen('a',a);live.listen('b',b)
  live.event('item/started',start)
  live.event('item/reasoning/textDelta',delta)
  live.event('item/agentMessage/delta',{...delta,turnId:'wrong'})
  live.event('item/agentMessage/delta',{...delta,itemId:'wrong'})
  live.event('item/agentMessage/delta',delta)
  live.event('item/agentMessage/delta',{...delta,delta:'继续'})
  assert.deepEqual(a.frames.map(f=>f.offset),[undefined,0,4])
  assert.equal(a.frames[1].kind,'progress')
  assert.equal(b.frames.length,1)
  a.end()
  live.listen('a',c)
  assert.equal(c.frames[1].text,'你好🌱继续')
  live.event('item/completed',start)
  live.event('item/agentMessage/delta',delta)
  assert.equal(c.frames.at(-1).type,'sync')
  assert.equal(a.frames.length,3)
  live.dispose()
  assert.ok(c.writableEnded&&b.writableEnded)
})
test('protected streams discard frames when the authorization queue overflows',async()=>{
  const live=createOwnerLive(),res=new Response()
  const gate=Promise.withResolvers()
  live.listen('a',res,()=>gate.promise,{verifyBatches:true})
  live.event('item/started',start)
  live.event('item/agentMessage/delta',delta)
  await Promise.resolve()
  for(let i=0;i<4;i++){
    live.event('item/started',start)
    live.event('item/agentMessage/delta',{...delta,delta:'x'.repeat(300000)})
  }
  assert.equal(res.writableEnded,true)
  gate.resolve()
  await Promise.resolve()
  assert.deepEqual(res.frames,[{type:'ready'}])
  live.dispose()
})
test('tools, hidden text, async cards and private control payloads never become live text',()=>{
  for(const patch of [{type:'reasoning'},{type:'commandExecution'},{moderation:{moderated:true}},{delivery:'async'},{phase:'hidden'}]){
    const live=createOwnerLive(),res=new Response()
    live.listen('a',res)
    live.event('item/started',{...start,item:{...start.item,...patch}})
    live.event('item/agentMessage/delta',delta)
    assert.ok(res.frames.every(f=>f.type==='ready'||f.type==='activity'))
    assert.ok(res.frames.every(f=>!('text' in f)))
    live.dispose()
  }
  const live=createOwnerLive(),res=new Response()
  live.listen('a',res)
  live.event('item/started',start)
  for(const text of ['<hea','rtbeat>','never'])live.event('item/agentMessage/delta',{...delta,delta:text})
  assert.equal(res.frames.length,1)
  live.dispose()
})
test('request cards check ownership, current turn, answers and allowed free text',async()=>{
  const id=randomUUID(),account={sessionId:'s',accountId:'a',userId:'u'},turnId=randomUUID()
  const client={pid:3,alive:true,request:async m=>{
    if(m==='thread/read')return {thread:{id,status:{type:'active'}}}
    if(m==='thread/queue/list'||m==='thread/turns/list')return {data:[]}
    assert.fail(m)
  }}
  const session=createOwnerSession({client,account,lookup:async()=>[{id}],verify:async()=>account,host:{owners:async()=>[3]}})
  session.loaded.add(id)
  const res=new Response()
  await assert.rejects(session.listen(randomUUID(),res,async()=>{}))
  await assert.rejects(session.listen(id,res,async()=>{throw Error('expired')}))
  assert.equal(res.frames.length,0)
  await session.listen(id,res,async()=>{})
  session.event('turn/started',{threadId:id,turn:{id:turnId}})
  for(const [choices,decision] of [[['accept','cancel'],'cancel'],[undefined,'accept'],[['acceptForSession','decline'],'acceptForSession']]){
    const approval=session.onRequest('item/commandExecution/requestApproval',{threadId:id,turnId,cwd:'project',command:'node -v',availableDecisions:choices})
    const [card]=(await session.detail(id)).requests
    const payload={action:'answer',turnId,requestId:card.id,accept:true}
    if(decision!=='acceptForSession')await assert.rejects(session.action(id,{...payload,forSession:true}))
    else await assert.rejects(session.action(id,payload))
    await session.action(id,{...payload,accept:decision!=='cancel',...(decision==='acceptForSession'?{forSession:true}:{})})
    assert.deepEqual(await approval,{decision})
    await assert.rejects(session.action(id,payload))
  }
  const method='item/tool/requestUserInput'
  const choice={id:'first',question:'第一题',options:[{label:'A'}]}
  const params={threadId:id,turnId,questions:[choice,{...choice,id:'second',isOther:true}]}
  assert.throws(()=>session.onRequest(method,{...params,questions:[{...choice,isSecret:true}]}))
  const result=session.onRequest(method,params)
  const [request]=(await session.detail(id)).requests
  assert.equal(request.questions[1].other,true)
  const data={action:'answer',requestId:request.id,turnId,answers:{first:'B',second:'其他'}}
  await assert.rejects(session.action(id,data))
  data.answers.first='A'
  await assert.rejects(session.action(id,{...data,turnId:randomUUID()}))
  await session.action(id,data)
  assert.deepEqual(JSON.parse(JSON.stringify(await result)),{answers:{first:{answers:['A']},second:{answers:['其他']}}})
  await assert.rejects(session.action(id,data))
  session.dispose()
  assert.ok(res.writableEnded)
})
test('completed edits refresh only the matching live thread and expose a bounded history preview', async()=>{
  const id=randomUUID(),turnId=randomUUID(),account={userId:'u',accountId:'a',sessionId:'s'}
  const item={id:'edit',type:'fileChange',status:'completed',changes:[{path:'app.js',kind:{type:'update'},diff:'-before\n+after'}]}
  const client={alive:true,request:async method=>{
    if(method==='thread/read')return {thread:{id,status:{type:'active'}}}
    if(method==='thread/turns/list')return {data:[{id:turnId,status:'inProgress',items:[item]}]}
    if(method==='thread/queue/list')return {data:[]}
    assert.fail(method)
  }}
  const session=createOwnerSession({client,account,verify:async()=>account,lookup:async()=>[{id}],host:{}})
  const res=new Response()
  session.loaded.add(id)
  session.active.set(id,turnId)
  await session.listen(id,res,async()=>{})
  session.event('item/completed',{threadId:id,turnId:'other',item})
  assert.equal(res.frames.length,1)
  session.event('item/completed',{threadId:id,turnId,item})
  assert.equal(res.frames.at(-1).type,'sync')
  assert.ok(!JSON.stringify(res.frames).includes('before'))
  assert.equal((await session.detail(id)).turns[0].edits.files[0].text,'-before\n+after')
  session.dispose()
})
test('partial answers stay visible in snapshots',async()=>{
  const turn=await publicTurn({id:'t',status:'inProgress',items:[{...start.item,phase:'partial_answer',text:'部分'}]})
  assert.equal(turn.items[0].kind,'answer')
})
test('activity is aggregated per turn, redacted, deduplicated and replayable',()=>{
  const live=createOwnerLive(),res=new Response(),other=new Response()
  live.listen('a',res);live.listen('b',other)
  const item={id:'sensitive-id',type:'commandExecution',command:'sensitive-command',output:'sensitive-output'}
  const event=(verb,patch)=>live.event('item/'+verb,{threadId:'a',turnId:'t',item:{...item,...patch}})
  event('started');event('started')
  event('started',{id:'r',type:'reasoning',summary:['sensitive-reasoning']})
  assert.equal(res.frames.at(-1).thinking,true)
  event('completed',{id:'r',type:'reasoning'})
  assert.equal(res.frames.at(-1).thinking,false)
  event('started',{id:'second',type:'webSearch'})
  event('completed',{status:'failed'})
  event('started')
  const reconnect=new Response()
  live.listen('a',reconnect)
  const view=reconnect.frames.at(-1)
  assert.deepEqual([view.total,view.running,view.failed],[2,1,1])
  assert.ok(!JSON.stringify(res.frames).includes('sensitive'))
  assert.equal(other.frames.length,1)
  event('completed',{id:'second',type:'webSearch',moderation:{moderated:true}})
  assert.equal(res.frames.at(-1).total,1)
  live.event('turn/completed',{threadId:'a',turn:{id:'t',status:'completed'}})
  const after=new Response()
  live.listen('a',after)
  assert.deepEqual(after.frames,[{type:'ready'}])
  live.dispose()
})
