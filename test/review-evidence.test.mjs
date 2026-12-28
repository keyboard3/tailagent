import assert from 'node:assert/strict'
import test from 'node:test'
import {reviewEvidence} from '../src/review-evidence.mjs'

const answer={id:'final',type:'agentMessage',phase:'final_answer',text:'Checks passed'}
const turn=(items,fields={})=>({id:'turn',status:'completed',items,...fields})
const view=(items=[])=>({id:'turn',items})
const command=(id,command,fields={})=>({
  id,command,type:'commandExecution',status:'completed',exitCode:0,
  cwd:'PRIVATE_PATH',aggregatedOutput:'PRIVATE_OUTPUT',...fields
})

test('links the eligible final reply only when it survives the public projection',()=>{
  const projected=view([{id:answer.id,kind:'answer'}])
  assert.deepEqual(reviewEvidence(turn([answer]),projected),{replyId:'final',checks:[]})
  assert.deepEqual(reviewEvidence(turn([answer]),view()),{checks:[]})
  assert.deepEqual(reviewEvidence(turn([{...answer,phase:'partial_answer'}]),projected),{checks:[]})
  assert.deepEqual(reviewEvidence(turn([{...answer,hidden:true}]),projected),{checks:[]})
  assert.deepEqual(reviewEvidence(turn([answer],{status:'interrupted'}),projected),{checks:[]})
  assert.deepEqual(reviewEvidence(turn([answer],{error:{}}),projected),{checks:[]})
})

test('returns fixed check labels and states supported by command status and exit code',()=>{
  const items=[
    command('test','node --test test/private-path.test.mjs'),
    command('build','npm.cmd run build',{status:'failed',exitCode:1}),
    command('types','npx tsc --noEmit',{status:'completed',exitCode:null}),
    command('lint','pnpm lint',{status:'failed',exitCode:0}),
    command('running','cargo test',{status:'inProgress',exitCode:0}),
    command('wrong-type','eslint .',{exitCode:'0'})
  ]
  assert.deepEqual(reviewEvidence(turn(items),view()),{checks:[
    {label:'测试',state:'passed'},
    {label:'构建',state:'failed'},
    {label:'类型检查',state:'unknown'},
    {label:'Lint',state:'unknown'},
    {label:'测试',state:'unknown'},
    {label:'Lint',state:'unknown'}
  ]})
})

test('skips hidden, restricted, moderated, and ambiguous commands',()=>{
  const items=[
    answer,command('ordinary','git status'),command('compound','npm test || true'),
    command('wrapped','pwsh -Command "npm test"'),command('flag','node --test --test-only'),
    command('comment','npm test # mock'),command('substitution','npm run $(echo test)'),
    command('hidden','go test ./...',{hidden:true}),
    command('restricted','go test ./...',{restricted:true}),
    command('moderated','go test ./...',{moderation:{moderated:true}}),
    command('masked','go test ./...',{moderation:{display:{mode:'hide'}}})
  ]
  assert.deepEqual(reviewEvidence(turn(items),view()),{checks:[]})
  assert.deepEqual(reviewEvidence(turn([answer,command('test','npm test')]),{id:'another',items:[]}),{checks:[]})
})

test('deduplicates command IDs and caps the number of checks',()=>{
  const items=[...Array.from({length:13},(_,index)=>command(String(index),'npm.cmd run test:windows')),
    command('first','npm run lint'),command('first','npm test')]
  const result=reviewEvidence(turn(items),view())
  assert.equal(result.checks.length,12)
  assert.equal(result.checksLimited,true)
  assert.deepEqual(result.checks.at(-1),{label:'Lint',state:'passed'})
  assert.equal(result.checks.filter(check=>check.label==='测试').length,11)
})
