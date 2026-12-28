import {homedir} from 'node:os';
import {join} from 'node:path';
import * as zlib from 'node:zlib';
import {inspectDesktop} from './desktop.mjs';
import {runCheck} from './lifecycle.mjs';
import {probeDaemon} from './probe.mjs';

const offlineCodes=new Set(['not-running','disconnected','timeout']);

function windowsNodeReady(){
  if(typeof zlib.createZstdDecompress!=='function')return false;
  try{
    return typeof process.getBuiltinModule?.('node:sqlite')?.DatabaseSync==='function';
  }catch{
    return false;
  }
}

function macCheck(){
  const socket=join(homedir(),'.codex','app-server-control',
    process.argv.includes('--mac-shared-login')?'tailagent.sock':'app-server-control.sock');
  return runCheck({socket,probe:probeDaemon,inspect:inspectDesktop});
}

async function webState(owner){
  if(!owner)return;
  const status=await owner.request?.('/status',undefined,{local:true});
  const mode=owner.mode;
  if(status?.changing||status?.restoring||mode==='waiting')return 'handoff';
  if(mode==='blocked')return 'offline';
  if(mode==='phone')return owner.connectionReady===true?'ready':'offline';
}

async function assistantState({platform,owner,gateway,checkMac}){
  const web=await webState(owner);
  if(web)return web;
  const result=platform==='win32'?await gateway?.check?.():await checkMac();
  const latest=await webState(owner);
  if(latest)return latest;
  if(result?.state==='connected'||result?.state==='independent')return 'ready';
  if(result?.state==='shared')return 'read-only';
  if(result?.code==='sign-in'||result?.state==='sign-in')return 'sign-in';
  if(result?.state==='daemon-unavailable'||offlineCodes.has(result?.state)||offlineCodes.has(result?.code))return 'offline';
  return 'unavailable';
}

export async function inspectEnvironment({
  platform=process.platform,gateway,owner,nodeVersion=process.versions.node,
  checkWindowsNode=windowsNodeReady,checkMac=macCheck,timeoutMs=8000
}={}){
  if(platform!=='win32'&&platform!=='darwin')return {runtime:'unsupported',assistant:'unavailable'};
  const [major,minor]=nodeVersion.split('.').map(Number);
  if(!(major>20||major===20&&minor>=19)||platform==='win32'&&!checkWindowsNode())
    return {runtime:'node',assistant:'unavailable'};

  let timer;
  try{
    const timeout=new Promise(resolve=>{timer=setTimeout(resolve,timeoutMs,'unavailable');});
    const assistant=await Promise.race([timeout,assistantState({platform,owner,gateway,checkMac})]);
    return {runtime:'ready',assistant};
  }catch{
    return {runtime:'ready',assistant:'unavailable'};
  }finally{
    clearTimeout(timer);
  }
}
