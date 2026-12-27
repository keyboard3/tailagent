import {BlockList,isIP} from 'node:net'
import {lookup} from 'node:dns/promises'
import {get} from 'node:https'

const reserved=new BlockList()
for(const subnet of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15',
  '198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']){
  const [ip,bits]=subnet.split('/')
  reserved.addSubnet(ip,Number(bits))
}
// Resolve once per authorized origin. Pin all reads to a public address, retain TLS
// verification for the original hostname and forward no browser cookies or credentials.
async function publicReader(hostname){
  const {address}=await lookup(hostname,{family:4})
  if(reserved.check(address))throw Error()
  let budget=16*1024*1024
  return async(route,signal)=>{
    const url=site(route.request().url())
    if(url.hostname!==hostname||budget<=0)throw Error()
    const response=await new Promise((resolve,reject)=>{
      get({hostname:address,servername:hostname,headers:{host:hostname},path:url.pathname+url.search,
        agent:false,signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])},resolve).on('error',reject)
    })
    const chunks=[]
    for await(const chunk of response){
      budget-=chunk.length
      if(budget<0)throw Error()
      chunks.push(chunk)
    }
    if(response.statusCode>=300&&response.statusCode<400)throw Error()
    const headers={}
    for(const key of ['content-type','content-security-policy','x-content-type-options','content-encoding']){
      if(typeof response.headers[key]==='string')headers[key]=response.headers[key]
    }
    await route.fulfill({status:response.statusCode,headers,body:Buffer.concat(chunks)})
  }
}

export function site(value){
  if(typeof value!=='string'||value.length>1500||/[\u0000-\u0020\\]/.test(value))throw Error()
  const url=new URL(value)
  if(url.protocol!=='https:'||url.username||url.password||url.port||isIP(url.hostname)||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname)||/\.(?:internal|localhost|local|lan|ts\.net)$/.test(url.hostname))throw Error()
  return url
}

// A fresh, sandboxed browser per turn. No user profile, extensions, downloads or CDP listener.
export async function isolatedBrowser(url,signal,fixture){
  const {chromium}=await import('playwright')
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',
    chromiumSandbox:true,headless:true,timeout:12000})
  const close=()=>browser.close().catch(()=>{})
  try{
    signal.throwIfAborted()
    signal.addEventListener('abort',close,{once:true})
    const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',permissions:[]})
    const {origin,hostname}=site(url)
    const read=fixture??await publicReader(hostname)
    await context.routeWebSocket('**/*',socket=>socket.close())
    await context.route('**/*',async route=>{
      try{
        const req=route.request()
        if(site(req.url()).origin!==origin||req.method()!=='GET'||req.resourceType()==='media')return await route.abort()
        await read(route,signal)
      }catch{await route.abort().catch(()=>{})}
    })
    const page=await context.newPage()
    context.on('page',other=>{if(other!==page)void other.close().catch(()=>{})})
    page.setDefaultTimeout(5000)
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:12000})
    function current(){
      signal.throwIfAborted()
      if(site(page.url()).origin!==origin)throw Error()
      return page.url()
    }
    async function snapshot(){
      const address=current()
      const snapshot=await page.locator('body').ariaSnapshot({timeout:3500})
      if(current()!==address)throw Error()
      return JSON.stringify({url:address,untrustedPage:snapshot.slice(0,8000)})
    }
    async function run({action,role,name,text,address}){
      if(current()!==address)throw Error()
      if(action!=='read'){
        const control=page.getByRole(role,{name,exact:true})
        if(await control.count()!==1)throw Error()
        const handle=await control.elementHandle()
        try{
          if(!await handle.evaluate((el,fill)=>fill?
            el.matches('textarea,input:not([type]),input[type=text],input[type=search]'):
            !el.matches('input[type=file],input[type=password]'),action==='fill'))throw Error()
          if(current()!==address)throw Error()
          if(action==='fill')await handle.fill(text)
          else await handle.click()
        }finally{await handle.dispose().catch(()=>{})}
      }
      return snapshot()
    }
    return {close,run,snapshot,current}
  }catch(e){await close();throw e}
}
