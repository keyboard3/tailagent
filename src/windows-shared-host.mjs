import { createServer } from 'node:net';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { localPath, installRoot } from './install-root.mjs';
import { sameInstance } from './windows-shared-bridge.mjs';
import { inspectLocalProcess } from './windows-shared-peer.mjs';
import { publish, registryReader } from './windows-shared-registry.mjs';
import { startWindowsSession } from './windows-shared-session.mjs';

const parent=new AbortController();
process.once('disconnect',()=>parent.abort());
if(!process.connected||process.platform!=='win32'||process.env.CODEX_APP_SERVER_WS_URL||
    process.env.CODEX_APP_SERVER_FORCE_CLI==='1')throw Error('Invalid shared host environment');
const me=await inspectLocalProcess(process.pid);
if(!me.session)throw Error('Interactive login required');
const key=createHash('sha256').update(installRoot.toLowerCase()).digest('hex');
const lock=createServer(socket=>socket.destroy());
lock.listen('\\\\.\\pipe\\tailagent-shared-'+key);
await once(lock,'listening');
const generation=randomUUID();
const relay=registryReader('relay');
let session, state={phase:'starting',message:'正在检查 Windows 桌面和共享服务。'};
let pending=Promise.resolve();
function heartbeat(){
  const status={...state,at:Date.now(),generation,pid:me.pid};
  pending=pending.then(()=>publish('status',status)).catch(()=>{});
  return pending;
}
const clock=setInterval(()=>{
  if(session)state=session.connected()?{phase:'ready'}:
    {phase:'disconnected',message:'桌面连接已断开，请检查 Codex 或重新登录 Windows。'};
  void heartbeat();
},2000);
try {
  await heartbeat();
  await publish('host',{me,generation,protocol:1});
  session=await startWindowsSession({
    signal:parent.signal,records:localPath('submissions'),
    async authorizeRelay(peer){
      if(peer.executable!==me.executable||peer.session!==me.session)return false;
      return sameInstance(peer,await relay().catch(()=>null));
    },
    report(phase,message){
      state={phase,message};
      void heartbeat();
    }
  });
  const {bridge,upstream,desktop,service}=session;
  await publish('endpoint',{generation,me,upstream,desktop,url:bridge.url});
  if(process.connected)process.disconnect();
  if(service.exitCode===null&&service.signalCode===null)await once(service,'exit');
  state={phase:'failed',message:'Windows 共享服务已退出，请检查 Codex 后重新启动 Relay。'};
} catch {
  state={phase:'failed',message:'未能建立 Windows 共享连接。请检查账号、桌面实例和会话写锁。',stage:state.phase};
} finally {
  clearInterval(clock);
  await heartbeat();
  if(process.connected)process.disconnect();
  lock.close();
}
