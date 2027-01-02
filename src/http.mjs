import {createServer} from 'node:http';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {localPath} from './install-root.mjs'
import {createHistoryStreams} from './history-streams.mjs';
import {createWindowsStreams} from './windows-streams.mjs';
import {createListStream} from './list-stream.mjs';
import {createServeIdentity} from './owner-identity.mjs';
import {createDevices} from './devices.mjs';
import {join} from 'node:path';
import {createWebAssets} from './web-assets.mjs';
import {createWebProcess} from './web-process.mjs';
import {createRoutes} from './http-routes.mjs';
import {createFirstConnection} from './first-connection.mjs';
import {createRemoteWorkspace} from './remote-workspace.mjs';
import {createRemoteWindows} from './remote-windows.mjs';
import {sourceId} from './build-identity.mjs';

// A staged route switch keeps the original listener and its shared services.
const backendId=sourceId(fileURLToPath(new URL('.',import.meta.url)));

export function mobileServer(gateway, {
  owner,
  workspace,
  startup,
  identifyOwner,
  remoteWorkspace,
  connectionOptions,
  deviceOptions,
  maintenance,
  dist=fileURLToPath(new URL('../dist/',import.meta.url)),
  records=localPath('submissions'), interval=850, tailnetHost, push, ios, listWatchRoot, diagnostics, windows=false, web
}={}) {
  if (tailnetHost !== undefined && !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:10443$/.test(tailnetHost))
    throw new Error('无效的 Tailscale 主机名或端口');
  if (diagnostics && (gateway || push || ios || tailnetHost)) throw new Error('诊断模式仅限本机，不能接入业务服务。');
  if (windows && diagnostics) throw new Error('Windows 不支持此诊断模式。');
  const windowsEvents=windows && !workspace && createWindowsStreams();
  const identify=identifyOwner??createServeIdentity(tailnetHost);
  ios?.start(identify);
  const devices=owner&&tailnetHost&&createDevices({owner,workspace,windows,host:tailnetHost,...deviceOptions});
  const subscribe = !windows && !diagnostics && createHistoryStreams(gateway,interval);
  const subscribeList = !windows && !diagnostics && createListStream(gateway,listWatchRoot);
  const serveAsset=web?.serveAsset??createWebAssets({dist,windows,diagnostics});
  // These objects belong to the listener, never to an individual release.
  const firstConnection=!diagnostics && createFirstConnection({...connectionOptions,gateway,owner,tailnetHost});
  if (!diagnostics && owner && tailnetHost && (windows ? process.platform === 'win32' : process.platform === 'darwin')) {
    remoteWorkspace ??= createRemoteWorkspace({directory:localPath('remote-workspace'),hermesDestination:owner.hermesDestination,
      windowsStatus:windows ? createRemoteWindows(tailnetHost) : undefined});
  }
  const shared={gateway,owner,workspace,startup,maintenance,records,tailnetHost,push,ios,diagnostics,windows,firstConnection,remoteWorkspace,
    backendId,windowsEvents,identify,devices,subscribe,subscribeList,uploads:{count:0}};
  let current={web,createRoutes,handle:createRoutes({...shared,web,serveAsset})};
  let staged,closed=false;
  const server=createServer({requestTimeout:15000},async (req,res)=>{
    const token=req.headers['x-tailagent-probe'];
    let route=current;
    if(token!==undefined){
      if(!staged?.ready || token!==staged.id || req.method!=='GET' || req.socket.remoteAddress!=='127.0.0.1'){
        res.writeHead(404).end();
        return;
      }
      route=staged.next;
      res.setHeader('X-TailAgent-Probed','1');
      delete req.headers['x-tailagent-probe'];
    }
    // Pin the handler for this request. An open stream never changes owner.
    const selected=route;
    selected.inFlight=(selected.inFlight??0)+1;
    try{
      await selected.handle(req,res);
    }catch{
      if(!res.headersSent)res.writeHead(503);
      res.end();
    }finally{
      selected.inFlight--;
      if(!selected.inFlight && selected.retired)void selected.web?.close();
    }
  });
  function retire(route){
    route.retired=true;
    if(!route.inFlight)void route.web?.close();
  }
  server.stageRelease=async (id,root,webOnly=false)=>{
    if(closed||staged||!web)throw Error('Release not available');
    const next={web:createWebProcess({dist:join(root,'dist'),windows})};
    const trial={id,next,old:current};
    staged=trial;
    try{
      next.createRoutes=webOnly?current.createRoutes:
        (await import(pathToFileURL(join(root,'src','http-routes.mjs')).href)).createRoutes;
      if(staged!==trial)throw Error('Release cancelled');
      next.handle=next.createRoutes({...shared,web:next.web,serveAsset:next.web.serveAsset});
      if(typeof next.handle!=='function'||staged!==trial||!await next.web.restart()||staged!==trial)
        throw Error('Release not ready');
      trial.ready=true;
    }catch(error){
      server.finishRelease(id,false);
      throw error;
    }
  };
  server.activateRelease=id=>{
    if(!staged?.ready||staged.id!==id||closed)return false;
    current=staged.next;
    return true;
  };
  server.finishRelease=(id,commit)=>{
    if(!staged||staged.id!==id)return;
    const {old,next}=staged;
    staged=undefined;
    if(!commit)current=old;
    retire(current===old?next:old);
  };
  server.once('close',()=>{
    closed=true;
    if(staged)server.finishRelease(staged.id,false);
    if(current.web!==web)void current.web?.close();
    devices?.close();
  });
  return server;
}
