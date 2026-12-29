import {request} from 'node:https'
import {isIP} from 'node:net'
import {createHash} from 'node:crypto'
import {readSelf} from './owner-identity.mjs'

export const failure=(message,statusCode=409)=>Object.assign(Error(message),{publicMessage:message,statusCode})
export function ensure(value,message='设备授权无效，请重新选择设备。',status=403){
  if(!value)throw failure(message,status)
}
export const deviceId=node=>createHash('sha256').update(node.ID).digest('base64url')

// No URL, port, IP or path supplied by an HTTP caller is used as a destination.
export function tailnetDirectory(host,read=readSelf,now=Date.now){
  let cache,at=0,inflight
  return async function directory(fresh=false){
    if(!fresh&&cache&&now()-at<5000)return cache
    if(!inflight)inflight=(async()=>{
      const state=await read(), self=state.Self
      ensure(state.BackendState==='Running'&&self?.ID&&self.UserID&&self.Online&&!self.Tags?.length&&
        self.DNSName.toLowerCase().replace(/\.$/,'')+':10443'===host,'无法核对本机 Tailscale 身份。')
      const peers=new Map()
      for(const node of Object.values(state.Peer||{})){
        if(!node.ID||node.ID===self.ID||node.UserID!==self.UserID||node.Tags?.length||!['macOS','windows'].includes(node.OS))continue
        const dns=node.DNSName?.toLowerCase().replace(/\.$/,'')||''
        if(!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns)||dns.slice(dns.indexOf('.'))!==host.slice(host.indexOf('.'),-6))continue
        const ip=node.TailscaleIPs?.find(ip=>isIP(ip)===4&&ip.startsWith('100.')&&+ip.split('.')[1]>=64&&+ip.split('.')[1]<=127)
        if(!ip)continue
        const id=deviceId(node)
        peers.set(id,{id,dns,ip,online:!!node.Online,name:(node.HostName||dns.split('.')[0]).slice(0,80),os:node.OS==='macOS'?'Mac':'Windows'})
      }
      cache={id:deviceId(self),peers,name:self.HostName}
      at=now()
      return cache
    })().finally(()=>{inflight=undefined})
    return inflight
  }
}

// Only the two peer protocol endpoints are callable. TLS verifies the peer's
// Serve hostname, while the socket connects to the current node's private IP.
export function exchange(peer,operation,envelope,{stream,signal,transport=request}={}){
  ensure(peer?.online,'设备已离线，请稍后重新连接。',503)
  ensure(['authorize','confirm','invoke','revoke'].includes(operation))
  const body=Buffer.from(JSON.stringify(envelope))
  ensure(body.length<=(operation==='invoke'&&envelope.path?.startsWith('/shared/workspace/threads')?29*1024*1024:420000),'请求过大。',413)
  const host=peer.dns+':10443'
  return new Promise((resolve,reject)=>{
    const offline=()=>failure('无法连接对方设备，请核对两端版本和网络。提交结果不明时请勿重发。',503)
    const req=transport({hostname:peer.ip,servername:peer.dns,agent:false,port:10443,method:'POST',signal,
      path:'/api/owner/devices/'+operation,headers:{Host:host,Origin:'https://'+host,'X-Mobile-Request':'1',
        'X-TailAgent-Link':'1','X-MobiDesk-Link':'1','Content-Type':'application/json','Content-Length':body.length}},async res=>{
      try{
        if(stream&&res.statusCode===200){
          ensure(res.headers['content-type']?.startsWith('application/x-ndjson'),'副端未提供实时输出。',502)
          if(stream.destroyed){res.destroy();resolve();return}
          stream.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'private, no-store, no-transform'})
          stream.flushHeaders?.()
          stream.once('close',()=>res.destroy())
          res.once('error',()=>stream.end())
          res.pipe(stream)
          resolve()
          return
        }
        const chunks=[]
        let size=0
        for await(const chunk of res){
          ensure((size+=chunk.length)<=24*1024*1024,'副端响应过大。',502)
          chunks.push(chunk)
        }
        const value=JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if(res.statusCode!==200)throw failure(operation!=='invoke'&&[403,404].includes(res.statusCode)?'对方未接受连接，请确认两台电脑的 Relay 都已更新并重启。':res.statusCode===404?'副端未升级或会话已不可用。':
          typeof value?.message==='string'?value.message.slice(0,180):'副端未确认请求。',res.statusCode>=400?res.statusCode:502)
        ensure(value&&typeof value==='object','副端响应无效。',502)
        resolve(value)
      }catch(e){res.destroy();reject(e.publicMessage?e:offline())}
    })
    req.setTimeout(operation!=='invoke'?15000:stream?35000:envelope.path==='/status'?6500:60000,()=>req.destroy(offline()))
    req.on('error',()=>reject(offline()))
    req.end(body)
  })
}
