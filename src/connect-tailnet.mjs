import {relayPort} from './relay-port.mjs';
import {execFile} from 'node:child_process';
import {isAbsolute, join} from 'node:path';
import {promisify} from 'node:util';
import {tailnetHost as checkFreePort} from './windows-tailnet.mjs';

const run=promisify(execFile);
const dnsLabel='[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const magicDNS=new RegExp(`^${dnsLabel}\\.${dnsLabel}\\.ts\\.net$`);
const port='10443';
const relay=`http://127.0.0.1:${relayPort}`;

function cliPaths(platform){
  if(platform==='darwin')return [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale'
  ];
  const root=process.env.ProgramFiles;
  if(platform==='win32' && root && isAbsolute(root))return [join(root,'Tailscale','tailscale.exe')];
  return [];
}

function cliReader(platform){
  let executable;
  return async args=>{
    for(const file of executable?[executable]:cliPaths(platform)){
      try{
        const {stdout}=await run(file,args,{timeout:4000,windowsHide:true,maxBuffer:4*1024*1024});
        executable=file;
        return JSON.parse(stdout);
      }catch(error){
        if(error.code!=='ENOENT')throw error;
      }
    }
    throw Object.assign(new Error('Tailscale CLI missing'),{code:'ENOENT'});
  };
}

const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const validMap=value=>value===undefined || value===null || record(value);
const atPort=host=>host.endsWith(`:${port}`);

function inspectServe(config,host){
  if(config===null)return 'serve-missing';
  if(!record(config) || !validMap(config.Foreground))return 'unavailable';
  const sections=[config,...Object.values(config.Foreground??{})];
  let routes=0;
  let exact=true;
  for(const section of sections){
    if(!record(section) || !['AllowFunnel','TCP','Web'].every(key=>validMap(section[key])))return 'unavailable';
    if(Object.entries(section.AllowFunnel??{}).some(([address,allowed])=>atPort(address) && allowed))return 'funnel';
    const web=Object.entries(section.Web??{}).filter(([address])=>atPort(address));
    const tcp=section.TCP?.[port];
    if(!Object.hasOwn(section.TCP??{},port) && !web.length)continue;
    routes++;
    const handlers=web.length===1 && web[0][0]===host ? web[0][1]?.Handlers : undefined;
    const handler=handlers?.['/'];
    exact=exact && tcp?.HTTPS===true && !tcp.HTTP && !tcp.TCPForward && !tcp.TerminateTLS &&
      record(handlers) && Object.keys(handlers).length===1 && !handler?.Text && !handler?.Path &&
      (handler?.Proxy===relay || handler?.Proxy===`${relay}/`);
  }
  if(!routes)return 'serve-missing';
  return routes===1 && exact ? 'ready' : 'conflict';
}

export async function inspectTailnet({platform=process.platform,read=cliReader(platform),tailnetHost}={}){
  let status;
  try{
    status=await read(['status','--json']);
  }catch(error){
    return {code:error?.code==='ENOENT'?'missing':'unavailable'};
  }
  if(typeof status?.BackendState!=='string')return {code:'unavailable'};
  if(status.BackendState!=='Running' || status.Self?.Online===false)return {code:'offline'};
  const self=status.Self;
  if(self?.Online!==true)return {code:'unavailable'};
  const dns=typeof self.DNSName==='string' && self.DNSName.toLowerCase().replace(/\.$/,'');
  if(!dns || !magicDNS.test(dns) || status.CurrentTailnet?.MagicDNSEnabled===false)return {code:'dns'};
  const user=status.User?.[self.UserID];
  if(!self.ID || !self.UserID || user?.ID!==self.UserID || self.Tags?.length ||
    typeof user.LoginName!=='string' || !/^[\x21-\x7e]+$/.test(user.LoginName) || user.LoginName.includes(','))return {code:'identity'};
  const host=`${dns}:${port}`;
  if(tailnetHost!==undefined && host!==tailnetHost)return {code:'mismatch'};
  try{
    const config=await read(['serve','status','--json']);
    const code=inspectServe(config,host);
    if(tailnetHost===undefined && (code==='ready'||code==='serve-missing')){
      // A failed Windows --tailscale launch can only be diagnosed from local mode.
      if(platform==='win32'){
        try{checkFreePort(status,config)}catch{return {code:'occupied'}}
      }
      return {code:'local'};
    }
    return code==='ready'?{code,host}:{code};
  }catch{
    return {code:'unavailable'};
  }
}
