// Only fixed categories and aggregate counts leave the process. No item IDs,
// reasoning text, arguments, results or model-supplied labels enter the UI.
const categories=new Map(Object.entries({
  commandExecution:'command',fileChange:'edit',mcpToolCall:'external',dynamicToolCall:'tool',
  collabAgentToolCall:'agent',webSearch:'search',imageView:'view',imageGeneration:'image',
  reasoning:'thinking',sleep:'waiting'
}))
function track(entries,item,end){
  const kind=categories.get(item?.type)
  if(!kind||!item.id||typeof item.id!=='string')return false
  if(item.moderation?.display?item.moderation.display.mode!=='show':item.moderation?.moderated)
    return entries.delete(item.id)
  const prev=entries.get(item.id)
  if(prev&&(!prev.running||!end))return false
  if(!prev&&entries.size>=4096)return false
  entries.set(item.id,{kind,running:!end,failed:end&&['failed','declined','interrupted','cancelled','canceled'].includes(item.status)})
  return true
}
function project(entries){
  const groups=new Map()
  let total=0,running=0,failed=0,thinking=false,waiting=false
  for(const row of entries.values()){
    if(row.kind==='thinking'){thinking||=row.running;continue}
    if(row.kind==='waiting'){waiting||=row.running;continue}
    let group=groups.get(row.kind)
    if(!group)groups.set(row.kind,group={kind:row.kind,total:0,running:0,failed:0})
    total++;group.total++
    if(row.running){running++;group.running++}
    if(row.failed){failed++;group.failed++}
  }
  return {total,running,failed,thinking,waiting,groups:[...groups.values()]}
}
export function desktopActivity(turn){
  const entries=new Map()
  for(const item of turn.items??[])track(entries,item,item?.status!=='inProgress')
  const view=project(entries)
  if(view.total||view.thinking||view.waiting)return view
}
export function completedActivity(turn){
  if(!['completed','failed','interrupted'].includes(turn.status))return
  const entries=new Map()
  for(const item of turn.items??[])track(entries,item,true)
  const view=project(entries)
  if(view.total)return view
}
export function activityEvents(){
  const threads=new Map()
  function frame(id){
    const state=threads.get(id)
    if(state)return {type:'activity',turn:state.turn,...project(state.entries)}
  }
  function event(method,p){
    const id=p.threadId
    if(['turn/started','turn/completed','thread/closed'].includes(method)){threads.delete(id);return}
    if(!p.turnId||!['item/started','item/completed'].includes(method)||!categories.has(p.item?.type))return
    let state=threads.get(id)
    if(state?.turn!==p.turnId)state={turn:p.turnId,entries:new Map()}
    if(!track(state.entries,p.item,method==='item/completed'))return
    threads.set(id,state)
    return frame(id)
  }
  return {event,frame,clear:()=>threads.clear()}
}
