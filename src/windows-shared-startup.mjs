import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { keepaliveSettings } from './windows-keepalive.mjs';
import { readFile } from 'node:fs/promises';
import { basename,join } from 'node:path';
import { buildRoot, installRoot, localPath } from './install-root.mjs';
import { inspectLocalProcess } from './windows-shared-peer.mjs';
import { publish, registryReader } from './windows-shared-registry.mjs';
import { sameInstance, remoteBridge } from './windows-shared-bridge.mjs';

export function matchesEndpoint(status,endpoint,me,now=Date.now()){
  return status?.phase==='ready' && Number.isFinite(status.at) && now>=status.at && now-status.at<8000 &&
    !!endpoint?.generation && status.generation===endpoint.generation && status.pid===endpoint.me?.pid &&
    me.session>0 && endpoint.me.session===me.session && endpoint.me.executable===me.executable &&
    [endpoint.me,endpoint.upstream,endpoint.desktop].every(p=>sameInstance(p,p)&&p.session===me.session);
}

export function createWindowsSharedStartup({launch}) {
  const readStatus=registryReader('status'), readHost=registryReader('host'), endpoint=registryReader('endpoint');
  const settings=keepaliveSettings();
  let me, error, child, closed=false, legacy=false, timer, restarts=0;
  let status={phase:'starting',message:'正在检查 Windows 共享连接。'};
  async function current(){
    if(!me||closed||error)return null;
    try{
      status=await readStatus();
      if(status.phase!=='ready')return null;
      const record=await endpoint();
      if(!matchesEndpoint(status,record,me))return null;
      for(const p of [record.me,record.upstream,record.desktop]){
        if(!sameInstance(p,await inspectLocalProcess(p.pid)))return null;
      }
      return record;
    }catch{return null}
  }
  async function start(){
    me=await inspectLocalProcess(process.pid);
    if(!me.session)throw Error('Interactive login required');
    const host=await readHost().catch(e=>{if(e.code!=='ENOENT')throw e});
    if(host){
      let alive=true;
      try{process.kill(host.me.pid,0)}catch(e){if(e.code!=='ESRCH')throw e;alive=false}
      if(alive && sameInstance(host.me,await inspectLocalProcess(host.me.pid))){
        if(host.protocol!==1||host.me.session!==me.session||host.me.executable!==me.executable)throw Error('Host changed');
        await publish('relay',{...me,launch:!!launch});
        legacy=host.keepalive!==true;
        if(launch && legacy)watchLegacy(host);
        return;
      }
    }
    if(!launch)throw Error('No shared host');
    // Never migrate Desktop on behalf of an uncommitted update trial.
    if(buildRoot!==installRoot){
      const release=JSON.parse(await readFile(localPath('supervisor/release.json'),'utf8'));
      if(release.version!==basename(buildRoot))throw Error('Release not active');
    }
    await publish('relay',{...me,launch:true});
    if(closed)return;
    legacy=false;
    child=spawn(process.execPath,[join(buildRoot,'src','windows-shared-host.mjs')],
      {cwd:buildRoot,stdio:['ignore','ignore','ignore','ipc'],detached:true,windowsHide:true});
    child.once('error',failed);
    child.unref();
  }
  // A pre-keepalive host exits after its server dies. Wait for the actual
  // process to leave, never evict a live bridge or start a competing writer.
  function watchLegacy(host){
    if(closed)return;
    timer=setTimeout(async()=>{
      try {
        process.kill(host.me.pid,0);
        if(sameInstance(host.me,await inspectLocalProcess(host.me.pid)))return watchLegacy(host);
      } catch(e){
        if(e.code!=='ESRCH')return watchLegacy(host);
      }
      if(!closed && restarts++<3)void start().catch(failed);
    },5000);
    timer.unref();
  }
  function failed(){
    error={phase:'failed',message:'无法确认 Windows 共享服务，请从当前用户的交互式登录任务启动 Relay。'};
  }
  return {
    socket:remoteBridge(current),
    start(){void start().catch(failed)},
    status:()=>error??status,
    async keepalive(){
      const {paused}=await settings();
      return {paused,legacy,failed:status.phase==='failed'};
    },
    async setKeepalive(paused){
      await publish('keepalive',{paused,revision:randomUUID()});
      return {paused,legacy,failed:false};
    },
    available:async()=>!!await current(),
    async snapshot(){
      const record=await current();
      return record?{serverPid:record.upstream.pid,generation:record.generation}:null;
    },
    close(){closed=true;clearTimeout(timer);if(child?.connected)child.disconnect()}
  };
}
