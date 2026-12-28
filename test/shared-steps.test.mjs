import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedSteps } from '../src/shared-steps.mjs';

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
