import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {createPlatforms} from '../src/platforms.mjs'

test('desktop live snapshots replace answers, filter metadata, and keep desktop send guards',async t=>{
  await mkdir('.tmp',{recursive:true})
  const workspace=await mkdtemp('.tmp/agy-e-')
  t.after(()=>rm(workspace,{recursive:true,force:true}))
  const state={sessionId:'private',running:false,revision:99,messages:[],live:true,
    info:{model:'MODEL_PLACEHOLDER_M99',contextUsed:200,contextSize:500,secret:'private'}}
  let sends=0
  const api=createPlatforms({workspace,discover:async()=>({antigravitydesktop:{desktop:{}}}),
    makeClient:()=>({start:async()=>({protocolVersion:1}),close:async()=>{},
      async request(method,params){
        if(method==='catalog')return {rows:[{sessionId:state.sessionId,running:false,title:'测试'}]}
        if(method==='send'){
          sends++
          assert.deepEqual(params,{sid:state.sessionId,text:'继续',revision:99})
          Object.assign(state,{running:true,revision:5,phase:'正在使用工具',tools:1,
            activity:[{name:'调用工具',state:'running',raw:'private'},{name:'private',state:'done'},{name:'调用工具',state:'private'}],
            messages:[{role:'user',text:params.text}]})
        }
        if(method==='read'&&params.revision===state.revision)return {unchanged:true}
        return state
      }})})
  t.after(()=>api.close())
  const call=(path,data,proxy=false)=>api.request('/platforms/antigravitydesktop'+path,data,'phone',undefined,{proxy,authorize:async()=>{}})
  const {epoch,rows:[{id}]}=await call('',{action:'connect'})
  const path='/'+id
  const open=await call(path,{action:'open',epoch})
  assert.deepEqual(open.info,{contextUsed:200,contextSize:500})
  const body={action:'send',epoch,text:'继续',revision:open.revision}
  await assert.rejects(call(path,body,true),{statusCode:403})
  const sent=await call(path,body)
  assert.equal(sent.live,true)
  assert.equal(sent.phase,'正在使用工具')
  assert.equal(sent.tools,1)
  assert.deepEqual(sent.activity,[{name:'调用工具',state:'running'}])
  assert.ok(!JSON.stringify(sent).includes('private'))
  await assert.rejects(call(path,{...body,revision:5}))
  assert.deepEqual(await call(path+'/5'),{unchanged:true})
  state.messages.push({role:'assistant',text:'答'})
  state.revision=6
  state.activity=[{name:'执行命令',state:'done'}]
  Object.assign(state.info,{model:'Gemini Hydrogen (Low)',modelId:'gemini-4-hydrogen-low',requestedModelId:'gemini-helium-high'})
  const reply=await call(path+'/5')
  assert.equal(reply.messages.at(-1).text,'答')
  assert.equal(reply.info.model,'Gemini Hydrogen (Low)')
  assert.equal(reply.info.modelId,'gemini-4-hydrogen-low')
  assert.equal(reply.info.requestedModelId,'gemini-helium-high')
  assert.deepEqual(reply.activity,[{name:'执行命令',state:'done'}])
  state.messages.at(-1).text='答复完整'
  Object.assign(state,{revision:7,live:false,running:false,phase:'private',tools:-1,activity:null,info:{contextUsed:4,contextSize:3}})
  const last=await call(path+'/6')
  assert.equal(last.live,false)
  assert.match(last.notice,/索引/)
  assert.equal(last.info,undefined)
  assert.equal(last.tools,0)
  assert.equal(last.phase,'')
  await assert.rejects(call(path,{...body,revision:7}),/实时连接/)
  assert.deepEqual(last.messages,[{role:'user',text:'继续'},{role:'answer',text:'答复完整'}])
  assert.equal(sends,1)
})
