import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {readFile} from 'node:fs/promises'
const source=await readFile(new URL('../web/src/sendReadiness.ts',import.meta.url),'utf8')
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
const {sendReadiness, retryDelay}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))
const state={connection:'live',access:true,reason:'',active:''}
test('all stale and busy states keep the gate closed',()=>{
  assert.equal(sendReadiness(state).allowed,true)
  for (const key of ['pending','preparing','controlling','preview','error','waiting'])
    assert.equal(sendReadiness({...state,[key]:true}).allowed,false)
  for (const connection of ['connecting','reconnecting','offline'])
    assert.equal(sendReadiness({...state,connection}).allowed,false)
  assert.equal(sendReadiness({...state,access:false}).allowed,false)
})
test('initial checks are silent while connection failures remain visible',()=>{
  for (const transient of [{preview:true},{connection:'connecting'}])
    assert.deepEqual(sendReadiness({...state,...transient}),{allowed:false,text:'',retry:false})
  for (const failure of [{error:true},{connection:'offline'},{connection:'reconnecting'}])
    assert.ok(sendReadiness({...state,preview:true,...failure}).text)
})
test('unknown and running are separate, queue is not a failed delivery',()=>{
  const denied={...state,access:false,reason:'须确认最近一轮已完成后才能发送。'}
  assert.match(sendReadiness(denied).text,/未确认/)
  assert.match(sendReadiness({...denied,active:'进行中'}).text,/正在处理/)
  assert.match(sendReadiness({...denied,reason:'该会话已有消息排队。'}).text,/排队/)
  assert.equal(sendReadiness({...denied,pending:true}).text,'')
  assert.equal(sendReadiness(denied).retry,true)
})
test('bounded connection retry delays',()=>{
  assert.deepEqual([0,1,2,3,4,5,30].map(retryDelay),[1000,2000,4000,8000,15000,15000,15000])
})
