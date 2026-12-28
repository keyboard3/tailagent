// Interactive Windows pilot. No HTTP listener, scheduled installation or chat writes.
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeFileSync, statSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOwnerHost } from '../src/owner-host.mjs';
import { checkReceipts } from '../src/owner-mode.mjs';
import { discoverWindowsDesktop, sameWindowsDesktop } from '../src/windows-desktop.mjs';
import { checkDesktopIdle } from '../src/owner-idle.mjs';
import { startHandoff } from '../src/owner-handoff.mjs';
import { accountKey } from '../src/owner-session.mjs';
import { identity } from '../src/windows-browser.mjs';
import { openWindowsBridge, sameInstance } from '../src/windows-shared-bridge.mjs';
import { inspectLocalProcess } from '../src/windows-shared-peer.mjs';
import { createGateway } from '../src/gateway.mjs';
import { createTransport } from '../src/transport.mjs';

const [mode, records] = process.argv.slice(2);
if (process.platform !== 'win32' || !['--preflight','--switch','--roundtrip'].includes(mode) ||
    !records || !statSync(records).isDirectory() || process.env.CODEX_APP_SERVER_FORCE_CLI === '1' ||
    process.env.CODEX_APP_SERVER_WS_URL) throw Error('请从独立交互任务启动，并指定现有提交记录目录。');
