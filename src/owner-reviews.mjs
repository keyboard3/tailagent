import {randomUUID} from 'node:crypto'
import {mkdir,readFile,rename,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {finalReplyId} from './gateway.mjs'

// Only the relay owns this index. Keep the last decision per thread, without
// storing message content, commands, patches or a copy of the feedback.
export function ownerReviews(directory,scope){
  const root=join(directory,'reviews')
  const file=join(root,scope+'.json')
  let records,queue=Promise.resolve()
  const outcomes=new Map()
  function serial(fn){
    const result=queue.then(async()=>{
      if(!records){
        let rows
        try{rows=JSON.parse(await readFile(file,'utf8'))}
        catch(error){if(error.code!=='ENOENT')throw error;rows=[]}
        records=new Map(rows)
      }
      return fn(records)
    })
    queue=result.catch(()=>{})
    return result
  }
  function update(id,change){
    return serial(async current=>{
      const before=current.get(id)
      const record=change(before)
      if(before===record)return before
      const next=new Map(current)
      if(record)next.set(id,record)
      else next.delete(id)
      await mkdir(root,{recursive:true,mode:0o700})
      const temporary=join(root,randomUUID()+'.tmp')
      try{
        await writeFile(temporary,JSON.stringify([...next]),{mode:0o600,flag:'wx',flush:true})
        await rename(temporary,file)
      }catch(error){
        await unlink(temporary).catch(()=>{})
        throw error
      }
      records=next
      return record
    })
  }
  // Persist the client ID before dispatch. A lost acknowledgement can only
  // be resolved by an exact user-message echo, never by the latest turn alone.
  const prepare=(id,next)=>update(id,row=>({...row,next}))
  const bind=(id,key,turnId)=>update(id,row=>{
    if(row?.next!==key)return row
    if(outcomes.get(id)?.turnId!==turnId)outcomes.delete(id)
    return {turnId}
  })
  const cancel=(id,key)=>update(id,row=>{
    if(row?.next!==key)return row
    const {next,...previous}=row
    return previous.turnId?previous:undefined
  })
  const get=id=>serial(rows=>rows.get(id))
  function observe(id,turn,terminalEvent=false){
    if(!turn?.id||!records?.has(id))return
    const completed=turn.status==='completed'&&turn.error==null&&!turn.hidden&&!turn.restricted
    const final=completed&&Array.isArray(turn.items)&&finalReplyId(turn.items)
    // A terminal event can omit the final message. Consult history once
    // instead of labeling an incomplete stream as an eligible result.
    if(terminalEvent&&completed&&!final){outcomes.delete(id);return}
    outcomes.set(id,{turnId:turn.id,completed:!!final})
  }
  async function reconcile(id,head){
    let row=await get(id)
    if(row?.next&&head?.items?.some(item=>item.type==='userMessage'&&item.clientId===row.next))
      row=await bind(id,row.next,head.id)
    observe(id,head)
    if(!row||row.turnId!==head?.id)return
    return row
  }
  async function pendingIds(ids,latest){
    const rows=await serial(records=>records)
    const pending=new Set()
    for(const id of ids){
      let record=rows.get(id)
      if(!record||record.accepted&&!record.next)continue
      let result=outcomes.get(id)
      if(!result||record.next){
        try{record=await reconcile(id,await latest(id))}catch{continue}
        result=outcomes.get(id)
      }
      if(record&&!record.next&&!record.accepted&&result?.completed&&result.turnId===record.turnId)pending.add(id)
    }
    return pending
  }
  return {prepare,bind,cancel,get,observe,reconcile,pendingIds,
    accept:(id,turnId)=>update(id,()=>({turnId,accepted:true}))}
}
