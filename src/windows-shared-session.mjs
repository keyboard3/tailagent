import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { localPath } from './install-root.mjs';
import { statSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOwnerHost } from './owner-host.mjs';
import { hasPendingShared } from './shared-workspace.mjs';
import { checkReceipts } from './owner-mode.mjs';
import { discoverWindowsDesktop, sameWindowsDesktop } from './windows-desktop.mjs';
import { checkDesktopIdle } from './owner-idle.mjs';
import { startHandoff } from './owner-handoff.mjs';
import { accountKey } from './owner-session.mjs';
import { identity } from './windows-browser.mjs';
import { openWindowsBridge, sameInstance } from './windows-shared-bridge.mjs';
import { inspectLocalProcess } from './windows-shared-peer.mjs';
import { createTransport } from './transport.mjs';

export function windowsSharedDesktopEnv(env, bridgeUrl) {
  return {
    ...env,
    CODEX_APP_SERVER_WS_URL: bridgeUrl,
    // 共享服务早于桌面端启动，由桌面端按会话传递浏览器访问配置。
    CODEX_APP_SERVER_USE_LOCAL_DAEMON: '1',
  };
}

async function testPort() {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}
export async function startWindowsSession({records, authorizeRelay, report, signal, priorAccount, priorDesktop, enabled=async()=>true}) {
  if (process.platform !== 'win32' || !records || !signal ||
      typeof authorizeRelay !== 'function' || typeof report !== 'function' ||
      process.env.CODEX_APP_SERVER_FORCE_CLI === '1' || process.env.CODEX_APP_SERVER_WS_URL) {
    throw Error('无法确认共享服务启动配置。');
  }
  const host = createOwnerHost();
  const home = homedir();
  let service, bridge, client, desktop, recovery, launched = false, ready = false;
  try {
    report('inspect', '正在核对桌面安装和进程。');
    const me=await inspectLocalProcess(process.pid);
    const initial=await host.inspect();
    if (!me.session || (initial.running && Number(initial.instance?.split(':')[1]) !== me.session)) {
      throw Error('desktop');
    }
    const executable = initial.executable;
    // A surviving managed window has no private app-server child to discover.
    const managed=initial.running && priorDesktop && priorDesktop.session===me.session &&
      initial.instance?.endsWith(':'+me.session+':'+priorDesktop.pid+':'+priorDesktop.started) &&
      sameInstance(priorDesktop,await inspectLocalProcess(priorDesktop.pid));
    const source = initial.running && !managed ? await discoverWindowsDesktop() : null;
    const original=async()=>managed ? (await host.inspect()).instance===initial.instance && await host.writersReleased()
      : source && await sameWindowsDesktop(source);
    const [mainPid, writerPid] = source?.generation.split('/').map(Number) ?? [];
    if (source && (source.session !== 'interactive' || source.executable !== executable ||
        mainPid !== Number(initial.instance.split(':')[2]))) throw Error('desktop identity');
    const app=join(dirname(dirname(executable)),'ChatGPT.exe');
    if(!statSync(app).isFile())throw Error('desktop entry');
    report('starting-service', '正在启动共享服务。');
    const port=await testPort();
    const token=randomBytes(32).toString('hex');
    const digest=createHash('sha256').update(token).digest('hex');
    service=spawn(executable,['app-server','--listen','ws://127.0.0.1:'+port,
      '--ws-auth','capability-token','--ws-token-sha256',digest,
      '-c','features.prefer_mxc=true','-c','plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true'],
      {cwd:home,windowsHide:true,stdio:'ignore'});
    let handoff;
    function disconnected() {
      if (handoff?.cancellable) handoff.cancel();
      bridge?.close();
    }
    service.on('error', disconnected);
    service.once('exit', disconnected);
    await once(service,'spawn');
    const upstream=await inspectLocalProcess(service.pid);
    if(upstream.session !== me.session || upstream.executable.toLowerCase()!==executable.toLowerCase())throw Error('service identity');
    const live=()=>service.exitCode===null && service.signalCode===null;
    const connected = () => live() && !!desktop && bridge.connected(desktop);
    report('binding', '正在建立本地共享连接。');
    bridge=await openWindowsBridge({port,token,upstream,onDisconnect(peer){
      if(sameInstance(peer,desktop)&&!connected())bridge.disconnectExcept(me,desktop);
    },authorize:async peer=>{
      if(!live())return false;
      if(sameInstance(peer,me))return true;
      if (peer.session !== me.session) return false;
      if (peer.executable.toLowerCase() !== app.toLowerCase()) {
        return ready && connected() && await authorizeRelay(peer) === true && connected();
      }
      if (!launched) return false;
      if(desktop)return sameInstance(peer,desktop);
      const info=await host.inspect();
      if(!info.instance?.endsWith(':'+me.session+':'+peer.pid+':'+peer.started) || info.executable!==executable)return false;
      if (desktop) return sameInstance(peer, desktop);
      desktop=peer;
      return true;
    }});
    if (!live()) throw Error('service exited');
    client=createTransport(bridge,{sharedOnly:true,timeoutMs:15000});
    report('checking-account', '正在核对账号和提交记录。');
    const expected=accountKey(await identity(client));
    if(priorAccount && expected!==priorAccount)throw Error('account changed');
    async function receiptsConfirmed() {
      const reader = createTransport(bridge, {historyOnly:true, timeoutMs:15000});
      try {
        return !await hasPendingShared(records) && await checkReceipts(reader, records) && await checkReceipts(reader,localPath('owner-submissions'));
      }
      finally { reader.close(); }
    }
    async function launchDesktop() {
      if(!await enabled())throw Error('paused');
      const current=await host.inspect();
      if(current.running || current.executable!==executable || !live() || !bridge.connected(me))throw Error('desktop changed');
      signal.throwIfAborted();
      report('launching', '正在启动共享桌面。');
      desktop=undefined;
      const child=spawn(app,[],{env:windowsSharedDesktopEnv(process.env,bridge.url),cwd:home,stdio:'ignore'});
      child.on('error', () => {});
      await once(child,'spawn');
      launched=true;
      child.unref();
      for(let i=0;i<90&&live()&&!connected();i++)await sleep(500);
      if(!connected())throw Error('no connection');
    }
    async function reconnect() {
      if(!live())throw Error('service exited');
      ready=false;
      const probe=createTransport(bridge,{sharedOnly:true,timeoutMs:15000});
      try {
        if(accountKey(await identity(probe))!==expected || !await receiptsConfirmed())throw Error('unconfirmed');
        if(!connected()) {
          // A transient socket loss must not start a second Desktop. Only the
          // original peer can reconnect until its process is confirmed gone.
          const info=await host.inspect();
          if(info.running)throw Error('desktop still running');
          if(accountKey(await identity(probe))!==expected)throw Error('account changed');
          await launchDesktop();
          await sleep(3500);
        }
        if(!connected() || accountKey(await identity(probe))!==expected || !connected())throw Error('not connected');
        ready=true;
      } finally { probe.close(); }
    }
    recovery={bridge, upstream, connected:()=>ready&&connected(), get desktop(){return desktop},
      service,live,reconnect,expected};
    const observedHost = {
      ...host,
      async reopen() {
        if (launched || !await enabled()) throw Error('desktop launch pending or paused');
        return host.reopen();
      },
      async requestQuit(info) {
        if (!await enabled() || !await original() || !live() || !bridge.connected(me)) {
          throw Error('desktop changed');
        }
        const account=await identity(client);
        if(accountKey(account)!==expected||!await receiptsConfirmed())throw Error('account changed');
        const final=await checkDesktopIdle({client,account,host,instance:info.instance,requiredWriterPid:writerPid});
        if(!final.idle||!live()||!bridge.connected(me)||!await enabled()||!await original())throw Error('activity changed');
        signal.throwIfAborted();
        const result = await host.requestQuit({...info,witnesses:final.witnesses});
        if (result.requested) {
          // Give the app time to release its main window and child processes before sampling.
          await sleep(1800);
        }
        return result;
      }
    };
    handoff=startHandoff({host:observedHost,local:true,bound:expected,limit:Infinity,
      idle:options=>checkDesktopIdle({...options,requiredWriterPid:writerPid}),
      async probe(info,inspect){
        if(!await enabled())throw Error('paused');
        if ((!source&&!managed) || info.instance !== initial.instance || info.executable !== executable ||
            !live() || !bridge.connected(me)) throw Error('changed');
        if (!await receiptsConfirmed()) return {idle:false, reason:'有待确认的提交。'};
        return inspect(client,await identity(client));
      },
      checkReady(){if(!live()||!bridge.connected(me))throw Error('service changed')},
      async activate(info){
        signal.throwIfAborted();
        if (!await receiptsConfirmed()) throw Error('unconfirmed');
        if(info.executable!==executable||accountKey(await identity(client))!==expected)throw Error('account changed');
        await launchDesktop();
        return true;
      }});
    const cancel=()=>{if(handoff.cancellable)handoff.cancel()};
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted)cancel();
    const observe = setInterval(() => {
      if (!launched) report(handoff.phase, handoff.message);
    }, 2000);
    try {
      if (!await handoff.done) throw Error('handoff failed');
    } finally {
      signal.removeEventListener('abort',cancel);
      clearInterval(observe);
    }
    report('checking-shared', '正在确认桌面连接和账号。');
    await sleep(3500);
    if (!connected() || accountKey(await identity(client)) !== expected || !connected()) {
      throw Error('not connected');
    }
    ready = true;
    report('shared', '桌面已连接共享服务。');
    return recovery;
  } catch {
    ready = false;
    if (!launched) {
      bridge?.close();
      // No Desktop or Relay has been admitted yet. Only the probe client
      // has used this private server, which cannot have accepted a turn.
      if(service?.pid && service.exitCode===null)service.kill();
    }
    const message = launched ? '共享确认失败，请检查桌面连接。' : '共享切换已停止，请检查桌面状态。';
    report('failed', message);
    if(launched)return recovery;
    throw Error(message);
  } finally {
    client?.close();
  }
}
