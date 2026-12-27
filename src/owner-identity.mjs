import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

const run=promisify(execFile)
const loopback=new Set(['127.0.0.1','::ffff:127.0.0.1','::1'])
export async function readSelf(){
  const candidates=process.platform==='win32'?[join(process.env.ProgramFiles,'Tailscale','tailscale.exe')]:
    process.platform==='darwin'?['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale']:[]
  for(const file of candidates){
    try{
      const {stdout}=await run(file,['status','--json'],{windowsHide:true,timeout:4000,maxBuffer:4*1024*1024})
      return JSON.parse(stdout)
    }catch(e){if(e.code!=='ENOENT')throw e}
  }
}

// Serve removes client-supplied identity headers before setting the tailnet user's
// login. Only the local Serve reverse proxy and other trusted processes on this
// host may be on the loopback side of this boundary. Never accept a browser ID.
export function createServeIdentity(host,{read=readSelf,now=Date.now}={}){
  let cached,until=0,inFlight
  async function current(fresh){
    if(!fresh && cached && now()<until)return cached
    if(!inFlight)inFlight=(async()=>{
      const state=await read()
      const self=state?.Self
      const user=state?.User?.[self?.UserID]
      const name=user?.LoginName
      if(state?.BackendState!=='Running'||!self?.Online||!self.ID||!self.UserID||
         user?.ID!==self.UserID||self.Tags?.length||typeof name!=='string'||!name||
         typeof self.DNSName!=='string'||self.DNSName.toLowerCase().replace(/\.$/,'')+':10443'!==host)return
      return {name,key:createHash('sha256').update(JSON.stringify([self.ID,self.UserID,name])).digest('base64url')}
    })().catch(()=>undefined).then(result=>{cached=result;until=now()+5000;return result}).finally(()=>{inFlight=undefined})
    return inFlight
  }
  async function identify(req,fresh=false){
    if(!host||req.headers.host!==host||!loopback.has(req.socket.remoteAddress)||
       req.headers['tailscale-funnel-request']!==undefined)return
    const logins=req.headersDistinct?.['tailscale-user-login']
    if(logins?.length!==1||!logins[0]||!/^[\x21-\x7e]+$/.test(logins[0])||logins[0].includes(','))return
    const self=await current(fresh)
    if(self&&self.name===logins[0])return {
      key:self.key,
      recheck:async()=> (await current(true))?.key===self.key
    }
  }
  // A local browser remains local. Only platform connections use this verified host identity.
  identify.platformKey=async fresh=>host?(await current(fresh))?.key:undefined
  return identify
}
