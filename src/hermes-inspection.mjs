const denied=()=>{throw Object.assign(new Error(),{statusCode:403,publicMessage:'请重新直连 Hermes 并打开普通会话。'})}
const text=value=>typeof value==='string'&&value.length<=240&&!!value.trim()&&
  !/[\x00-\x1f\x7f]/.test(value)&&Array.from(value).length<=120
const statuses=new Set(['running','completed','failed','cancelled','unknown'])

export function inspection(action){
  return action==='accountUsage'||action==='subagents'
}

export async function inspectHermes(p,id,action,authorize,current){
  const session=p?.sessions.get(id)
  const sid=p?.rows.get(id)?.sessionId
  const check=()=>{
    const row=p?.rows.get(id)
    if(!current()||!session||!sid||p.sessions.get(id)!==session||row?.sessionId!==sid||row.channel)denied()
  }
  if(!inspection(action))denied()
  check()
  await authorize()
  check()
  const result=await p.client.request(action,{sid}).catch(()=>null)
  await authorize()
  check()
  if(action==='accountUsage'){
    const lines=result?.lines
    return result?.available===true&&Array.isArray(lines)&&lines.length>0&&lines.length<=12&&lines.every(text)
      ?{available:true,lines}:{available:false,lines:[]}
  }
  const rows=result?.rows
  if(result?.available!==true||!Array.isArray(rows)||rows.length>32||
     !rows.every(row=>typeof row?.id==='string'&&/^[\w-]{1,128}$/.test(row.id)&&text(row.title)&&statuses.has(row.status)))
    return {available:false,rows:[]}
  return {available:true,rows:rows.map(({id,title,status})=>({id,title,status}))}
}
