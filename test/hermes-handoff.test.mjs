import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPlatforms} from '../src/platforms.mjs'

const path='/platforms/hermes',principal='a'.repeat(43),text='  原文\n'
const target='b'.repeat(64)
async function setup(options={}){
  const calls=[]
  let next=0,exit
  const platforms=createPlatforms({
    home:'.tmp',workspace:'.tmp',discover:async()=>({hermes:{desktop:{}}}),
    makeClient({onExit}){
      exit=onExit
      return {start:async()=>({protocolVersion:1}),close:async()=>{},async request(method,params){
        calls.push([method,params])
        if(method==='catalog')return {rows:[]}
        if(method==='handoffTarget')return options.destination?.()??{target,profile:'default'}
        if(method==='new')return options.create?.()??{sessionId:'native-'+(++next),revision:1}
        if(method==='send')return options.submit?.(params,exit)??{sessionId:params.sid,revision:2,submittedAdmission:'internal',messages:[{role:'user',text}]}
        throw new Error('Unexpected method')
      }}
    }})
  const direct={local:true,authorize:async()=>options.authorize?.()}
  const post=(body,who=principal,access=direct,url=path)=>platforms.request(url,body,who,undefined,access)
  const {epoch}=await post({action:'connect'})
  const prepare=()=>post({action:'handoffPrepare',epoch})
  const send=(ticket,extra={})=>post({action:'handoffSend',epoch,ticket,text,...extra})
  calls.length=0
  return {post,epoch,prepare,send,calls}
}

test('separate one-use tickets, exact text and RPC parameters, public receipt and destination check',async()=>{
  const {prepare,send,calls,post,epoch}=await setup()
  const first=await prepare(),second=await prepare()
  assert.deepEqual(Object.keys(first).sort(),['destination','profile','ticket'])
  assert.equal(first.profile,'default')
  assert.match(first.destination,/^[\w-]{43}$/)
  assert.notEqual(first.ticket,second.ticket)
  const result=await send(first.ticket)
  assert.match(result.id,/^[\w-]{43}$/)
  assert.deepEqual(result,{status:'accepted',id:result.id})
  assert.deepEqual(await send(first.ticket),{status:'unknown'})
  assert.deepEqual(calls,[...Array(3).fill(['handoffTarget',{}]),['new',{handoffTarget:target}],
    ['handoffTarget',{}],['send',{sid:'native-1',text,revision:1,handoffTarget:target}]])
  const locate={action:'handoffLocate',epoch,destination:first.destination,id:result.id}
  assert.deepEqual(await post(locate),{matched:true})
  for(const extra of [{id:principal},{destination:principal},{text}])await assert.rejects(post({...locate,...extra}))
  assert.notEqual((await send(second.ticket,{text:'😀'.repeat(30000)})).id,result.id)
})

test('reject proxy, mismatched loopback owner, wrong route, epoch and non-text inputs before gateway calls',async()=>{
  const {post,epoch,prepare,send,calls}=await setup()
  const body={action:'handoffPrepare',epoch}
  for(const who of ['local','x'.repeat(43)])await assert.rejects(post(body,who))
  for(const access of [{proxy:true,authorize:async()=>{}},{}])await assert.rejects(post(body,principal,access))
  await assert.rejects(post(body,principal,undefined,path+'/'+principal))
  await assert.rejects(post({...body,cwd:'/'}))
  await assert.rejects(post({...body,epoch:'stale'}))
  assert.deepEqual(calls,[])
  const {ticket}=await prepare()
  for(const extra of [{files:[]},{history:[]},{projectKey:principal},{confirm:true},{settings:{}},{anything:null},
    ...[' ',null,42,'😀'.repeat(30001),'  /command','\n !exec','text @file'].map(text=>({text}))])
    await assert.rejects(send(ticket,extra),{statusCode:400})
  assert.equal(calls.length,1)
})

test('target drift either before creation or after creation prevents submission',async()=>{
  for(const limit of [1,2]){
    let lookups=0
    const {prepare,send,calls}=await setup({destination:()=>++lookups>limit?{target:'c'.repeat(64),profile:'default'}:undefined})
    const result=await send((await prepare()).ticket)
    assert.equal(result.status,'rejected')
    assert.equal(calls.filter(([method])=>method==='new').length,limit-1)
    assert.ok(!calls.some(([method])=>method==='send'))
  }
})

test('owner revocation after creation blocks sending and receipt access',async()=>{
  let revoked=false
  const {prepare,send,calls}=await setup({create(){revoked=true},authorize(){if(revoked)throw new Error('revoked')}})
  await assert.rejects(send((await prepare()).ticket))
  assert.equal(calls.at(-1)[0],'new')
})

test('ambiguous sends preserve only public ID, including on bridge exit, and never retry',async()=>{
  for(const submit of [({sid})=>({sessionId:sid,owned:true,admission:'not-proof'}),
    ({sid})=>({sessionId:sid,submittedAdmission:'token',unconfirmed:true}),
    (_,exit)=>{exit();throw new Error(text)}]){
    const {prepare,send,calls}=await setup({submit})
    const {ticket}=await prepare()
    const result=await send(ticket)
    assert.match(result.id,/^[\w-]{43}$/)
    assert.deepEqual(result,{status:'unknown',id:result.id})
    await send(ticket).catch(()=>{})
    assert.equal(calls.filter(([method])=>method==='send').length,1)
    assert.equal(calls.filter(([method])=>method==='new').length,1)
  }
})

test('explicit refusals do not count as submissions',async()=>{
  for(const refusal of [{conflict:true},{refusal:'permission_denied'}]){
    const {prepare,send}=await setup({submit:()=>refusal})
    assert.equal((await send((await prepare()).ticket)).status,'rejected')
  }
})

test('old tickets cannot create a session after eviction, expiry or reconnection',async t=>{
  const {prepare,send,post,epoch,calls}=await setup()
  const first=await prepare()
  for(let i=0;i<32;i++)await prepare()
  await send(first.ticket)
  const last=await prepare(),now=Date.now()
  t.mock.method(Date,'now',()=>now+300001)
  await send(last.ticket)
  const fresh=await prepare()
  await post({action:'disconnect',epoch})
  const next=await post({action:'connect'})
  await send(fresh.ticket,{epoch:next.epoch})
  assert.ok(!calls.some(([method])=>method==='new'))
})

test('concurrent confirmation cannot repeat creation or submission',async()=>{
  const {prepare,send,calls}=await setup()
  const {ticket}=await prepare()
  const responses=await Promise.allSettled([send(ticket),send(ticket)])
  assert.equal(responses.filter(response=>response.value?.status==='accepted').length,1)
  for(const method of ['new','send'])assert.equal(calls.filter(([name])=>name===method).length,1)
})

test('unsupported gateway or ACP fallback cannot issue a ticket',async()=>{
  for(const destination of [()=>({}),()=>({target,profile:'/private/path'})]){
    const {prepare}=await setup({destination})
    await assert.rejects(prepare(),{statusCode:503})
  }
  const platforms=createPlatforms({home:'.tmp',workspace:'.tmp',discover:async()=>({hermes:{}}),
    makeClient:()=>({start:async()=>({protocolVersion:1})})})
  const {epoch}=await platforms.request(path,{action:'connect'},principal)
  await assert.rejects(platforms.request(path,{action:'handoffPrepare',epoch},principal,undefined,
    {authorize:async()=>{}}),{statusCode:403})
})