const host = createOwnerHost();
const home = homedir();
let service, bridge, client, desktop, launched, phase, diagnostic;
function report(stage,details={}) {
  phase=stage;
  writeFileSync('pilot.json',JSON.stringify({stage,at:Date.now(),...details}));
}
async function testPort() {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}
async function check() {
  report('inspect');
  const me=await inspectLocalProcess(process.pid);
  const initial=await host.inspect();
  if (!me.session || !initial.running || !initial.instance ||
      Number(initial.instance.split(':')[1])!==me.session) throw Error('desktop');
  const source=await discoverWindowsDesktop();
  const [mainPid, writerPid]=source.generation.split('/').map(Number);
  if (mainPid!==Number(initial.instance.split(':')[2])||source.executable!==initial.executable)throw Error('desktop identity');
  const executable=initial.executable;
  const app=join(dirname(dirname(executable)),'ChatGPT.exe');
  if(!statSync(app).isFile())throw Error('desktop entry');
  report('starting-service');
  const port=await testPort();
  const token=randomBytes(32).toString('hex');
  const digest=createHash('sha256').update(token).digest('hex');
  service=spawn(executable,['app-server','--listen','ws://127.0.0.1:'+port,
    '--ws-auth','capability-token','--ws-token-sha256',digest,
    '-c','features.prefer_mxc=true','-c','plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true'],
    {cwd:home,windowsHide:true,stdio:'ignore'});
  await once(service,'spawn');
  const upstream=await inspectLocalProcess(service.pid);
  if(upstream.executable.toLowerCase()!==executable.toLowerCase())throw Error('service identity');
  const live=()=>service.exitCode===null && service.signalCode===null;
  report('binding');
  bridge=await openWindowsBridge({port,token,upstream,authorize:async peer=>{
    if(!live())return false;
    if(sameInstance(peer,me))return true;
    if(!launched || peer.executable.toLowerCase()!==app.toLowerCase() || peer.session!==me.session)return false;
    if(desktop)return sameInstance(peer,desktop);
    const info=await host.inspect();
    if(!info.instance?.endsWith(':'+me.session+':'+peer.pid+':'+peer.started) || info.executable!==executable)return false;
    desktop=peer;
    return true;
  }});
  service.once('exit',()=>bridge.close());
  client=createTransport(bridge,{sharedOnly:true,timeoutMs:15000});
  report('checking-account');
  const expected=accountKey(await identity(client));
  const reader=createTransport(bridge,{historyOnly:true,timeoutMs:15000});
  try {
    if(!await checkReceipts(reader,records))throw Error('unconfirmed');
  } finally {reader.close()}
  const connected=()=>live() && !!desktop && bridge.connected(desktop);
  diagnostic=createGateway({socket:bridge,guard:async()=>({ok:false}),sharedGuard:async()=>({ok:connected()}),
    sharedAvailable:async()=>connected(),identity,timeoutMs:15000});
  report('checking-history');
  const list=await diagnostic.list();
  if(!Array.isArray(list.threads))throw Error('history');
  if(mode==='--preflight'){report('preflight-ok',{threads:list.threads.length});return}
  report('checking-idle');
  let step='idle';
  const observedHost={...host,async requestQuit(info){
    step='quit';
    if(!await sameWindowsDesktop(source))throw Error('desktop changed');
    const result=await host.requestQuit(info);
    if(result.requested){
      step='exit-check';
      // Give the app time to release its main window and child processes before sampling.
      await sleep(1800);
    }
    return result;
  }};
  const handoff=startHandoff({host:observedHost,local:true,bound:expected,
    idle:options=>checkDesktopIdle({...options,requiredWriterPid:writerPid}),
    async probe(info,inspect){
      if(info.instance!==initial.instance||info.executable!==executable)throw Error('changed');
      const history=createTransport(bridge,{historyOnly:true,timeoutMs:15000});
      try {
        if(!await checkReceipts(history,records))return {idle:false,reason:'有待确认的提交'};
      }finally{history.close()}
      return inspect(client,await identity(client));
    },
    checkReady(){if(!live()||!bridge.connected(me))throw Error('service changed')},
    async activate(info){
      step='account';
      if(info.executable!==executable||accountKey(await identity(client))!==expected)throw Error('account changed');
      step='recheck';
      if((await host.inspect()).running)throw Error('already running');
      report('launching');
      step='desktop-start';
      const child=spawn(app,[],{env:{...process.env,CODEX_APP_SERVER_WS_URL:bridge.url},cwd:home,stdio:'ignore'});
      await once(child,'spawn').catch(error=>{step='launch-'+error.code;throw error});
      child.unref();
      launched=true;
      step='handshake';
      for(let i=0;i<90&&!connected();i++)await sleep(500);
      if(!connected())throw Error('no connection');
      return true;
    }});
  const observe=setInterval(()=>{if(!launched)report(handoff.phase,{reason:handoff.message})},2000);
  try {
    if(!await handoff.done){report('blocked',{reason:handoff.message,step,launched:!!launched});return}
  }finally{clearInterval(observe)}
  report('checking-shared');
  await sleep(3500);
  const confirmed=await diagnostic.list();
  if(!connected() || accountKey(await diagnostic.shared.identity())!==expected)throw Error('not connected');
  const evidence={desktopPid:desktop.pid,serverPid:upstream.pid,threads:confirmed.threads.length};
  report('shared',evidence);
  if(mode!=='--roundtrip')return;
  // Keep the bridge alive until the exact verified desktop is idle and has exited.
  await sleep(12000);
  for (;;) {
    const info=await host.inspect();
    if (!info.instance?.endsWith(':'+desktop.session+':'+desktop.pid+':'+desktop.started) ||
        !connected() || accountKey(await identity(client))!==expected)throw Error('desktop changed');
    const idle=await checkDesktopIdle({host,client,account:await identity(client),instance:info.instance,requiredWriterPid:upstream.pid});
    if(!idle.idle){report('waiting-to-restore',{...evidence,reason:idle.reason});await sleep(5000);continue}
    const result=await host.requestQuit({...info,witnesses:idle.witnesses});
    if(!result.requested)throw Error('restore refused');
    break;
  }
  report('restoring',evidence);
  await sleep(2200);
  for(let i=0;i<20 && (await host.inspect()).running;i++)await sleep(800);
  if((await host.inspect()).running||connected())throw Error('still running');
  await host.reopen();
  for(let i=0;i<20;i++){
    await sleep(1200);
    const native=await discoverWindowsDesktop().catch(()=>null);
    if(native && native.session==='interactive' && native.executable===executable){
      launched=false;
      report('restored',{...evidence,nativePid:Number(native.generation.split('/')[0])});
      return;
    }
  }
  throw Error('desktop recovery pending');
}
try {await check()}
catch(error){report('failed',{atStage:phase,launched:!!launched,code:error.code||error.statusCode||'check'})}
finally{
  diagnostic?.close();
  client?.close();
  if(!launched){
    bridge?.close();
    if(service?.pid && service.exitCode===null)service.kill();
  }
}
