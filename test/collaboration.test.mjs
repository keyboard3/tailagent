import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createCollaboration,macTools,repoIdentity} from '../src/collaboration.mjs'
import {macResult,parseMacReport} from '../src/mac-report.mjs'
const report={environment:'macOS mock',steps:'read CSS',evidence:'static inspection',unverified:'Safari',outcome:'inconclusive'}
test('Mac verification gates and receipt reconciliation',async()=>{
  assert.equal(repoIdentity('git@github.com:a/b.git'),repoIdentity('https://github.com/a/b'))
  for(const mode of ['dirty','reject','lost','failed','missing','wrong-turn','expired','drift','cancel','refused','renewed','old-mac','different-repo','different-head']){
    const active=new Map([['t','u']]),requests=new Map(),key='k'.repeat(43)
    const rev={repo:key,head:'f'.repeat(40),clean:true}
    const receipt={state:'accepted',turnId:randomUUID(),threadId:randomUUID()}
    let posts=0,reads=0,time=0,stops=0,checks=0
    const team=createCollaboration({active,requests,refresh(){},authorize:async()=>{},inspect:async()=>rev,now:()=>time,sleep:async()=>{time+=2000}})
    team.bind('t','extension',{browser:key,async route(path,body){
      if(path==='/devices')return {devices:[{name:'Mac',os:'Mac',id:key,role:'control',online:true}]}
      const p=path.slice(48)
      if(p==='/status')return {mode:'phone',delegated:true,role:'control',scope:'s',generation:'g'}
      if(p==='/projects')return {projects:[{name:'extension',key}]}
      if(p==='/verification/'+key){
        checks++
        if(mode==='renewed'&&checks===2)throw Object.assign(Error(),{statusCode:403})
        return {...rev,reportVersion:mode==='old-mac'?undefined:1,clean:mode!=='dirty'&&!(mode==='drift'&&posts),
          ...(mode==='different-head'&&{head:'b'.repeat(40)}),...(mode==='different-repo'&&{repo:'b'.repeat(43)})}
      }
      if(p==='/threads'){posts++;if(mode==='cancel')team.end('t','u');throw Error('lost')}
      if(p.startsWith('/creations/'))return mode==='refused'?{state:'rejected'}:receipt
      if(p==='/threads/'+receipt.threadId&&body?.action==='interrupt'){stops++;return {}}
      if(p.startsWith('/verification-result/')){
        if(mode==='expired')time=900001
        return {...receipt,turnId:mode==='wrong-turn'?randomUUID():receipt.turnId,
          state:!reads++?'running':mode==='failed'?'failed':'completed',report:mode==='missing'?{}:report}
      }
      throw Error(path)
    }})
    const call=(n,args)=>team.call({threadId:'t',turnId:'u',tool:macTools[n].name,arguments:args})
    const worker=JSON.parse((await call(0,{})).contentItems[0].text).workers[0].worker
    const result=call(1,{worker,task:'Safari'})
    await new Promise(r=>setImmediate(r))
    assert.equal(posts,0)
    const blocked=['dirty','old-mac','different-head','different-repo'].includes(mode)
    assert.equal(requests.size,blocked?0:1)
    if(!blocked)requests.values().next().value.resolve({decision:mode==='reject'?'decline':'accept'})
    const answer=await result
    assert.equal(answer.success,mode==='lost')
    if(answer.success){
      assert.deepEqual(JSON.parse(answer.contentItems[0].text).report,report)
      assert.deepEqual(team.view('t',key).report,report)
      assert.equal(team.view('t','other').report,undefined)
    }else assert.equal(team.view('t',key)?.report,undefined)
    assert.equal(posts,blocked||['reject','renewed'].includes(mode)?0:1,mode)
    assert.equal(stops,mode==='cancel'?1:0)
    if(mode==='expired')assert.equal(team.view('t').state,'等待超时')
    if(mode==='refused')assert.equal(team.view('t').state,'未受理')
    assert.equal((await call(1,{worker,task:'retry'})).success,false)
  }
})

test('only the visible final answer for the receipted turn can supply a bounded report',async()=>{
  const receipt={threadId:randomUUID(),turnId:randomUUID()}
  const item={id:randomUUID(),type:'agentMessage',phase:'final_answer',text:JSON.stringify(report)}
  const turn={id:receipt.turnId,status:'completed',items:[item]}
  assert.deepEqual((await macResult(receipt,turn)).report,report)
  for(const bad of [{hidden:true},{restricted:true},{error:{}},{id:randomUUID()},{status:'failed'},
    {items:[{...item,phase:'partial_answer'}]},{items:[{...item,hidden:true}]},{items:[item,item]},
    {items:[{...item,restricted:true}]},{items:[item,{...item,id:randomUUID(),text:'missing'}]}]){
    assert.equal((await macResult(receipt,{...turn,...bad})).report,undefined)
  }
  for(const invalid of [{...report,outcome:'passed'},{...report,evidence:' '},{...report,extra:true},
    {...report,unverified:[]},{...report,environment:'x'.repeat(12000)},{...report,steps:'\u202e'}])
    assert.equal(parseMacReport(JSON.stringify(invalid)),undefined)
})
