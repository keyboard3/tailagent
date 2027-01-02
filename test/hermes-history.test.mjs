import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import ts from 'typescript'

const source=await readFile(new URL('../web/src/hermesHistory.ts',import.meta.url),'utf8')
const {outputText}=ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022
}})
const {historyMark,parseHistoryMark,restoreHistory}=await import('data:text/javascript;base64,'+Buffer.from(outputText).toString('base64'))

const key='account:session'
const message=text=>({role:'user',text})
const page=(...texts)=>({messages:texts.map(message),partial:false,cursor:'next'})
const head=page('latest','reply')
const older=page('private text','same','same')
const saved=await historyMark(key,head,older,[-3,-19])
const mark=parseHistoryMark(saved)

test('only a verified sequence restores its offset, with fresh cursors and an appended reply',async()=>{
  assert.ok(!saved.includes('private text')&&!saved.includes('latest')&&!saved.includes('next'))
  const loaded=page()
  const pages=[page('same','same'),page('private text')]
  const result=await restoreHistory(key,mark,page('latest','reply','new'),loaded,()=>true,async()=>{
    loaded.messages.unshift(...pages.shift().messages)
    return true
  })
  assert.deepEqual(result,[-3,-19])
  assert.equal(pages.length,0)
})

test('same index, different content or role, reordered duplicates and changed scope fail closed',async()=>{
  const changed=page('private text','same','same')
  changed.messages[0].role='answer'
  for(const tail of [page('different','same','same'),page('same','private text','same'),changed]){
    assert.match(await restoreHistory(key,mark,head,tail,()=>true,assert.fail),/历史记录已变化/)
  }
  for(const [scope,first] of [['other',head],[key,page('shifted','reply')]]){
    assert.match(await restoreHistory(scope,mark,first,page(),()=>true,assert.fail),/历史记录已变化/)
  }
})

test('recent positions also require a matching head, without requesting older pages',async()=>{
  const recent=parseHistoryMark(await historyMark(key,head,older,[1,-7]))
  assert.deepEqual(await restoreHistory(key,recent,head,page(),()=>true,assert.fail),[1,-7])
  const shifted=page('reply','other')
  assert.match(await restoreHistory(key,recent,shifted,page(),()=>true,assert.fail),/历史记录已变化/)
})

test('three pages maximum, missing cursor, stale operation and partial history',async()=>{
  const loaded=page()
  let calls=0
  const load=async()=>{calls++;return true}
  assert.match(await restoreHistory(key,mark,head,loaded,()=>true,load),/三页/)
  assert.equal(calls,3)
  assert.equal(await restoreHistory(key,mark,head,loaded,()=>false,load),undefined)
  loaded.cursor=undefined
  assert.match(await restoreHistory(key,mark,head,loaded,()=>true,load),/历史记录已变化/)
  loaded.cursor='next'
  assert.match(await restoreHistory(key,mark,head,loaded,()=>true,async()=>{
    loaded.partial=true
    return true
  }),/不完整/)
  assert.equal(calls,3)
  assert.equal(await historyMark(key,head,loaded,[-1,0]),'partial')
})

test('legacy negative indices, malformed storage and tool groups cannot select a message',async()=>{
  for(const value of ['[-1,5]','null','bad',JSON.stringify({...mark,depth:0}),JSON.stringify({...mark,head:'bad'})]){
    assert.equal(parseHistoryMark(value),undefined)
  }
  const tools=page('tool')
  tools.messages[0].role='tool'
  assert.equal(await historyMark(key,head,tools,[-1,0]),'unavailable')
})
