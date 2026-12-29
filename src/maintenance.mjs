import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {installRoot,releaseDirectory} from './install-root.mjs'

const reject=(message,statusCode=409)=>{throw Object.assign(Error(message),{publicMessage:message,statusCode})}
const actions=new Set(['check','restart','update','rollback','cancel'])
export const revision = value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value)

export async function managementRequest(owner,client,body,ctx){
  if(!ctx.local&&!ctx.principal?.key||ctx.linkRequest)reject('请从本机或本人私网直接访问。',403)
  const state=await owner.request('/status',undefined,ctx)
  const extra={activeCount:state.activeCount??0,host:state.host,channel:'main'}
  if(!client){
    if(body)reject('当前运行实例尚未由管理器启动。')
    return {...extra,managed:false,phase:'idle',version:'',latest:'',previous:'',intent:'',canCancel:false,message:'请先迁移至受管启动方式。'}
  }
  if(!body)return {...await client.call('status'),...extra}
  const {action,revision:rev}=body
  const needsRevision=action==='update'||action==='rollback'
  if(!actions.has(action)||Object.keys(body).some(k=>k!=='action'&&k!=='revision')||
    (needsRevision?!revision(rev):rev!==undefined))reject('无效的维护操作。',400)
  const generation=ctx.generation
  const allowed=s=>s.generation===generation&&!s.changing&&
    (s.mode==='desktop'||s.mode==='phone'&&(ctx.local||s.paired))
  if(!allowed(state))reject('请在当前主控设备核对后重试。',403)
  // Do not send tickets, credentials or URLs over the management channel.
  const guard=async()=>{
    if(!ctx.local&&!await ctx.principal.recheck())return false
    return allowed(await owner.request('/status',undefined,ctx))
  }
  return {...await client.call(action,rev,guard),...extra}
}

export function managementClient(channel,web,{timeout=5000,listener,root=installRoot}={}){
  const pending=new Map(),guards=new Map()
  let trial
  function settle(commit){
    if(!trial)return
    listener().finishRelease(trial.id,commit)
    trial=undefined
  }
  function call(action,rev,guard){
    if(!channel.connected||pending.size>=12)reject('管理器暂不可用，稍后核对状态。',503)
    const id=randomUUID()
    return new Promise((resolve,fail)=>{
      function finish(data,error){
        if(!pending.delete(id))return
        clearTimeout(timer)
        if(error)fail(Object.assign(Error(error),{publicMessage:error,statusCode:409}))
        else resolve(data)
      }
      const timer=setTimeout(()=>finish(null,'管理器未及时回执，请先核对状态，勿重复操作。'),timeout)
      pending.set(id,finish)
      if(['restart','update','rollback'].includes(action)){
        const expires=setTimeout(()=>guards.delete(id),3600000)
        expires.unref()
        guards.set(id,{guard,expires})
      }
      channel.send({type:'management',id,action,revision:rev},err=>{
        if(err)finish(null,'无法确认请求是否送达，请核对状态。')
      })
    })
  }
  async function authorized(id){
    if(!id)return true // local supervisor CLI
    try{return await guards.get(id)?.guard()===true}catch{return false}
  }
  channel.on('message',async packet=>{
    if(listener&&packet?.type==='finish-release'&&trial&&trial.id===packet.token){
      settle(packet.commit===true)
    }
    if(listener&&['stage-release','activate-release'].includes(packet?.type)){
      const {approval,token,version}=packet
      let ok=false
      try{
        if(packet.type==='stage-release'&&!trial&&approval&&revision(version)&&
            typeof token==='string'&&/^[a-f0-9-]{36}$/.test(token)){
          const entry=trial={approval,id:token}
          if(await authorized(approval)&&trial===entry){
            const dir=packet.base?root:releaseDirectory(root,version)
            await listener().stageRelease(token,dir,packet.webOnly===true)
            ok=trial===entry
          }
        }else if(packet.type==='activate-release'&&approval&&trial?.approval===approval&&
            trial.id===token&&await authorized(approval)){
          ok=listener().activateRelease(token)
        }
      }catch{}
      if(channel.connected)channel.send({type:'release-result',id:packet.id,ok},()=>{})
      return
    }
    if(packet?.type==='management-result')pending.get(packet.id)?.(packet.state,packet.error)
    if(packet?.type==='forget-approval'){
      clearTimeout(guards.get(packet.id)?.expires)
      guards.delete(packet.id)
    }
    if(packet?.type==='replace-web'&&revision(packet.version)){
      let ok=false
      try{
        if(packet.approval&&await authorized(packet.approval)){
          const dist=packet.base?join(root,'dist'):join(releaseDirectory(root,packet.version),'dist')
          ok=await web.replace(dist)
        }
      }catch{}
      if(channel.connected)channel.send({type:'web-replaced',id:packet.id,ok},()=>{})
    }
  })
  channel.once('disconnect',()=>{
    settle(false)
    for(const done of pending.values())done(null,'管理器连接中断，请核对状态。')
    for(const entry of guards.values())clearTimeout(entry.expires)
    guards.clear()
  })
  return {call,authorized}
}
