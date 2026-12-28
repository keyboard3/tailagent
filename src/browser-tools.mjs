const serverLimit=16
const toolLimit=256
const unknown=Object.freeze({state:'unknown',count:0})
const playwright=new Set(['browser_navigate','browser_click','browser_snapshot','browser_type',
  'browser_fill_form','browser_take_screenshot','browser_tabs','browser_press_key'])
const devtools=new Set(['navigate_page','new_page','take_snapshot','take_screenshot','click','fill',
  'fill_form','list_pages','select_page','press_key'])
const devtoolsServer=/(?:^|[-_ ])chrome[-_ ]devtools(?:$|[-_ ])/i

export function browserInventory(page){
  if(!Array.isArray(page?.data)||page.data.length>serverLimit)return unknown
  let complete=page.nextCursor==null,checked=0,count=0
  for(const server of page.data){
    if(server?.runtimeStatus==='disabled')continue
    if(server?.runtimeStatus!=='connected'||server.authStatus==='notLoggedIn'||server.toolsError!=null||
        !server.tools||typeof server.tools!=='object'||Array.isArray(server.tools)){
      complete=false
      continue
    }
    const chrome=typeof server.name==='string'&&devtoolsServer.test(server.name)
    for(const key in server.tools){
      if(!Object.hasOwn(server.tools,key))continue
      if(++checked>toolLimit)return count?{state:'available',count}:unknown
      const name=server.tools[key]?.name
      if(playwright.has(name)||chrome&&devtools.has(name))count++
    }
  }
  return count?{state:'available',count}:complete?{state:'missing',count:0}:unknown
}

export function createBrowserTools(client,loaded,authorize,{timeoutMs=2500}={}){
  let inFlight
  const reusable=id=>client.alive&&loaded.has(id)
  async function inspect(id,withinDeadline){
    await authorize()
    if(!withinDeadline()||!reusable(id))return unknown
    // Providing threadId reuses the loaded thread's own MCP connection.
    const page=await client.request('mcpServerStatus/list',{threadId:id,detail:'toolsAndAuthOnly',limit:serverLimit})
    if(!withinDeadline()||!reusable(id))return unknown
    await authorize()
    return withinDeadline()&&reusable(id)?browserInventory(page):unknown
  }
  return async id=>{
    if(!reusable(id))return unknown
    if(inFlight)return inFlight.id===id?inFlight.status:unknown
    let timer,expired=false
    // Keep one probe in flight even after the caller's timeout.
    const inventory=inspect(id,()=>!expired).catch(()=>unknown).finally(()=>{inFlight=undefined})
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>{expired=true;resolve(unknown)},timeoutMs)})
    const status=Promise.race([inventory,timeout]).finally(()=>clearTimeout(timer))
    inFlight={id,status}
    return status
  }
}
