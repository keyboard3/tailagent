import {randomBytes,timingSafeEqual} from 'node:crypto'
import {tailnetDirectory,exchange,ensure,failure} from './device-link.mjs'

const secret=()=>randomBytes(32).toString('base64url')
const key=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)
const equal=(a,b)=>key(a)&&key(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const lifetime=12*60*60*1000
const canConnect=s=>!s.changing&&(s.mode==='desktop'||s.mode==='phone'&&(s.paired||s.trusted&&s.workspace))

export function createDevices({owner,host,directory=tailnetDirectory(host),send=exchange,now=Date.now}){
  // A → B and B → A must never share a grant, timer or pending callback.
  const outbound=new Map(),inbound=new Map(),connecting=new Map(),authorizing=new Map()
  const accepts=peer=>['Mac','Windows'].includes(peer.os)
  function drop(links,id){
    const old=links.get(id)
    if(!old)return
    links.delete(id)
    clearTimeout(old.timer)
    old.controller.abort()
    for(const stream of old.streams)stream.end()
  }
  function save(links,id,value){
    drop(links,id)
    const link={...value,controller:new AbortController(),streams:new Set()}
    link.timer=setTimeout(()=>drop(links,id),Math.max(1,value.until-now()))
    link.timer.unref()
    links.set(id,link)
    return link
  }
  function watch(link,stream){
    if(!stream)return
    ensure(link.streams.size<10,'实时连接过多。',429)
    link.streams.add(stream)
    stream.once('close',()=>link.streams.delete(stream))
  }
  async function route(path,data,ctx){
    ensure(ctx.principal?.key,'请通过本机所属账号的 Tailscale 私网入口操作。')
    const channel=ctx.principal.key
    const incoming=['/devices/authorize','/devices/confirm','/devices/invoke','/devices/revoke'].includes(path)
    ensure(incoming===!!ctx.linkRequest)
    const via=/^\/via\/([\w-]{43})(\/[\w/-]+)$/.exec(path)
    const id=via?.[1]||data?.id
    if(!incoming){
      const status=await owner.request('/status',undefined,ctx)
      const manage=path==='/devices'||path==='/devices/forget'
      ensure(manage||canConnect(status),'请等待主控交接完成，或使用同账号的私网入口。')
      if(data&&!via)ensure(ctx.generation===status.generation,'控制状态已变更，请刷新。',409)
    }
    const local=await directory(!!data&&!via&&path!=='/devices/invoke')
    const peer=local.peers.get(id)
    const isInbound=path==='/devices/authorize'||path==='/devices/invoke'||
      (path==='/devices/revoke'&&equal(inbound.get(id)?.grant,data?.grant))||
      (path==='/devices/forget'&&data?.direction==='inbound')
    const links=isInbound?inbound:outbound
    const pending=isInbound?authorizing:connecting
    const link=links.get(id)
    const valid=entry=>entry&&entry.channel===channel&&entry.until>now()&&links.get(id)===entry
    if(path==='/devices'&&!data){
      const devices=[]
      const collaborationGrants=ctx.collaborationGrants
      collaborationGrants?.clear()
      for(const p of local.peers.values()){
        if(p.id===local.id||!accepts(p))continue
        const received=inbound.get(p.id)
        if(received&&(received.until<=now()||!received.handle.permitted()))drop(inbound,p.id)
        const access=inbound.get(p.id)
        const saved=outbound.get(p.id)
        const linked=saved&&saved.channel===channel&&saved.until>now()&&equal(saved.browser,ctx.browser)
        if(linked&&saved.role==='control'&&p.online)collaborationGrants?.set(p.id,saved.collaborationGrant)
        devices.push({id:p.id,name:p.name,os:p.os,online:p.online,
          ...(access&&access.channel===channel?{inboundRole:access.role,inboundUntil:access.until}:{}),
          ...(linked?{role:saved.role,until:saved.until}:{})})
      }
      // Legacy clients use primary as a capability flag.
      return {devices,primary:true,name:local.name,directConnect:true}
    }
    ensure(key(id)&&id!==local.id&&peer&&accepts(peer),'设备不在当前账号的设备列表中。')
    if(path==='/devices/revoke'&&data){
      ensure(valid(link)&&equal(link.grant,data.grant))
      drop(links,id)
      return {removed:true}
    }
    if(path==='/devices/forget'&&data){
      ensure([undefined,'inbound','outbound'].includes(data.direction),'无效的授权方向。',400)
      const target=link||pending.get(id)
      ensure(target?.channel===channel&&(isInbound||equal(ctx.browser,target.browser)))
      drop(links,id)
      pending.delete(id)
      // Local removal always works, including while the other device is offline.
      if(link&&peer.online)await send(peer,'revoke',{id:local.id,grant:link.grant}).catch(()=>{})
      return {removed:true}
    }
    if(path==='/devices/connect'&&data){
      ensure(peer.online,'目标设备当前离线。',503)
      const role=data.role
      ensure(role==='read'||role==='control','请选择访问权限。',400)
      ensure(!pending.has(id),'这台设备正在连接。',409)
      const browser=key(ctx.browser)?ctx.browser:secret()
      const request={role,browser,channel,nonce:secret(),until:now()+30000}
      pending.set(id,request)
      try{
        // The secondary calls back over its own verified directory. No browser can
        // choose the destination or receive the server-to-server grant.
        const result=await send(peer,'authorize',{id:local.id,nonce:request.nonce,role})
        ensure(result.linked===true&&result.id===id&&request.grant,'无法确认对方设备，请更新两端的 Relay。')
        const status=await owner.request('/status',undefined,ctx)
        ensure(status.generation===ctx.generation&&canConnect(status)&&pending.get(id)===request&&request.until>now(),
          '连接期间控制状态已变化，请重新选择设备。',409)
        const until=now()+lifetime
        ctx.setBrowser(browser)
        save(links,id,{channel,browser,role,grant:request.grant,until,collaborationGrant:Symbol()})
        return {linked:true,role,until}
      }finally{
        if(pending.get(id)===request)pending.delete(id)
      }
    }
    if(path==='/devices/confirm'&&data){
      const request=pending.get(id)
      ensure(request&&request.channel===channel&&request.until>now()&&!request.grant&&
        request.role===data.role&&equal(request.nonce,data.nonce)&&key(data.grant))
      request.grant=data.grant
      return {confirmed:true,id:local.id}
    }
    if(path==='/devices/authorize'&&data){
      ensure(peer.online&&key(data.nonce)&&(data.role==='read'||data.role==='control'))
      ensure(!pending.has(id),'这台设备正在连接。',409)
      const request={channel,until:now()+30000}
      pending.set(id,request)
      try{
        const before=await owner.request('/status',undefined,ctx)
        ensure(canConnect(before),'目标设备正在交接或无法确认账号。',409)
        const grant=secret()
        const reply=await send(peer,'confirm',{id:local.id,nonce:data.nonce,role:data.role,grant})
        ensure(reply.confirmed===true&&reply.id===id&&pending.get(id)===request&&request.until>now())
        let entry
        const handle=owner.grantDevice({...ctx,generation:before.generation},data.role,()=>!!valid(entry))
        entry=save(links,id,{channel,role:data.role,grant,handle,until:now()+lifetime})
        return {linked:true,id:local.id}
      }finally{
        if(pending.get(id)===request)pending.delete(id)
      }
    }
    if(path==='/devices/invoke'&&data){
      ensure(valid(link)&&equal(link.grant,data.grant))
      ensure(typeof data.path==='string'&&/^\/[\w/-]{1,160}$/.test(data.path)&&
        (data.body===undefined||data.body&&typeof data.body==='object'&&!Array.isArray(data.body)))
      if(data.path.endsWith('/live'))watch(link,ctx.stream)
      const result=await link.handle(data.path,data.body,{principal:ctx.principal,generation:data.generation,stream:ctx.stream})
      ensure(valid(link))
      return result
    }
    if(via){
      ensure(!/^\/(via|devices)(\/|$)/.test(via[2]))
      ensure(valid(link)&&equal(link.browser,ctx.browser))
      if(ctx.collaborationGrants)ensure(link.role==='control'&&ctx.collaborationGrants.get(id)===link.collaborationGrant)
      if(via[2].endsWith('/live')){
        ensure(!data&&ctx.stream,'实时输出仅支持读取。',400)
        watch(link,ctx.stream)
        const timer=setInterval(async()=>{
          try{
            const status=await owner.request('/status',undefined,ctx)
            if(!valid(link)||!canConnect(status)||!await ctx.principal.recheck())ctx.stream.end()
          }catch{ctx.stream.end()}
        },12000)
        timer.unref()
        ctx.stream.once('close',()=>clearInterval(timer))
      }
      let result
      try{
        result=await send(peer,'invoke',{id:local.id,grant:link.grant,path:via[2],generation:ctx.generation,body:data},
          {signal:link.controller.signal,stream:ctx.stream})
      }catch(error){
        // A rejected status check invalidates this grant. A denied action does not.
        if(via[2]==='/status'&&!data&&error.statusCode===403&&links.get(id)===link)drop(links,id)
        throw error
      }
      ensure(valid(link))
      return result
    }
    throw failure('未知的设备操作。',404)
  }
  return {route,close(){
    for(const links of [inbound,outbound])for(const id of links.keys())drop(links,id)
    connecting.clear()
    authorizing.clear()
  }}
}