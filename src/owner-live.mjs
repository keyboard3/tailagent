import {activityEvents} from './owner-activity.mjs'
// Only public agent text and aggregate status. Never forward raw RPC data,
// tool arguments, reasoning, hidden items, commands or account metadata.
export function createOwnerLive(){
  const activity=activityEvents()
  const items=new Map(), listeners=new Map()
  function emit(thread,packet){
    for(const sink of listeners.get(thread)??[])sink.send(packet)
  }
  const refresh=thread=>emit(thread,{type:'sync'})
  function event(method,p){
    const id=p.threadId
    const update=activity.event(method,p)
    if(update){
      emit(id,update)
      if(method==='item/completed' && p.item?.type==='fileChange' && p.item.status==='completed')refresh(id)
      return
    }
    if(method==='item/started'){
      const item=p.item
      if(item?.type!=='agentMessage'||typeof item.id!=='string'||item.delivery==='async'||item.hidden||item.restricted||
        (item.moderation?.display?item.moderation.display.mode!=='show':item.moderation?.moderated)||
        (item.phase!=null&&!['commentary','partial_answer','final_answer'].includes(item.phase)))return
      const msg={turn:p.turnId,item:item.id,kind:item.phase==='commentary'?'progress':'answer',text:''}
      items.set(id,msg)
      if(item.text)append(id,msg,item.text)
    }else if(method==='item/agentMessage/delta'){
      const msg=items.get(id)
      if(msg&&msg.item===p.itemId&&msg.turn===p.turnId)append(id,msg,p.delta)
    }else if(method==='item/completed'){
      const msg=items.get(id)
      if(msg&&msg.item===p.item?.id&&msg.turn===p.turnId)items.delete(id)
      const moderation=p.item?.moderation
      if(p.item?.hidden||p.item?.restricted||(moderation?.display?moderation.display.mode!=='show':moderation?.moderated)){
        emit(id,{type:'sync',remove:p.item.id})
      }else if(['agentMessage','userMessage'].includes(p.item?.type))refresh(id)
    }else if(['turn/started','turn/completed','thread/closed'].includes(method)){
      items.delete(id);refresh(id)
    }
  }
  function append(id,msg,delta){
    if(typeof delta!=='string'||!delta)return
    if(msg.text.length+delta.length>524288){items.delete(id);refresh(id);return}
    const before=msg.sent??0
    msg.text+=delta
    const head=msg.text.trimStart()
    if(!head||['<heartbeat>',':::question_for_user','<send_user_message_question_reply>'].some(tag=>tag.startsWith(head)||head.startsWith(tag)))return
    msg.sent=msg.text.length
    emit(id,{type:'delta',turn:msg.turn,item:msg.item,kind:msg.kind,offset:before,text:msg.text.slice(before)})
  }
  function listen(id,res,revalidate,{verifyBatches=false}={}){
    if(res.destroyed||res.writableEnded)return
    const group=listeners.get(id)??new Set()
    if(group.size>=5)throw Object.assign(Error('too many streams'),{statusCode:429,publicMessage:'实时连接过多，请关闭多余页面。'})
    listeners.set(id,group)
    let checking=false,closed=false,timer
    let pending='',flushing=false
    async function flush(){
      try{
        while(!closed&&pending){
          // Frames arriving during verification require their own fresh grant.
          const batch=pending
          pending=''
          await revalidate()
          if(closed)return
          if(res.destroyed||res.writableEnded||res.writableLength>512*1024)return close()
          res.write(batch)
        }
      }catch{close()}finally{flushing=false}
    }
    const sink={send(frame){
      if(closed)return
      if(res.destroyed||res.writableEnded||res.writableLength>512*1024)return close()
      const line=JSON.stringify(frame)+'\n'
      if(!verifyBatches||frame.type==='ready'||frame.type==='ping')return res.write(line)
      pending+=line
      if(pending.length>1024*1024)return close()
      if(!flushing){flushing=true;queueMicrotask(flush)}
    },close}
    function close(){
      if(closed)return
      closed=true;clearInterval(timer)
      group.delete(sink)
      if(!group.size)listeners.delete(id)
      if(!res.destroyed&&!res.writableEnded)res.end()
    }
    res.once('close',close)
    res.once('error',close)
    res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no'})
    res.socket?.setNoDelay(true)
    group.add(sink)
    sink.send({type:'ready'})
    const status=activity.frame(id)
    if(status)sink.send(status)
    const msg=items.get(id)
    if(msg?.sent)sink.send({type:'delta',turn:msg.turn,item:msg.item,kind:msg.kind,offset:0,text:msg.text})
    timer=setInterval(async()=>{
      if(checking)return close()
      checking=true
      try{await revalidate();sink.send({type:'ping'})}catch{close()}finally{checking=false}
    },12000)
    timer.unref()
  }
  function dispose(){
    for(const group of listeners.values())for(const sink of group)sink.close()
    activity.clear()
    items.clear()
  }
  return {event,refresh,listen,dispose}
}
