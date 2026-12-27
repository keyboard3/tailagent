import {randomBytes,randomInt,timingSafeEqual} from 'node:crypto'
import {tailnetDirectory,exchange,ensure,failure} from './device-link.mjs'

const secret=()=>randomBytes(32).toString('base64url')
const key=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)
const equal=(a,b)=>key(a)&&key(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const lifetime=12*60*60*1000

export function createDevices({owner,host,windows,directory=tailnetDirectory(host),send=exchange,now=Date.now}){
  const links=new Map(),pending=new Map()
  function drop(id){
    const old=links.get(id)
    if(!old)return
    links.delete(id)
    clearTimeout(old.timer)
    old.controller.abort()
    for(const stream of old.streams)stream.end()
  }
  function save(id,value){
    drop(id)
    const link={...value,controller:new AbortController(),streams:new Set()}
    link.timer=setTimeout(()=>drop(id),Math.max(1,value.until-now()))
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
    const incoming=path==='/devices/accept'||path==='/devices/invoke'
    ensure(incoming===!!ctx.linkRequest)
    const via=/^\/via\/([\w-]{43})(\/[\w/-]+)$/.exec(path)
    const id=via?.[1]||data?.id
    if(!incoming){
      const status=await owner.request('/status',undefined,ctx)
      const manageMac=!windows&&(path==='/devices'||path==='/devices/forget')
      ensure(manageMac||status.paired||status.mode==='desktop','请在主控浏览器操作。')
      if(data&&!via)ensure(ctx.generation===status.generation,'控制状态已变更，请刷新。',409)
    }
    const local=await directory(!!data&&!via&&path!=='/devices/invoke')
    const peer=local.peers.get(id)
    const link=links.get(id)
    const valid=entry=>entry&&entry.channel===channel&&entry.until>now()&&links.get(id)===entry
    if(path==='/devices'&&!data){
      const devices=[]
      for(const p of local.peers.values()){
        if(windows?p.os!=='Mac':p.os!=='Windows')continue
        if(!windows&&links.has(p.id)&&!links.get(p.id).handle.permitted())drop(p.id)
        const saved=links.get(p.id)
        const linked=saved&&saved.channel===channel&&saved.until>now()&&(!windows||equal(saved.browser,ctx.browser))
        devices.push({id:p.id,name:p.name,os:p.os,online:p.online,
          ...(linked?{role:saved.role,until:saved.until}:{})})
      }
      return {devices,primary:windows,name:local.name}
    }
    ensure(key(id)&&peer&&(windows?peer.os==='Mac':peer.os==='Windows'),'设备不在当前账号的设备列表中。')
    if(path==='/devices/forget'&&data){
      ensure(!windows||equal(ctx.browser,(link||pending.get(id))?.browser))
      drop(id)
      pending.delete(id)
      return {removed:true}
    }
    if(windows&&path==='/devices/start'&&data){
      ensure(peer.online,'Mac 当前离线。',503)
      const browser=key(ctx.browser)?ctx.browser:secret()
      ctx.setBrowser(browser)
      const code=String(randomInt(10000000,100000000))
      pending.set(id,{code,channel,browser,until:now()+300000,tries:5})
      return {code}
    }
    if(windows&&path==='/devices/accept'&&data){
      const pin=pending.get(id)
      ensure(pin&&pin.until>now()&&pin.channel===channel&&pin.tries-- > 0&&typeof data.code==='string'&&
        /^\d{8}$/.test(data.code)&&timingSafeEqual(Buffer.from(pin.code),Buffer.from(data.code)),'配对码错误或已过期，请重新生成。')
      ensure(['read','control'].includes(data.role)&&key(data.grant))
      pending.delete(id)
      save(id,{browser:pin.browser,channel,role:data.role,grant:data.grant,until:now()+lifetime})
      return {linked:true,id:local.id}
    }
    if(!windows&&path==='/devices/share'&&data){
      ensure(['read','control'].includes(data.role)&&typeof data.code==='string'&&/^\d{8}$/.test(data.code),'请填写主端的 8 位配对码。')
      const grant=secret()
      let entry
      const handle=owner.grantDevice(ctx,data.role,()=>!!valid(entry))
      const result=await send(peer,'accept',{id:local.id,code:data.code,role:data.role,grant})
      ensure(result.linked===true&&result.id===id,'主端身份不匹配。')
      entry=save(id,{channel,role:data.role,grant,handle,until:now()+lifetime})
      return {linked:true}
    }
    if(!windows&&path==='/devices/invoke'&&data){
      ensure(valid(link)&&equal(link.grant,data.grant))
      ensure(typeof data.path==='string'&&/^\/[\w/-]{1,160}$/.test(data.path)&&
        (data.body===undefined||data.body&&typeof data.body==='object'&&!Array.isArray(data.body)))
      if(data.path.endsWith('/live'))watch(link,ctx.stream)
      const result=await link.handle(data.path,data.body,{principal:ctx.principal,generation:data.generation,stream:ctx.stream})
      ensure(valid(link))
      return result
    }
    if(windows&&via){
      ensure(valid(link)&&equal(link.browser,ctx.browser))
      if(via[2].endsWith('/live')){
        ensure(!data&&ctx.stream,'实时输出仅支持读取。',400)
        watch(link,ctx.stream)
        const timer=setInterval(async()=>{
          try{
            const status=await owner.request('/status',undefined,ctx)
            if(!valid(link)||!(status.paired||status.mode==='desktop')||!await ctx.principal.recheck())ctx.stream.end()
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
        if(via[2]==='/status'&&!data&&error.statusCode===403&&links.get(id)===link)drop(id)
        throw error
      }
      ensure(valid(link))
      return result
    }
    throw failure('未知的设备操作。',404)
  }
  return {route,close(){for(const id of links.keys())drop(id);pending.clear()}}
}
