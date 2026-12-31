import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {resolve} from 'node:path'

const resetTime='2027-01-07T09:08:33Z'
const usage={status:'SUCCESS',command:{name:'usage',data:{account:'private',groups:[
  {name:'Gemini Models',buckets:[{id:'private',name:'Weekly',remaining_fraction:0,reset_time:resetTime}]}
]}}}
const modelId='gemini-helium-high'
const access={authorize:async()=>{}}
const executable=resolve('.tmp/mock agy')

for(const [platform,base] of [['main','../src'],['companion','../platform-companion/src']]){
  const {createPlatforms}=await import(base+'/platforms.mjs')
  const {updateAcpInfo}=await import(base+'/platform-capabilities.mjs')
  async function fixture(t,name='antigravity',run=async()=>({stdout:JSON.stringify(usage)})){
    await mkdir('.tmp',{recursive:true})
    const workspace=await mkdtemp(resolve('.tmp/agy-query-'))
    const calls=[],rpc=[]
    const configOptions=['model','thought_level'].map(id=>({id,category:id,type:'select',
      currentValue:'low',options:[{value:'low'},{value:'high'}]}))
    const api=createPlatforms({workspace,
      discover:async()=>({antigravity:{executable,env:{HOME:workspace}},antigravitydesktop:{desktop:{executable:'bridge'}},hermes:{}}),
      runAgy:(...args)=>{calls.push(args);return run(...args)},
      makeClient:({onEvent})=>({
        async start(){return {protocolVersion:1}},async close(){},
        async request(method,params){
          rpc.push([method,params])
          if(method==='catalog')return {rows:[{sessionId:'sid',title:'Desktop',project:'Demo',projectKey:'id',running:false,ts:100}]}
          if(method==='open'||method==='send')return {sessionId:'sid',revision:1,running:false,messages:[],
            info:{model:'Gemini Helium (High)',contextUsed:0,contextSize:500,account:'private'}}
          if(method==='session/new'){
            onEvent('session/update',{sessionId:'sid',update:{sessionUpdate:'usage_update',used:0,size:64,cost:'private'}})
            return {sessionId:'sid',configOptions}
          }
          if(method==='session/set_config_option'){
            // The prior result is echoed asynchronously during this RPC on agy 1.6.7.
            onEvent('session/update',{sessionId:'sid',update:{sessionUpdate:'config_option_update',configOptions:structuredClone(configOptions)}})
            configOptions.find(c=>c.id===params.configId).currentValue=params.value
            return {configOptions}
          }
          throw Error(method)
        }
      })
    })
    t.after(async()=>{await api.close();await rm(workspace,{recursive:true,force:true})})
    const call=(data,auth=access,who='device',suffix='')=>api.request('/platforms/'+name+suffix,data,who,undefined,auth)
    const page=await call({action:'connect'})
    return {call,calls,rpc,page,workspace}
  }
  test(platform+' ACP scopes thought_level to agy and keeps usage on selection',async t=>{
    const {call,rpc,page:{epoch}}=await fixture(t)
    let view=await call({epoch,action:'new'})
    assert.deepEqual(view.info,{model:'low',contextUsed:0,contextSize:64})
    for(const action of ['model','effort']){
      assert.equal(view[action+'Value'],'low')
      view=await call({epoch,action,revision:view.revision,value:'high'},access,'device','/'+view.id)
      assert.equal(view[action+'Value'],'high')
      assert.equal(view.info.contextSize,64)
      assert.equal(rpc.at(-1)[1].configId,action==='model'?'model':'thought_level')
    }
    const other={}
    updateAcpInfo(other,{configOptions:[{id:'thought_level',category:'thought_level',type:'select',
      currentValue:'low',options:[{value:'low'}]}]},'hermes')
    assert.equal(other.effortConfig,undefined)
  })
  test(platform+' direct quota rechecks access, deduplicates and projects only public fields',async t=>{
    const {call,calls,page,workspace}=await fixture(t)
    const data={action:'quota',epoch:page.epoch}
    assert.equal(page.capabilities.quota,true)
    assert.equal(page.capabilities.models,undefined)
    assert.equal((await call({action:'connect',reuse:true},{proxy:true})).capabilities.quota,undefined)
    await assert.rejects(call(data,{...access,proxy:true}),{statusCode:403})
    await assert.rejects(call(data,{}),{statusCode:403})
    await assert.rejects(call(data,access,'other'),{statusCode:403})
    await assert.rejects(call({...data,epoch:'old'}),{statusCode:409})
    await assert.rejects(call({...data,executable:'attack'}),{statusCode:400})
    await assert.rejects(call(data,access,'device','/'+'a'.repeat(43)),{statusCode:400})
    assert.equal(calls.length,0)
    const [a,b]=await Promise.all([call(data),call(data)])
    assert.deepEqual(a,b)
    assert.ok(Number.isSafeInteger(a.checkedAt))
    assert.deepEqual(a,{checkedAt:a.checkedAt,groups:[{name:'Gemini Models',buckets:[{name:'Weekly',remainingFraction:0,resetTime}]}]})
    assert.deepEqual(await call(data),a)
    let checks=0
    await assert.rejects(call(data,{authorize:async()=>{if(++checks===2)throw Error('revoked')}}),/revoked/)
    assert.equal(calls.length,1)
    const [[file,args,opts]]=calls
    assert.equal(file,executable)
    assert.deepEqual(args,['usage','--json'])
    assert.equal(opts.shell,false)
    assert.deepEqual(opts.env,{HOME:workspace})
    assert.ok(opts.timeout>0&&opts.timeout<=25000)
  })
  test(platform+' quota rejects bad output and a disconnected session',async t=>{
    for(const stdout of ['private',JSON.stringify(usage).replace('fraction":0','fraction":2')]){
      const {call,page}=await fixture(t,'antigravity',async()=>({stdout}))
      await assert.rejects(call({action:'quota',epoch:page.epoch}),e=>e.statusCode===503&&!e.message.includes('private'))
    }
    const {call,page:{epoch}}=await fixture(t)
    let checks=0
    await assert.rejects(call({action:'quota',epoch},{authorize:async()=>{
      if(++checks===2)await call({action:'disconnect',epoch})
    }}),{statusCode:409})
    const hermes=await fixture(t,'hermes')
    assert.equal(hermes.page.capabilities.quota,undefined)
    await assert.rejects(hermes.call({action:'quota',epoch:hermes.page.epoch}),{statusCode:400})
  })
  if(platform!=='main')continue
  test('desktop lists approved models only on direct requests and validates send against the connection',async t=>{
    const label='Gemini Helium (High)'
    const {call,page,calls,rpc}=await fixture(t,'antigravitydesktop',async(file,args)=>({
      stdout:args[0]==='usage'?JSON.stringify(usage):'Fetching available models...\n'+modelId+'\t'+label+'\n'
    }))
    const {epoch,rows:[{id}]}=page
    assert.equal(page.capabilities.models,true)
    assert.equal(page.capabilities.quota,true)
    const detail=data=>call({...data,epoch},access,'device','/'+id)
    const opened=await detail({action:'open'})
    assert.deepEqual(opened.info,{model:label,contextUsed:0,contextSize:500})
    const send={action:'send',modelId,revision:opened.revision,text:'hello'}
    await assert.rejects(detail(send),{statusCode:400})
    const data={action:'models',epoch}
    await assert.rejects(call(data,{...access,proxy:true}),{statusCode:403})
    assert.deepEqual(await call(data),{models:[{value:modelId,label}]})
    assert.equal((await call({action:'quota',epoch})).groups.length,1)
    assert.deepEqual(calls.map(([file,args])=>[file,args]),[[executable,['models']],[executable,['usage','--json']]])
    await assert.rejects(detail({...send,modelId:'unknown'}),{statusCode:400})
    await detail(send)
    assert.deepEqual(rpc.at(-1),['send',{sid:'sid',text:'hello',revision:1,modelId}])
  })
  test('desktop rejects unsafe model IDs',async t=>{
    const {call,page}=await fixture(t,'antigravitydesktop',async()=>({stdout:'--flag\tGemini\n'}))
    await assert.rejects(call({action:'models',epoch:page.epoch}),{statusCode:503})
  })
}
