import {localPath} from './install-root.mjs'
import {readFile} from 'node:fs/promises';
import {createAllowedPins} from './pinned-accounts.mjs';
import {createPush} from './push.mjs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createGuard,wake} from './guard.mjs';
import {createGateway} from './gateway.mjs';
import {mobileServer} from './http.mjs';
import {createOwnerMode,readHistoryPolicy} from './owner-mode.mjs';
import {ownerRecovery} from './owner-recovery.mjs';
import {createServeIdentity} from './owner-identity.mjs';
import {createWebProcess} from './web-process.mjs';
import {managementClient} from './maintenance.mjs';

import {inspectDesktop} from './desktop.mjs';
import {identity} from './windows-browser.mjs';
import {createWindowsBrowser} from './windows-browser.mjs';
import {prepareWindowsTailnet} from './windows-tailnet.mjs';
import {createWindowsConnection} from './windows-connection.mjs';
import {warmDesktopCheck} from './owner-host.mjs';
import {warmWindowsLock} from './windows-lock.mjs';

async function startPush(gateway,owner) {
  try {
    return await createPush({
      gateway,owner,root:localPath('push'),
      subject:process.env.MOBILE_PUSH_SUBJECT || 'https://github.com/keyboard3/tailagent/issues'
    });
  } catch {
    console.warn('通知服务启动失败，请检查本地通知配置和存储权限。会话服务继续运行。');
  }
}

async function macRuntime(web) {
  const socket=join(homedir(),'.codex','app-server-control','app-server-control.sock');
  let allowedPins;
  let allowPinnedSend=false;
  try {
    const config=JSON.parse(await readFile(localPath('pinned-accounts.json'),'utf8'));
    if (!/^state_[0-9]+\.sqlite$/.test(config.database)) throw new Error();
    allowedPins=createAllowedPins({database:join(homedir(),'.codex',config.database),accounts:config.accounts});
    if (!allowedPins) throw new Error();
    allowPinnedSend=config.allowPinnedSend === true;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('双账号置顶配置不可用，仅显示当前账号可见的会话。');
  }
  const sharedAvailable=async()=>{
    const result=await inspectDesktop(socket);
    return result.mode==='shared' && Number.isSafeInteger(result.serverPid);
  };
  const gateway=createGateway({socket,guard:createGuard(socket),sharedGuard:createGuard(socket,{sharedOnly:true}),
    sharedAvailable,identity,wake,allowedPins,allowPinnedSend});
  const owner=process.platform==='darwin'?createOwnerMode({gateway,currentAccountOnly}):undefined;
  const push=await startPush(gateway,owner);
  return {
    server:mobileServer(gateway,{
      tailnetHost:process.env.MOBILE_TAILNET_HOST,push,listWatchRoot:join(homedir(),'.codex'),owner,web,maintenance
    }),
    owner,
    close() { push?.close(); gateway.close(); }
  };
}

async function windowsRuntime(web) {
  const tailnet=process.argv.includes('--tailscale') ? await prepareWindowsTailnet() : null;
  const connection=createWindowsConnection();
  const gateway=createWindowsBrowser(connection);
  const recovery=ownerRecovery({platformKey:createServeIdentity(tailnet?.host).platformKey});
  const owner=createOwnerMode({gateway,recovery,currentAccountOnly});
  const push=await startPush(gateway,owner);
  return {
    owner,server:mobileServer(gateway,{windows:true,tailnetHost:tailnet?.host,owner,web,maintenance,push}),
    onReady() {
      void owner.restore();
      connection.warm();
      warmWindowsLock();
      warmDesktopCheck();
      if(!supervised)tailnet?.start();
    },
    async close() {
      push?.close();
      await Promise.all([tailnet?.stop(),connection.close()]);
    }
  };
}

const currentAccountOnly=await readHistoryPolicy();
const web=createWebProcess({windows:process.platform==='win32'});
const supervised=process.argv.includes('--supervised') && !!process.send;
const maintenance=supervised?managementClient(process,web):undefined;
const {server,close,onReady,owner}=process.platform==='win32' ? await windowsRuntime(web) : await macRuntime(web);
if (!await web.restart()){
  if(supervised)throw Error('网页子进程启动失败。')
  console.warn('网页服务启动失败，执行服务继续运行。')
}
function report(type) {
  if(supervised && process.connected)process.send({type},()=>{});
}
server.once('error',async error=>{
  console.error('Relay listen failed',error.code);
  report('listen-failed');
  await Promise.allSettled([web.close(),close()]);
  if(process.connected)process.disconnect();
  process.exitCode=1;
});
server.listen(4327,'127.0.0.1',()=>{
  console.log('TailAgent · http://127.0.0.1:4327');
  console.log('连接手机 · http://127.0.0.1:4327/#connect');
  onReady?.();
  report('listening');
});
let stopping=false;
async function shutdown(maintenance=false){
  if(stopping)return;
  stopping=true;
  try{await owner?.close({maintenance})}catch(error){
    stopping=false;
    report(error.cleanupFailed?'blocked':'busy');
    if(!maintenance)console.error('主控任务或交接未完成，暂不关闭 Relay。');
    return;
  }
  report('draining');
  server.close();
  const grace=setTimeout(()=>server.closeAllConnections(),1500);
  grace.unref();
  try{await Promise.all([web.close(),close()])}catch{
    console.error('无法确认 Relay 子进程已退出。');
    process.exitCode=1;
  }
  if(process.connected)process.disconnect();
}
if(supervised)process.on('message',async message=>{
  if(message?.type!=='drain')return
  if(!await maintenance.authorized(message.approval)){report('denied');return}
  void shutdown(true)
});
for(const event of ['SIGINT','SIGTERM'])process.on(event,()=>void shutdown());
