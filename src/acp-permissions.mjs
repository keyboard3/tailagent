import {randomUUID} from 'node:crypto'

const cancelled=()=>({outcome:{outcome:'cancelled'}})
const label=value=>typeof value==='string'&&value.trim()?value.trim().slice(0,4096):undefined

function advance(session){
  session.revision++
  session.wake?.()
}

export function clearPermissions(session){
  for(const item of [...(session.permissions??[])])item.finish(false)
}

// Hold the JSON-RPC response until a decision. Never trust an option ID from the browser.
export function requestPermission(session,data){
  if(!session?.run||!session.runId||session.cancelling||session.stop||!Array.isArray(data?.options))return cancelled()
  const options=data.options.filter(o=>typeof o?.optionId==='string'&&o.optionId.trim()&&o.optionId.length<=1024)
  const once=options.filter(o=>o.kind==='allow_once'||(o.kind==null&&o.optionId==='allow-once'))
  const choices=once.length?once:options.filter(o=>o.kind==='allow_always')
  const option=choices.length===1?choices[0]:undefined
  if(!option||data.options.filter(o=>o?.optionId===option.optionId).length!==1){
    session.notice='平台未提供可识别的允许选项，本次未授权。'
    advance(session)
    return cancelled()
  }
  const queue=session.permissions??=[]
  const tool=data.toolCall
  const toolId=label(tool?.toolCallId)
  if(queue.length>=16||(toolId&&queue.some(item=>item.toolId===toolId)))return cancelled()
  const title=label(tool?.title)||label(tool?.name)||label(tool?.kind)||toolId||'未提供工具名称'
  const allowLabel=once.length?'仅允许本次':'始终允许'
  const view={id:randomUUID(),title,allowLabel}
  return new Promise(resolve=>{
    const item={view,toolId,finish(allow){
      const index=queue.indexOf(item)
      if(index<0)return
      clearTimeout(timer)
      queue.splice(index,1)
      advance(session)
      resolve(allow?{outcome:{outcome:'selected',optionId:option.optionId}}:cancelled())
    }}
    const timer=setTimeout(()=>{
      session.notice='工具审批已超时，本次未授权。'
      item.finish(false)
    },300000)
    timer.unref()
    session.notice=''
    queue.push(item)
    advance(session)
  })
}

export function decidePermission(s,data,access){
  if(access.proxy)throw Object.assign(new Error(),{statusCode:403,publicMessage:'请在直连的主控端审批。'})
  const item=s.permissions?.[0]
  if(!item||item.view.id!==data.requestId||!s.run||s.cancelling||s.stop||
     s.runId!==data.runId||typeof data.allow!=='boolean'){
    throw Object.assign(new Error(),{statusCode:409,publicMessage:'审批请求已变化，请刷新会话。'})
  }
  item.finish(data.allow)
  s.notice=data.allow?'已选择「'+item.view.allowLabel+'」。':'已拒绝本次工具请求。'
}
