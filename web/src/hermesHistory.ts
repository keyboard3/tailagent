type Message = {role:string; text:string}
type Page = {messages:Message[]; partial:boolean; cursor?:string}
type Mark = {dy:number; count:number; head:string} & ({depth:number; tail:string}|{index:number})

// Gateway cursors expire on reconnect. Bind a position to the visible messages
// between it and the current page, including their order and roles.
async function digest(key:string, messages:Message[]){
  const rows=messages.map(({role,text})=>[role,text])
  const bytes=new TextEncoder().encode(JSON.stringify([key,rows]))
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('')
}

export async function historyMark(key:string, head:Page, older:Page, [index,dy]:readonly [number,number]){
  if(head.partial||index<0&&older.partial)return 'partial'
  const count=head.messages.length
  if(!count)return 'unavailable'
  if(index>=0){
    if(index>=count)return 'unavailable'
    return JSON.stringify({index,dy,count,head:await digest(key,head.messages)})
  }
  const depth=-index
  const rows=older.messages.slice(-depth)
  if(rows.length!==depth||rows[0]?.role==='tool')return 'unavailable'
  const [first,tail]=await Promise.all([digest(key,head.messages),digest(key,rows)])
  return JSON.stringify({depth,dy,count,head:first,tail})
}

export function parseHistoryMark(value:string):Mark|undefined{
  if(value.length>512)return
  try{
    const mark=JSON.parse(value)
    const validHash=(hash:unknown)=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)
    if(!Number.isFinite(mark?.dy)||!Number.isSafeInteger(mark.count)||mark.count<1||mark.count>401||
       !validHash(mark.head))return
    if(Number.isSafeInteger(mark.index)&&mark.index>=0&&mark.index<mark.count)return mark
    if(Number.isSafeInteger(mark.depth)&&mark.depth>0&&validHash(mark.tail))return mark
  }catch{ /* Old, malformed or unavailable position. */ }
}

export async function restoreHistory(key:string, mark:Mark, head:Page, older:Page,
  active:()=>boolean, load:()=>Promise<boolean>){
  const changed='历史记录已变化，无法恢复上次阅读位置。'
  const partial='历史记录不完整，无法恢复上次阅读位置。'
  if(head.partial||'depth' in mark&&older.partial)return partial
  if(await digest(key,head.messages.slice(0,mark.count))!==mark.head)return changed
  if('index' in mark)return [mark.index,mark.dy] as const
  for(let pages=0;older.messages.length<mark.depth;pages++){
    if(!active())return
    if(!older.cursor)return changed
    if(pages===3)return '已自动加载三页，点击“加载更早消息”继续查找。'
    if(!await load()||!active())return
    if(older.partial)return partial
  }
  if(await digest(key,older.messages.slice(-mark.depth))!==mark.tail)return changed
  return [-mark.depth,mark.dy] as const
}
