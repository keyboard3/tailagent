import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {createOwnerSession} from '../src/owner-session.mjs'
import {fixture} from './device-fixture.mjs'

const revision={repo:'r'.repeat(43),head:'a'.repeat(40),clean:true}
const report={environment:'模拟 macOS，未启动 Safari',steps:'核对按钮监听器',evidence:'仅查看静态代码',
  unverified:'Safari 真机点击',outcome:'inconclusive'}

// Keep two real HTTP listeners, owner sessions, grant callbacks, receipt files,
// and the app-server tool interface. Simulate the OS, Git and Codex processes.
test('a Windows tool call reaches one approved read-only Mac turn and returns only its final report',{timeout:15000},async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),'mac-roundtrip-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  for(const name of ['Windows','MacBook'])await mkdir(join(root,name,'extension'),{recursive:true})
  const f=await fixture({sessionFor(local,options){
    const cwd=join(root,local.name,'extension')
    const base={id:randomUUID(),cwd,projectId:'extension',ephemeral:false,source:'vscode',parentThreadId:null}
    const rows=[base]
    local.sent=[]
    const client=Object.assign(options.client,{pid:7,async request(method,p){
      if(method==='thread/start'){
        local.params=p
        local.row={...base,id:randomUUID(),status:{type:'idle'},turns:[]}
        rows.push(local.row)
        return {thread:local.row,sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'never'}
      }
      if(method==='turn/start'){
        local.sent.push(p)
        local.turn={id:randomUUID(),status:'inProgress',items:[{id:randomUUID(),type:'userMessage',
          clientId:p.clientUserMessageId,content:p.input}]}
        if(local.os==='Mac') {
          local.turn.status='completed'
          local.turn.items.push({id:randomUUID(),type:'agentMessage',phase:'partial_answer',text:'private draft'},
            {id:randomUUID(),type:'agentMessage',phase:'final_answer',text:JSON.stringify(report)})
          local.session.event('turn/started',{threadId:p.threadId,turn:{id:local.turn.id,status:'inProgress'}})
          local.session.event('turn/completed',{threadId:p.threadId,turn:local.turn})
        }
        return {turn:local.turn}
      }
      if(method==='thread/read')return {thread:{id:p.threadId,status:{type:local.turn?.status==='inProgress'?'active':'idle'}}}
      if(method==='thread/turns/list')return {data:local.turn?[local.turn]:[]}
      if(method==='thread/queue/list')return {data:[]}
      throw Error(method)
    }})
    local.session=createOwnerSession({...options,client,host:{...options.host,owners:async()=>[7]},
      lookup:async()=>rows,inspectCollaborationRevision:async path=>{
        assert.equal(path,cwd)
        return revision
      },directory:join(root,local.name,'receipts'),legacy:join(root,local.name,'legacy')})
    return local.session
  }})
  const {win,mac}=f
  t.after(async()=>{
    for(const host of [win,mac])if(host.turn&&host.session.active.size){
      host.turn.status='completed'
      host.session.event('turn/completed',{threadId:host.row.id,turn:host.turn})
    }
    await f.close()
  })
  await win.take()
  await mac.take()
  assert.equal((await f.connect('control')).code,200)
  const project=(await win.call('/projects')).data.projects[0]
  const start=await win.call('/threads',{clientId:randomUUID(),projectKey:project.key,text:'主会话私有背景'})
  assert.equal(start.data.state,'accepted',JSON.stringify(start.data))
  const {threadId,turnId}=start.data
  const path='/threads/'+threadId
  assert.equal((await win.call(path)).data.macVerificationSupported,true)
  const tool=(index,args)=>win.session.onRequest('item/tool/call',{threadId,turnId,
    tool:win.params.dynamicTools[index].name,arguments:args})
  const found=await tool(0,{})
  const [{worker}]=JSON.parse(found.contentItems[0].text).workers
  const task='请只读核对 Safari 按钮点击问题'
  const pending=tool(1,{worker,task})
  let approval
  for(let n=0;n<50&&!approval;n++){
    approval=(await win.call(path)).data.requests?.[0]
    if(!approval)await pause(20)
  }
  assert.ok(approval?.collaboration,JSON.stringify(approval))
  assert.ok(approval.detail.includes(task))
  assert.equal(mac.sent.length,0)
  const approve={action:'answer',requestId:approval.id,turnId,accept:true}
  assert.notEqual((await win.call(path,approve,{Cookie:''})).code,200)
  assert.equal(mac.sent.length,0)
  assert.equal((await win.call(path,approve)).data.state,'accepted')
  const answer=await pending
  assert.equal(answer.success,true,JSON.stringify(answer))
  const data=JSON.parse(answer.contentItems[0].text)
  assert.deepEqual(data.report,report)
  assert.equal(data.revision,revision.head)
  assert.equal(data.taskId,approval.id)
  assert.equal(mac.sent.length,1)
  assert.equal(mac.params.sandbox,'read-only')
  assert.equal(mac.params.approvalPolicy,'never')
  assert.equal(mac.params.dynamicTools,undefined)
  assert.ok(mac.sent[0].input[0].text.includes(task))
  assert.ok(!JSON.stringify(mac.sent).includes('主会话私有背景'))
  assert.ok(!JSON.stringify(data).includes('private draft'))
  assert.equal(win.sent.length,1)
  assert.deepEqual((await win.call(path)).data.collaboration.report,report)
  assert.equal((await win.call(path,undefined,{Cookie:''})).data.collaboration.report,undefined)
  assert.notEqual((await win.call(path,approve)).code,200)
  assert.equal(mac.sent.length,1)
})
