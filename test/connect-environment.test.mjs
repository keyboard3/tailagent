import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectEnvironment} from '../src/connect-environment.mjs';

const mac={platform:'darwin',nodeVersion:'20.19.0'};
const windows={platform:'win32',nodeVersion:'22.22.0',checkWindowsNode:()=>true};

test('unsupported platforms and missing Node capabilities skip assistant checks',async()=>{
  const checkMac=()=>assert.fail('unexpected assistant check');
  assert.deepEqual(await inspectEnvironment({...mac,platform:'linux',checkMac}),
    {runtime:'unsupported',assistant:'unavailable'});
  assert.deepEqual(await inspectEnvironment({...mac,nodeVersion:'20.18.9',checkMac}),
    {runtime:'node',assistant:'unavailable'});
  assert.deepEqual(await inspectEnvironment({...windows,checkWindowsNode:()=>false,
    gateway:{check:checkMac}}),{runtime:'node',assistant:'unavailable'});
});

test('desktop diagnostics only expose normalized readiness',async()=>{
  for(const [state,assistant] of [
    ['independent','ready'],['shared','read-only'],['daemon-unavailable','offline'],
    ['not-running','offline'],['unknown','unavailable']
  ]){
    const checkMac=async()=>({state,desktop:{path:'/private/codex'},daemon:{version:'1.2.3',loadedCount:7}});
    assert.deepEqual(await inspectEnvironment({...mac,checkMac}),{runtime:'ready',assistant});
  }
  for(const [result,assistant] of [
    [{state:'connected',version:'1.2.3',source:'Desktop'},'ready'],
    [{state:'unavailable',code:'disconnected'},'offline'],
    [{state:'unavailable',code:'sign-in'},'sign-in'],
    [{state:'unavailable',code:'rpc',message:'private detail'},'unavailable']
  ]){
    assert.deepEqual(await inspectEnvironment({...windows,gateway:{check:async()=>result}}),
      {runtime:'ready',assistant});
  }
});

test('Web control uses live readiness and takes priority over desktop checks',async()=>{
  const gateway={check:()=>assert.fail('unexpected desktop check')};
  for(const [mode,connectionReady,status,assistant] of [
    ['phone',true,{},'ready'],
    ['phone',false,{},'offline'],
    ['phone',true,{changing:true},'handoff'],
    ['desktop',false,{restoring:true},'handoff'],
    ['waiting',false,{},'handoff'],
    ['blocked',false,{},'offline']
  ]){
    let calls=0;
    const owner={mode,connectionReady,async request(path,body,context){
      calls++;
      assert.deepEqual([path,body,context],['/status',undefined,{local:true}]);
      return {...status,scope:'private scope',activityRevision:'private revision'};
    }};
    assert.deepEqual(await inspectEnvironment({...windows,gateway,owner}),{runtime:'ready',assistant});
    assert.equal(calls,1);
  }
});

test('a handoff during the desktop check supersedes the desktop result',async()=>{
  const owner={mode:'desktop',request:async()=>({})};
  const checkMac=async()=>{
    owner.mode='waiting';
    return {state:'independent'};
  };
  assert.deepEqual(await inspectEnvironment({...mac,owner,checkMac}),
    {runtime:'ready',assistant:'handoff'});
});

test('slow or failing probes return a bounded, sanitized result',async()=>{
  for(const checkMac of [
    ()=>new Promise(()=>{}),
    async()=>{throw new Error('private diagnostic details');}
  ]){
    assert.deepEqual(await inspectEnvironment({...mac,checkMac,timeoutMs:10}),
      {runtime:'ready',assistant:'unavailable'});
  }
});
