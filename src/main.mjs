import {localPath} from './install-root.mjs'
import {readFile} from 'node:fs/promises';
import {createAllowedPins} from './pinned-accounts.mjs';
import {createPush} from './push.mjs';
import {createIOSNotifications} from './ios-notifications.mjs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createGuard,wake} from './guard.mjs';
import {createGateway} from './gateway.mjs';
import {mobileServer} from './http.mjs';
import {createOwnerMode,readHistoryPolicy} from './owner-mode.mjs';
import {createWebProcess} from './web-process.mjs';
import {managementClient} from './maintenance.mjs';

import {createMacSharedStartup} from './mac-shared-startup.mjs';
import {createSharedWorkspace} from './shared-workspace.mjs';
import {relayPort} from './relay-port.mjs';
import {identity} from './windows-browser.mjs';
import {prepareWindowsTailnet} from './windows-tailnet.mjs';
import {createOwnerHost} from './owner-host.mjs';
import {createWindowsSharedStartup} from './windows-shared-startup.mjs';
import {createWindowsSharedGuard} from './windows-shared-guard.mjs';
import {warmWindowsLock} from './windows-lock.mjs';

async function startPush(gateway,owner,workspace) {
  try {
    const push=await createPush({
      gateway,owner,workspace,root:localPath('push'),
      subject:process.env.MOBILE_PUSH_SUBJECT || 'https://github.com/keyboard3/tailagent/issues'
    });
    owner?.setHermesPush(push.hermes);
    return push;
  } catch {
    console.warn('通知服务启动失败，请检查本地通知配置和存储权限。会话服务继续运行。');
  }
}

async function macRuntime(web) {
  const socket=join(homedir(),'.codex','app-server-control',
    process.argv.includes('--mac-shared-login')?'tailagent.sock':'app-server-control.sock');
  let allowedPins;
  let allowPinnedSend=false;
  let allowSharedPinWrites=false;
  let allowSharedPinSession=false;
  try {
    const config=JSON.parse(await readFile(localPath('pinned-accounts.json'),'utf8'));
    if (!/^state_[0-9]+\.sqlite$/.test(config.database)) throw new Error();
    allowedPins=createAllowedPins({database:join(homedir(),'.codex',config.database),accounts:config.accounts});
    if (!allowedPins) throw new Error();
    allowPinnedSend=config.allowPinnedSend === true;
    allowSharedPinWrites=config.allowSharedPinWrites === true && config.accounts.length === 2;
    allowSharedPinSession=allowSharedPinWrites && config.allowSharedPinSession === true;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('双账号置顶配置不可用，仅显示当前账号可见的会话。');
  }
  const mac=process.platform==='darwin';
  const startup=createMacSharedStartup({socket});
  const sharedAvailable=()=>startup.available();
  const gateway=createGateway({socket,guard:createGuard(socket),sharedGuard:createGuard(socket,{sharedOnly:true}),
    sharedAvailable,identity,wake,allowedPins,allowPinnedSend,allowSharedPinWrites,allowSharedPinSession});
  const owner=mac?createOwnerMode({gateway,currentAccountOnly,sharedWorkspace:true}):undefined;
  const workspace=mac?createSharedWorkspace({gateway,records:localPath('submissions')}):undefined;
  const ios=mac ? await createIOSNotifications({
    root:localPath('ios-push'), shared:gateway.shared, workspace
  }).catch(()=>console.warn('iOS 通知服务启动失败，会话服务继续运行。')) : undefined;
  const push=await startPush(gateway,owner,workspace);
  return {
    server:mobileServer(gateway,{
      tailnetHost:process.env.MOBILE_TAILNET_HOST,push,ios,listWatchRoot:join(homedir(),'.codex'),owner,web,maintenance,workspace,startup
    }),
    owner,
    onReady() { if(mac)startup.start(); },
    close() { startup.close(); ios?.close(); push?.close(); gateway.close(); }
  };
}

async function windowsRuntime(web) {
  const tailnet=process.argv.includes('--tailscale') ? await prepareWindowsTailnet() : null;
  const startup=createWindowsSharedStartup({launch:supervised||process.argv.includes('--windows-shared-login')});
  const host=createOwnerHost();
  const sharedGuard=createWindowsSharedGuard({snapshot:startup.snapshot,owners:host.owners});
  const gateway=createGateway({socket:startup.socket,guard:sharedGuard,sharedGuard,windowsIndexHome:homedir(),
    sharedAvailable:startup.available,identity,timeoutMs:15000});
  const owner=createOwnerMode({gateway,host,currentAccountOnly,sharedWorkspace:true});
  const handle=createSharedWorkspace({gateway,records:localPath('submissions')});
  const workspace=(...args)=>{
    if(stopping)throw Object.assign(Error('正在维护，请稍后重试。'),{statusCode:503});
    return handle(...args);
  };
  const push=await startPush(gateway,owner);
  return {
    busy:()=>handle.busy()||gateway.shared.pending,
    owner,server:mobileServer(gateway,{windows:true,tailnetHost:tailnet?.host,owner,web,maintenance,push,workspace,startup}),
    onReady() {
      startup.start();
      warmWindowsLock();
      if(!supervised)tailnet?.start();
    },
    async close() {
      startup.close();
      push?.close();
      gateway.close();
      await tailnet?.stop();
    }
  };
}

const currentAccountOnly=await readHistoryPolicy();
const web=createWebProcess({windows:process.platform==='win32'});
const supervised=process.argv.includes('--supervised') && !!process.send;
const maintenance=supervised?managementClient(process,web,{listener:()=>server}):undefined;
const {server,close,onReady,owner,busy}=process.platform==='win32' ? await windowsRuntime(web) : await macRuntime(web);
if (!await web.restart()){
  if(supervised)throw Error('网页子进程启动失败。')
  console.warn('网页服务启动失败，执行服务继续运行。')
}
function report(type) {
  if(supervised && process.connected)process.send({type,hotRoutes:type==='listening'},()=>{});
}
server.once('error',async error=>{
  console.error('Relay listen failed',error.code);
  report('listen-failed');
  await Promise.allSettled([web.close(),close()]);
  if(process.connected)process.disconnect();
  process.exitCode=1;
});
server.listen(relayPort,'127.0.0.1',()=>{
  console.log(`TailAgent · http://127.0.0.1:${relayPort}`);
  console.log(`连接手机 · http://127.0.0.1:${relayPort}/#connect`);
  onReady?.();
  report('listening');
});
let stopping=false;
async function shutdown(maintenance=false){
  if(stopping)return;
  stopping=true;
  try{
    if(busy?.())throw Error('Shared requests pending');
    await owner?.close({maintenance})
  }catch(error){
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
