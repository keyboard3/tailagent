import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ownerControl} from '../src/owner-control.mjs'
import {site} from '../src/control-browser.mjs'

const request=(threadId='one',callId='1')=>({threadId,turnId:'r',callId,tool:'mobidesk_calculator',arguments:{key:'7'}})
const ok=async()=>{}
test('independent browser only accepts normal HTTPS site addresses',()=>{
  for(const url of ['file:///tmp/test','http://example.org','https://localhost','https://127.0.0.1',
    'https://[::1]','https://test.invalid:8443','https://a:b@example.org','https://node.example.ts.net']){
    assert.throws(()=>site(url))
  }
  assert.equal(site('https://example.org/docs').origin,'https://example.org')
})
test('desktop control is opt-in, scoped, limited to fixed buttons and serial across turns',async()=>{
  const seen=[]
  const c=ownerControl('win32',{press:async(key,signal,testing,target)=>{
    seen.push([key,target]);return {identity:'same',value:'7'}
  }})
  assert.throws(()=>c.plan(request()))
  c.enabled.add('one')
  c.enabled.add('two')
  assert.throws(()=>c.plan({...request(),arguments:{key:'abc'}}))
  assert.throws(()=>c.plan({...request(),arguments:{key:'1',target:'unknown'}}))
  assert.throws(()=>c.plan({...request(),tool:'other'}))
  const approved=c.plan(request())
  assert.equal((await approved.run(true,ok)).success,true)
  await assert.rejects(approved.run(true,ok))
  assert.equal((await c.plan(request('two')).run(true,ok)).success,false)
  await c.plan(request('one','2')).run(true,ok)
  assert.deepEqual(seen,[['7',undefined],['7','same']])
  c.end('one','r')
  assert.equal((await c.plan(request('two','3')).run(true,ok)).success,true)
  c.dispose()
})
test('a stop cancels a pending action, blocks new calls and aborts the isolated browser',async()=>{
  let cancelled=false
  const c=ownerControl('win32',{open:async(url,signal)=>{
    signal.addEventListener('abort',()=>{cancelled=true})
    return {snapshot:async()=>'ok'}
  }})
  c.enabled.add('one')
  const open={...request(),tool:'mobidesk_open',arguments:{url:'https://example.org/'}}
  const first=c.plan(open)
  assert.equal((await first.run(true,ok)).success,true)
  const next=c.plan(request('one','2'))
  c.stop('one','r')
  assert.equal(cancelled,true)
  assert.equal((await next.run(true,ok)).success,false)
  assert.throws(()=>c.plan(request('one','3')))
  c.dispose()
})
