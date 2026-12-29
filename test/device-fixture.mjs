import {once} from 'node:events'
import {request} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {mobileServer} from '../src/http.mjs'
import {createOwnerMode} from '../src/owner-mode.mjs'
import {exchange} from '../src/device-link.mjs'
import {reports} from './hermes-reports.mjs'

export const thread='00000000-0000-4000-8000-000000000000'
export const other='00000000-0000-4000-8000-000000000001'
export async function fixture({sessionFor,targetOS,sourceOS='Mac'}={}){
  let time=Date.now()
  const win={id:'w'.repeat(43),os:'Windows',name:'Windows',dns:'win.sample.ts.net',online:true}
  const mac={id:'m'.repeat(43),os:'Mac',name:'MacBook',dns:'mac.sample.ts.net',online:true}
  if(targetOS){win.os=sourceOS;mac.os=targetOS}
  for(const [local,peer] of [[win,mac],[mac,win]]){
    const windows=local.os==='Windows'
    const name=local.name
    const host=local.dns+':10443'
    local.origin='https://'+host
    const list=async()=>({threads:[{id:thread,title:name+' 会话',project:'demo',updatedAt:1}]})
    const detail=async()=>({turns:[{id:'turn',status:'completed',items:[...(local.messages||[]),{id:'msg',kind:'answer',text:name+' 正文'}]}],requests:[],settings:{}})
    const gateway={
      async list(){return {threads:[...(await list()).threads,{id:other,title:'private',sharedPin:true}]}},
      async history(id,cursor,options){
        assert.ok(options.currentOnly)
        const view=await detail()
        view.turns[0].activity={command:'private'}
        view.turns[0].items.push({kind:'progress',text:'private'})
        return view
      }
    }
    local.actions=[]
    local.running=false
    const owner=createOwnerMode({gateway,host:{platform:windows?'win32':'darwin',owners:async()=>[],
      writersReleased:async()=>true,inspect:async()=>({running:local.running,instance:'test',executable:'test'}),reopen:async()=>{local.running=true}},
      makeClient:()=>({alive:true,start:async()=>{},async close(){this.alive=false}}),
      verify:async()=>({userId:'test',accountId:'same',sessionId:'test'}),
      platforms:{busy:()=>false,close:async()=>{},async request(path,data){
        if(path==='/platforms')return {installed:['hermes'],scope:'a'.repeat(43)}
        const row={id:'a'.repeat(43),title:name+' Hermes',project:'demo',running:false}
        if(data?.action==='connect')return {epoch:'demo',rows:[row],more:false}
        if(data?.action==='open')return {...row,revision:1,messages:[...reports,{role:'answer',text:name+' Hermes 正文'}]}
        return {unchanged:true}
      }},
      receipts:async()=>true,releaseReadiness:{timeoutMs:100,intervalMs:5},
      makeSession:sessionFor?(options)=>sessionFor(local,options):()=>({active:new Map(),loaded:new Set(),list,detail,models:async()=>({models:[]}),
        accountInfo:async()=>({}),dispose(){},canRelease:async()=>{},
        async action(id,data){
          local.actions.push({id,...data})
          if(local.echo&&data.action==='send')local.messages=[{kind:'user',id:'echo',text:data.text,clientId:data.clientId}]
          return {state:'accepted'}
        },
        async listen(id,res,check){
          await check()
          res.writeHead(200,{'Content-Type':'application/x-ndjson'})
          res.write(JSON.stringify({name,id})+'\n')
          if(!local.hold)res.end()
        }
      })})
    local.owner=owner
    const principal={key:'fixture-'+name,recheck:async()=>true}
    const server=mobileServer(gateway,{owner,windows,tailnetHost:host,identifyOwner:async()=>principal,
      deviceOptions:{now:()=>time,directory:async()=>({...local,peers:new Map([[peer.id,peer]])}),
        send:(target,op,data,options)=>exchange(target,op,data,{...options,transport(opts,callback){
          assert.equal(opts.servername,peer.dns)
          assert.equal(opts.headers.Host,peer.dns+':10443')
          assert.equal(opts.headers.Cookie,undefined)
          assert.equal(opts.port,10443)
          return request({...opts,hostname:'127.0.0.1',port:peer.port},callback)
        }})}})
    local.server=server
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    local.port=server.address().port
    local.call=async(path,data,extra={},live=false)=>new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:local.port,method:data?'POST':'GET',path:'/api/owner'+path,
        headers:{Host:host,Origin:local.origin,'X-Mobile-Request':'1','Content-Type':'application/json',
          'X-Owner-Generation':local.generation||'',Cookie:local.cookie||'',...extra}},res=>{
          if(live)return resolve(res)
          let text=''
          res.on('data',chunk=>text+=chunk)
          res.on('end',()=>resolve({code:res.statusCode,data:JSON.parse(text),cookie:res.headers['set-cookie']?.[0]}))
        })
      req.on('error',reject)
      req.end(data?JSON.stringify(data):undefined)
    })
    local.sync=async()=>{
      const result=await local.call('/status')
      local.generation=result.data.generation
      return result.data
    }
    local.claim=async()=>{
      const result=await local.call('/claim',{generation:local.generation})
      assert.equal(result.code,200)
      local.cookie=result.cookie.split(';')[0]
      await local.sync()
    }
    local.take=async()=>{
      await local.claim()
      const result=await local.call('/take',{generation:local.generation,automatic:true})
      assert.equal(result.code,200)
      await local.wait('phone')
    }
    local.wait=async mode=>{
      for(let i=0;i<100;i++){
        const status=await local.sync()
        if(status.mode===mode)return status
        await delay(10)
      }
      assert.fail('mode '+mode+' not reached')
    }
    await local.sync()
  }
  async function connect(role='read',extra={}){
    const result=await win.call('/devices/connect',{id:mac.id,role},extra)
    if(result.code===200){
      assert.match(result.cookie,/Secure; HttpOnly; SameSite=Strict/)
      const ticket=win.cookie?.split('; ').find(v=>v.startsWith('__Secure-tailagent-owner='))
      win.cookie=[ticket,result.cookie.split(';')[0]].filter(Boolean).join('; ')
    }
    return result
  }
  const via=(path,data,extra={},live=false)=>win.call('/via/'+mac.id+path,data,{'X-Owner-Generation':mac.generation,...extra},live)
  return {mac,win,connect,via,advance(ms){time+=ms},async close(){
    for(const local of [win,mac]){
      local.server.close()
      local.server.closeAllConnections()
      await local.owner.close()
    }
  }}
}