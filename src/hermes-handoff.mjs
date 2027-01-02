import {randomBytes} from 'node:crypto'

const opaque=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)

export function validHandoff(data){
  if(typeof data.epoch!=='string')return false
  if(data.action==='handoffPrepare')return Object.keys(data).length===2
  if(data.action==='handoffLocate')return Object.keys(data).length===4&&opaque(data.destination)&&opaque(data.id)
  return data.action==='handoffSend'&&Object.keys(data).length===4&&opaque(data.ticket)&&
    typeof data.text==='string'&&data.text.length<=60000&&!!data.text.trim()&&
    !data.text.includes('@')&&!/^[\/!]/.test(data.text.trimStart())
}

async function destination(p,check){
  await check()
  let value
  try{value=await p.client.request('handoffTarget',{})}catch{throw new Error('Unavailable Hermes destination')}
  await check()
  if(typeof value?.target!=='string'||!/^[a-f0-9]{64}$/.test(value.target)||
     typeof value.profile!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.profile))
    throw new Error('Invalid Hermes destination')
  return {target:value.target,profile:value.profile}
}

// Called under the platform slot lock. Tickets live only as long as this connection.
export async function handoff(p,data,check,view,digest){
  if(data.action==='handoffLocate'){
    const {target}=await destination(p,check)
    const row=p.rows.get(data.id)
    return {matched:!!row&&!row.channel&&digest(target)===data.destination}
  }
  const tickets=p.handoffTickets??=new Map()
  for(const [key,item] of tickets)if(item.expires<=Date.now())tickets.delete(key)
  if(data.action==='handoffPrepare'){
    const {target,profile}=await destination(p,check)
    const ticket=randomBytes(32).toString('base64url')
    if(tickets.size>=32)tickets.delete(tickets.keys().next().value)
    tickets.set(ticket,{target,profile,expires:Date.now()+300000})
    return {ticket,profile,destination:digest(target)}
  }
  const item=tickets.get(data.ticket)
  // A missing ticket may already have dispatched a prompt in a previous request.
  if(!item)return {status:'unknown'}
  tickets.delete(data.ticket)
  const context={target:item.target,status:'rejected',async verify(){
    const current=await destination(p,check)
    if(current.target!==item.target||current.profile!==item.profile||item.expires<=Date.now())
      throw new Error('Stale Hermes destination')
  }}
  let id
  try{
    const created=await view(undefined,{action:'new'},context)
    id=created.id
    await view(id,{action:'send',revision:created.revision,text:data.text},context)
  }catch{
    // Never expose a native error, transcript or submission receipt.
  }
  // The gateway may have exited after dispatch. Preserve the public ID for
  // reconciliation only if the requesting owner is still authorized.
  await check(true)
  return {status:context.status,...(id&&{id})}
}
