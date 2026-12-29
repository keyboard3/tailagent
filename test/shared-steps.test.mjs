import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sharedSteps } from '../src/shared-steps.mjs';
import { createSharedEvents } from '../src/shared-events.mjs';

test('shared actions follow visible messages without leaking command arguments or hidden items', () => {
  const command = {type:'commandExecution',status:'completed',command:'secret',aggregatedOutput:'secret'};
  const items = [
    {id:'p1'}, {...command,id:'one',commandActions:[{type:'read',path:'/private/repo/activity.ts'}]},
    {...command,id:'two',hidden:true},{id:'p2'},
    {...command,id:'three',status:'inProgress',commandActions:[{type:'unknown',command:'secret'}]},
    {...command,id:'four',moderation:{moderated:true}},
    {...command,id:'five',commandActions:[{type:'read',path:'/repo/.env'}]}
  ];
  const steps = sharedSteps({status:'inProgress',items},[{id:'p1'},{id:'p2'}]);
  assert.deepEqual(steps.map(s=>[s.after,s.kind,s.file,s.state]),[
    ['p1','read','activity.ts','done'],['p2','command',undefined,'running'],['p2','read',undefined,'done']
  ]);
  assert.doesNotMatch(JSON.stringify(steps), /secret|private|\.env/);
});

test('compound actions, agent lifecycle and compaction retain order and safe fields', () => {
  const cmd = {type:'commandExecution',commandActions:[
    {type:'search',query:'secret'}, {type:'read',path:'/private/main.ts'}, {type:'listFiles'}, {type:'unknown'}
  ]};
  const steps = sharedSteps({status:'inProgress',items:[
    {...cmd,id:'1',status:'completed'}, {...cmd,id:'2',status:'failed'},
    {id:'3',type:'subAgentActivity',kind:'completed',agentPath:'/root/clipboard'},
    {id:'4',type:'contextCompaction',completedAtMs:123},
    {id:'5',type:'contextCompaction',completedAtMs:null}
  ]},[]);
  assert.deepEqual(steps.map(s=>s.kind),['search','read','list','command','command','agent','compact','compact']);
  assert.equal(steps[1].file,'main.ts');
  assert.equal(steps[4].state,'failed');
  assert.equal(steps[5].agent,'Clipboard');
  assert.deepEqual(steps.slice(-2).map(s=>s.state),['done','running']);
  assert.doesNotMatch(JSON.stringify(steps),/secret|private|root/);
});

test('only the exact CUA JavaScript tool exposes a safe title and fixed surface icon', () => {
  const tool = (id, title, surface) => ({ id, type:'mcpToolCall', server:'cua_repl', tool:'js', status:'inProgress',
    arguments:{title}, result:{_meta:{'codex/toolSurface':surface}, private:'not copied'} });
  const items = [
    tool('browser','Docs tab',{kind:'browserUse'}),
    tool('calculator','Calculator',{kind:'computerUse',app:{kind:'appId',appId:'com.apple.calculator'}}),
    tool('named-calculator','计算器',{kind:'computerUse',app:{kind:'displayName',displayName:'计算器'}}),
    tool('computer','Settings',{kind:'computerUse'}),
    {...tool('wrong-server','Hidden',{kind:'browserUse'}),server:'other'},
    {...tool('wrong-tool','Hidden',{kind:'browserUse'}),tool:'other'},
    tool('empty','  ',{kind:'browserUse'}), tool('long','x'.repeat(81),{kind:'browserUse'}),
    tool('multiline','one\ntwo',{kind:'browserUse'}), tool('line-separator','one\u2028two',{kind:'browserUse'}),
    tool('bidi','abc\u202edef',{kind:'browserUse'})
  ];
  const steps = sharedSteps({ status:'inProgress', items }, []);
  assert.deepEqual(steps.slice(0,4).map(({kind,title,icon,state,count}) => ({kind,title,icon,state,count})), [
    {kind:'tool',title:'Docs tab',icon:'browser',state:'running',count:1},
    {kind:'tool',title:'Calculator',icon:'calculator',state:'running',count:1},
    {kind:'tool',title:'计算器',icon:'calculator',state:'running',count:1},
    {kind:'tool',title:'Settings',icon:'computer',state:'running',count:1}
  ]);
  assert.deepEqual(steps.slice(4).map(step => [step.kind,step.title,step.icon,step.count]), [
    ['tool',undefined,undefined,7]
  ]);
  assert.doesNotMatch(JSON.stringify(steps), /not copied|codex\/toolSurface|other/);
});

test('titled CUA steps remain individual even when adjacent details match', () => {
  const item = id => ({ id, type:'mcpToolCall', server:'cua_repl', tool:'js', status:'completed',
    arguments:{title:'Same'}, result:{_meta:{'codex/toolSurface':{kind:'browserUse'}}} });
  const steps = sharedSteps({status:'completed',items:[item('one'),item('two')]}, []);
  assert.deepEqual(steps.map(step => [step.title,step.icon,step.count]), [['Same','browser',1],['Same','browser',1]]);
});

test('live CUA cache is running only, scoped, deduplicated, snapshot-first and cleared on lifecycle events', () => {
  const state = createSharedEvents();
  const threadId = randomUUID(), otherThread = randomUUID(), turnId = randomUUID(), otherTurn = randomUUID();
  const active = {id:turnId,status:'inProgress'};
  const item = {id:'tool-item',type:'mcpToolCall',server:'cua_repl',tool:'js',status:'inProgress',
    arguments:{title:'Browser tab'},result:{_meta:{'codex/toolSurface':{kind:'browserUse'}}}};
  const started = {method:'item/started',params:{threadId,turnId,item}};
  state.receive(started);
  state.receive(started);
  const steps = state.liveToolSteps(threadId,{...active,items:[]},[{id:'message'}]);
  assert.deepEqual(steps,[{after:'message',kind:'tool',title:'Browser tab',icon:'browser',state:'running',count:1}]);
  state.receive({...started,params:{...started.params,item:{...item,hidden:true}}});
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);
  state.receive(started);
  assert.deepEqual(state.liveToolSteps(otherThread,{...active,items:[]},[]),[]);
  assert.deepEqual(state.liveToolSteps(threadId,{id:otherTurn,status:'inProgress',items:[]},[]),[]);
  assert.deepEqual(state.liveToolSteps(threadId,{...active,hidden:true,items:[]},[]),[]);
  state.receive(started);
  assert.deepEqual(state.liveToolSteps(threadId,{...active,restricted:true,items:[]},[]),[]);
  state.receive(started);
  state.receive({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
  const nextTurn = randomUUID();
  state.receive({...started,params:{...started.params,turnId:nextTurn,item:{...item,id:'new-tool',arguments:{title:'New tab'}}}});
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);
  assert.equal(state.liveToolSteps(threadId,{id:nextTurn,status:'inProgress',items:[]},[]).length,1);
  state.receive({method:'item/completed',params:{threadId,turnId:nextTurn,item:{id:'new-tool',type:'mcpToolCall',status:'completed'}}});
  // Presence in the source snapshot wins, including a hidden/restricted item.
  state.receive(started);
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[{id:'tool-item',hidden:true}]},[]),[]);
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);

  state.receive(started);
  state.receive({method:'item/completed',params:{threadId,turnId,item:{id:'tool-item',type:'mcpToolCall',status:'completed'}}});
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);
  state.receive(started);
  state.receive({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);
  state.receive(started);
  state.reset();
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);
  state.receive(started);
  state.receive({method:'thread/closed',params:{threadId}});
  assert.deepEqual(state.liveToolSteps(threadId,{...active,items:[]},[]),[]);
});
