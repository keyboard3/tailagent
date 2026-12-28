import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import WebSocket, {WebSocketServer} from 'ws';
import {openWindowsBridge,sameInstance} from '../src/windows-shared-bridge.mjs';

const desktop={pid:1,started:'111',session:1,executable:'ChatGPT.exe'};
const upstream={pid:2,started:'222',session:1,executable:'codex.exe'};

async function fixture(t) {
  const token=randomBytes(32).toString('hex');
  const server=createServer();
  const echo=new WebSocketServer({server});
  const requests=[];
  echo.on('connection',(ws,req)=>{
    requests.push(req);
    ws.on('message',message=>ws.send(message));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  const peers={target:upstream,client:desktop};
  const bridge=await openWindowsBridge({port,token,upstream,
    authorize:peer=>sameInstance(peer,desktop),
    inspect:async socket=>socket.remotePort===port?peers.target:peers.client});
  t.after(()=>{bridge.close();echo.close();server.close()});
  return {bridge,requests,token,peers};
}

test('bridge authenticates each handshake, relays messages and drops disconnected clients',async t=>{
  const {bridge,requests,token}=await fixture(t);
  for(let i=0;i<2;i++){
    const ws=new WebSocket(bridge.url,{headers:{'X-Untrusted':'drop'}});
    await once(ws,'open');
    assert.equal(requests[i].url,'/rpc');
    assert.equal(requests[i].headers.authorization,'Bearer '+token);
    assert.equal(requests[i].headers['x-untrusted'],undefined);
    assert.equal(bridge.connected(desktop),true);
    ws.send('ok');
    assert.equal((await once(ws,'message'))[0].toString(),'ok');
    ws.close();
    await once(ws,'close');
  }
  bridge.close();
  assert.equal(bridge.connected(desktop),false);
});

test('bridge refuses unverified processes, replaced service, browser origins and incorrect routes',async t=>{
  const {bridge,requests,peers}=await fixture(t);
  const reject=async(url=bridge.url,options={})=>{
    const ws=new WebSocket(url,options);
    await assert.rejects(once(ws,'open'));
    assert.equal(requests.length,0);
  };
  await reject(bridge.url,{origin:'https://example.invalid'});
  await reject(bridge.url+'/extra');
  for(const change of [{pid:5},{started:'333'},{session:2},{executable:'other.exe'}]){
    peers.client={...desktop,...change};
    await reject();
  }
  peers.client=desktop;
  peers.target={...upstream,started:'444'};
  await reject();
});

import {remoteBridge,bridgeConnection} from '../src/windows-shared-bridge.mjs';
import {matchesEndpoint} from '../src/windows-shared-startup.mjs';
const broker={pid:3,started:'333',session:1,executable:'node.exe'};
test('Relay verifies the broker before transmitting its upgrade request',async t=>{
  const {bridge,requests}=await fixture(t);
  const handle=remoteBridge(async()=>({me:broker,url:bridge.url}));
  for(const trusted of [false,true]){
    const {url,createConnection}=await bridgeConnection(handle,async()=>trusted?broker:{...broker,started:'444'});
    const ws=new WebSocket(url,{createConnection,handshakeTimeout:2000});
    if(trusted){
      await once(ws,'open');
      ws.close();
    }else await once(ws,'error');
    assert.equal(requests.length,Number(trusted));
  }
  for(const url of ['ws://localhost:4327/rpc','ws://127.0.0.1:65536/rpc/'+'a'.repeat(48),bridge.url+'?redirect=1']){
    await assert.rejects(bridgeConnection(remoteBridge(async()=>({me:broker,url}))));
  }
});
test('status must match the login, process and current endpoint generation',()=>{
  const endpoint={me:broker,desktop,upstream,generation:'current'};
  const status={pid:3,phase:'ready',at:100,generation:'current'};
  assert.ok(matchesEndpoint(status,endpoint,broker,110));
  for(const patch of [{phase:'busy'},{generation:'other'},{at:10100},{pid:4}]){
    assert.equal(matchesEndpoint({...status,...patch},endpoint,broker,110),false);
  }
  assert.equal(matchesEndpoint(status,endpoint,broker,8100),false);
  assert.equal(matchesEndpoint(status,endpoint,{...broker,session:2},110),false);
});
