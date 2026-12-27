import {createPlatforms} from '../src/platforms.mjs'
import {join} from 'node:path'
export function fixture(workspace){
  const events=[],pending=new Map()
  function makeClient({executable:name,onEvent,onRequest}){
    const sessionId='same-id'
    const emit=(kind,text)=>onEvent('session/update',{sessionId,update:{sessionUpdate:kind,content:{type:'text',text}}})
    return {
      async start(){return {protocolVersion:1,agentCapabilities:{loadSession:name==='hermes',sessionCapabilities:{list:{},resume:{}}}}},
      async request(method,params){
        events.push({name,method,params})
        if(method==='session/list')return {sessions:[{sessionId,cwd:join(workspace,'sample'),title:name==='hermes'?'写作笔记':'开发记录'},
          ...Array.from({length:6},(_,i)=>({sessionId:'test-'+i,cwd:join(workspace,'example'),title:'工作记录 '+(i+1)}))]}
        if(method==='session/new')return {sessionId:'new'}
        if(method==='session/load'){
          if(params.sessionId!==sessionId){
            for(const kind of ['user_message_chunk','agent_message_chunk'])onEvent('session/update',{sessionId:params.sessionId,update:{sessionUpdate:kind,content:{type:'text',text:'## 本周安排\n\n| 项目 | 计划 |\n| --- | --- |\n| 文档 | 更新 |\n\n- 复查\n- **提交**'}}})
            return {}
          }
          emit('user_message_chunk','上一条问题')
          emit('agent_message_chunk',Array.from({length:60},(_,i)=>'第 '+(i+1)+' 段 · 河岸的灯在雾里慢慢亮起来。').join('\n\n'))
        }
        if(method==='session/prompt'){
          emit('agent_thought_chunk','private')
          onEvent('session/update',{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'one',rawInput:{private:true}}})
          onEvent('session/update',{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'one',status:'completed'}})
          emit('agent_message_chunk','收到，正在处理。')
          return new Promise(resolve=>pending.set(name,{resolve,emit,onRequest}))
        }
        return {}
      },
      async cancelSession(){pending.get(name)?.resolve({stopReason:'cancelled'})},
      async close(){}
    }
  }
  const platforms=createPlatforms({discover:async()=>({hermes:{executable:'hermes'},deepseek:{executable:'deepseek'}}),makeClient,workspace})
  return {platforms,events,pending}
}
