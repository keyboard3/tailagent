import { createServer } from 'node:net';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { localPath, installRoot } from './install-root.mjs';
import { sameInstance } from './windows-shared-bridge.mjs';
import { inspectLocalProcess } from './windows-shared-peer.mjs';
import { publish, registryReader } from './windows-shared-registry.mjs';
import { startWindowsSession } from './windows-shared-session.mjs';
import { createKeepalive, keepaliveSettings } from './windows-keepalive.mjs';

let parent=new AbortController();
const abort=()=>{parent.abort();parent=new AbortController();};
process.once('disconnect',abort);
if(!process.connected||process.platform!=='win32'||process.env.CODEX_APP_SERVER_WS_URL||
    process.env.CODEX_APP_SERVER_FORCE_CLI==='1')throw Error('Invalid shared host environment');
const me=await inspectLocalProcess(process.pid);
if(!me.session)throw Error('Interactive login required');
const key=createHash('sha256').update(installRoot.toLowerCase()).digest('hex');
const lock=createServer(socket=>socket.destroy());
lock.listen('\\\\.\\pipe\\tailagent-shared-'+key);
await once(lock,'listening');
let generation=randomUUID();
const relay=registryReader('relay');
let state={phase:'starting',message:'正在检查 Windows 桌面和共享服务。'};
let pending=Promise.resolve();
function heartbeat(){
  const status={...state,at:Date.now(),generation,pid:me.pid};
  pending=pending.then(()=>publish('status',status)).catch(()=>{});
  return pending;
}
const settings=keepaliveSettings();
async function active(){
  const peer=await relay();
  return peer.launch!==false && peer.session===me.session && peer.executable===me.executable &&
    sameInstance(peer,await inspectLocalProcess(peer.pid));
}
function report(phase,message){
  state={phase,message};
}
const tick=createKeepalive({
  settings,active,report,
  start:options=>startWindowsSession({
    ...options,signal:parent.signal,records:localPath('submissions'),report,
    async authorizeRelay(peer){
      if(peer.executable!==me.executable||peer.session!==me.session)return false;
      return sameInstance(peer,await relay().catch(()=>null));
    }
  }),
  async commit({bridge,upstream,desktop}){
    const id=randomUUID();
    await publish('endpoint',{generation:id,me,upstream,desktop,url:bridge.url});
    generation=id;
  }
});
await heartbeat();
await publish('host',{me,generation,protocol:1,keepalive:true});
setInterval(()=>{void tick();void heartbeat();},2000);
await tick();
await heartbeat();
process.off('disconnect',abort);
if(process.connected)process.disconnect();
