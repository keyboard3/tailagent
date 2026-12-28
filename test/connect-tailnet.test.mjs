import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inspectTailnet} from '../src/connect-tailnet.mjs';

const host='my-pc.example.ts.net:10443';
const status={
  BackendState:'Running', Self:{Online:true,ID:'node-id',UserID:42,DNSName:'My-PC.example.ts.net.'},
  User:{42:{ID:42,LoginName:'owner@example.com'}}
};
const serve={
  TCP:{10443:{HTTPS:true}},
  Web:{[host]:{Handlers:{'/':{Proxy:'http://127.0.0.1:4327'}}}}
};

function reader(state=status,config=serve){
  return async args=>{
    if(args.length===2){
      assert.deepEqual(args,['status','--json']);
      return state;
    }
    assert.deepEqual(args,['serve','status','--json']);
    return config;
  };
}

test('validates background and foreground routes and ignores other HTTPS ports',async()=>{
  const unrelated={TCP:{443:{HTTPS:true}},Web:{'my-pc.example.ts.net:443':{Handlers:{'/':{Proxy:'http://127.0.0.1:4327'}}}},
    AllowFunnel:{'my-pc.example.ts.net:443':true}};
  for(const config of [serve,{Foreground:{run:serve}},{...unrelated,Foreground:{run:serve}}]){
    assert.deepEqual(await inspectTailnet({tailnetHost:host,read:reader(status,config)}),{code:'ready',host});
  }
});

test('reports missing, offline, invalid DNS, unverified identity, local and mismatched configurations',async()=>{
  for(const [state,tailnetHost,expected] of [
    [{BackendState:'NeedsLogin'},host,'offline'],
    [{...status,Self:{...status.Self,Online:false}},host,'offline'],
    [{...status,Self:{...status.Self,DNSName:'-pc.example.ts.net.'}},host,'dns'],
    [{...status,Self:{...status.Self,DNSName:`pc.${'x'.repeat(64)}.ts.net.`}},host,'dns'],
    [{...status,Self:{...status.Self,Tags:['tag:server']}},host,'identity'],
    [{...status,User:{42:{ID:43,LoginName:'owner@example.com'}}},host,'identity'],
    [{...status,CurrentTailnet:{MagicDNSEnabled:false}},host,'dns'],
    [status,'old.example.ts.net:10443','mismatch']
  ]){
    const read=args=>{
      assert.deepEqual(args,['status','--json']);
      return state;
    };
    assert.deepEqual(await inspectTailnet({tailnetHost,read}),{code:expected});
  }
  for(const [code,expected] of [['ENOENT','missing'],['EACCES','unavailable']]){
    const read=()=>{throw Object.assign(Error('private details'),{code});};
    assert.deepEqual(await inspectTailnet({tailnetHost:host,read}),{code:expected});
  }
});

test('local fallback diagnoses existing routes without exposing an address',async()=>{
  for(const [platform,config,code] of [
    ['win32',{},'local'],['win32',serve,'occupied'],['darwin',serve,'local'],
    ['win32',{AllowFunnel:{[host]:true}},'funnel'],
    ['win32',{TCP:{10443:{HTTP:true}}},'conflict'],
    ['win32',{Web:{'other:443':{Handlers:{'/':{Proxy:'http://127.0.0.1:4327'}}}}},'occupied']
  ]){
    assert.deepEqual(await inspectTailnet({platform,read:reader(status,config)}),{code});
  }
});

test('rejects Funnel, duplicate claims, wrong proxies and extra handlers',async()=>{
  for(const [config,expected] of [
    [null,'serve-missing'],
    [{},'serve-missing'],
    [{TCP:{10443:{HTTP:true}},Web:serve.Web},'conflict'],
    [{...serve,Foreground:{duplicate:serve}},'conflict'],
    [{...serve,AllowFunnel:{[host]:true}},'funnel'],
    [{...serve,Foreground:{funnel:{AllowFunnel:{'other.example.ts.net:10443':true}}}},'funnel'],
    [{...serve,Web:{[host]:{Handlers:{'/':{Proxy:'http://127.0.0.1:9999'}}}}},'conflict'],
    [{...serve,Web:{[host]:{Handlers:{...serve.Web[host].Handlers,'/other':{Text:'other'}}}}},'conflict'],
    [{Foreground:[]},'unavailable']
  ]){
    assert.deepEqual(await inspectTailnet({tailnetHost:host,read:reader(status,config)}),{code:expected});
  }
});
