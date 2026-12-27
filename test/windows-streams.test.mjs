import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {createWindowsStreams} from '../src/windows-streams.mjs';

function response(t) {
  const res=new EventEmitter();
  res.frames=[];
  res.writeHead=()=>{};
  res.write=frame=>{
    if (frame.startsWith('retry:')) return;
    res.frames.push(frame);
    res.emit('frame');
  };
  res.end=frame=>{ res.write(frame); res.emit('close'); };
  t.after(()=>{ if (res.listenerCount('close')) res.emit('close'); });
  return res;
}

test('afterRead waits for a new poll, no replay to late joiners, scope change closes both', {timeout:3000},async t=>{
  const subscribe=createWindowsStreams(20);
  const a=response(t),b=response(t);
  let calls=0,release,started;
  const first=new Promise(resolve=>{started=resolve;});
  const gateway={history:async()=>{
    if (++calls===1) { started(); return new Promise(resolve=>{release=resolve;}); }
    if (calls===2) return {turns:[2]};
    throw Object.assign(new Error(),{scopeChanged:true});
  }};
  subscribe(gateway,'scope','id',a,{afterRead:true});
  assert.equal(calls,0);
  await first;
  subscribe(gateway,'scope','id',b);
  const delivered=once(a,'frame');
  release({turns:[1]});
  await delivered;
  assert.equal(b.frames.length,0);
  await once(b,'frame');
  assert.equal(a.frames.length,2);
  assert.equal(b.frames[0],a.frames[1]);
  await once(b,'close');
  assert.match(a.frames.at(-1),/^event: scope-changed/);
  assert.match(b.frames.at(-1),/^event: scope-changed/);
  assert.equal(calls,3);
});

test('confirmed receipt only accelerates its own stream and stops on matching history',{timeout:6000},async t=>{
  const subscribe=createWindowsStreams(10000);
  const a=response(t),b=response(t);
  let calls=0;
  const gateway={history:async()=>({turns:[{items:[
    {kind:'user',clientId:++calls===1?'other':'receipt'}
  ]}]})};
  subscribe(gateway,'one','id',a,{afterRead:true});
  subscribe(gateway,'two','id',b,{afterRead:true});
  subscribe.accepted('one','id','receipt');
  await once(a,'frame');
  await once(a,'frame');
  await new Promise(resolve=>setTimeout(resolve,1150));
  assert.equal(calls,2);
  assert.equal(b.frames.length,0);
});

test('only the last disconnected listener cancels a shared poll',async t=>{
  const subscribe=createWindowsStreams();
  const a=response(t),b=response(t);
  let signal;
  const options={forPoll:s=>{
    signal=s;
    return {list:()=>new Promise((_,reject)=>s.addEventListener('abort',()=>reject(s.reason)))};
  }};
  subscribe(null,'scope',null,a,options);
  subscribe(null,'scope',null,b,options);
  a.emit('close');
  assert.equal(signal.aborted,false);
  b.emit('close');
  assert.equal(signal.aborted,true);
});
