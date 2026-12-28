import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { inspectLoopbackPeer } from './windows-shared-peer.mjs';

const host = '127.0.0.1';
const endpoints = new WeakMap();
export function bridgeUrl(bridge) { return endpoints.get(bridge); }
export function sameInstance(a,b) {
  return !!a && !!b && Number.isSafeInteger(a.pid) && a.pid > 0 && a.pid === b.pid &&
    typeof a.started === 'string' && !!a.started && a.started === b.started &&
    Number.isInteger(a.session) && a.session === b.session &&
    typeof a.executable === 'string' && !!a.executable && a.executable === b.executable;
}

// The Desktop client can supply a URL but cannot set a capability header.
// Authenticate both TCP endpoints before writing any bytes to the official server.
export async function openWindowsBridge({ port, token, upstream, authorize, onDisconnect, inspect = inspectLoopbackPeer }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(token) ||
      !sameInstance(upstream,upstream) || typeof authorize !== 'function') throw Error('无效共享连接配置。');
  const route = '/rpc/' + randomBytes(24).toString('hex');
  const sockets = new Set();
  const peers = new Map();
  const server = createServer({headersTimeout:8000, requestTimeout:9000, maxHeaderSize:8192},
    (_req,res)=>res.writeHead(403,{Connection:'close'}).end());
  server.maxConnections = 24;
  let closed = false;
  server.on('connection',socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    socket.setTimeout(12000,()=>socket.destroy());
  });
  server.on('upgrade',async(req,client,head)=>{
    client.pause();
    let target;
    const stop = () => { client.destroy(); target?.destroy(); };
    client.once('error',stop).once('close',stop);
    try {
      const key = req.headers['sec-websocket-key'];
      if (closed || client.remoteAddress !== host || client.localAddress !== host ||
          req.method !== 'GET' || req.url !== route || req.headers.host !== host+':'+server.address().port ||
          req.headers.origin !== undefined || req.headers.authorization !== undefined ||
          req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
          !/^[a-zA-Z0-9+/]{22}==$/.test(key) || head.length) return stop();
      const peer = await inspect(client);
      if (closed || client.destroyed || !await authorize(peer)) return stop();
      target = createConnection({host, port});
      target.once('error',stop).once('close',stop);
      await once(target,'connect');
      const owner = await inspect(target);
      if (closed || client.destroyed || target.destroyed || !sameInstance(owner,upstream) ||
          !await authorize(peer)) return stop();
      client.setTimeout(0);
      peers.set(client,peer);
      client.once('close',()=>{
        peers.delete(client);
        if(!closed)onDisconnect?.(peer);
      });
      target.write(['GET /rpc HTTP/1.1','Host: '+host+':'+port,'Upgrade: websocket','Connection: Upgrade',
        'Sec-WebSocket-Version: 13','Sec-WebSocket-Key: '+key,'Authorization: Bearer '+token,'',''].join('\r\n'));
      target.pipe(client);
      client.pipe(target);
    } catch { stop(); }
  });
  server.listen({port:0,host,exclusive:true});
  await once(server,'listening');
  const bridge = {
    url: 'ws://'+host+':'+server.address().port+route,
    connected: identity => !closed && [...peers.values()].some(peer=>sameInstance(identity,peer)),
    disconnectExcept(...retained) {
      for(const [socket,peer] of peers){
        if(!retained.some(id=>sameInstance(id,peer)))socket.destroy();
      }
    },
    close() {
      endpoints.delete(bridge);
      closed = true;
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  };
  endpoints.set(bridge,bridge.url);
  return Object.freeze(bridge);
}

// Only a verified local host may receive the WebSocket handshake. In
// particular, do not send the route to a later owner of a recycled port.
const remote = new WeakMap();
export function remoteBridge(resolve) {
  const handle=Object.freeze({});
  remote.set(handle,resolve);
  return handle;
}
export async function bridgeConnection(handle,inspect=inspectLoopbackPeer){
  const url=bridgeUrl(handle);
  if(url)return {url};
  const record=await remote.get(handle)?.();
  const match=/^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/rpc\/[0-9a-f]{48}$/.exec(record?.url);
  if(!match||Number(match[1])>65535||!sameInstance(record.me,record.me))throw Error('Shared host unavailable');
  return {url:record.url,createConnection(_options,callback){
    const socket=createConnection({host,port:Number(match[1])});
    let done=false;
    const fail=()=>{
      if(done)return;
      done=true;
      socket.destroy();
      callback(Error('Shared peer unavailable'));
    };
    socket.once('error',fail).once('close',fail).setTimeout(8000,fail);
    socket.once('connect',async()=>{
      try{
        if(!sameInstance(await inspect(socket),record.me)||socket.destroyed||done)return fail();
        done=true;
        socket.off('error',fail).off('close',fail).off('timeout',fail).setTimeout(0);
        callback(null,socket);
      }catch{fail()}
    });
  }};
}
