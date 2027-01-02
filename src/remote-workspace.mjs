import {createRemoteGrants} from './remote-grants.mjs'
import {createRemoteMac} from './remote-mac.mjs'

import {createTakeover} from './remote-takeover.mjs'

const fail = (statusCode, message) => Object.assign(Error(message), {statusCode})

function landscapeSize({width,height}) {
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||height<=0||width<=height)
    throw fail(400,'请提供横向的屏幕可用宽度和高度。')
  const scale=Math.min(900/height,2048/width)
  const even=n=>2*Math.round(n*scale/2)
  const short=even(height)
  const size={width:Math.max(short+2,even(width)),height:short}
  if(size.height<320) throw fail(400,'屏幕比例超出虚拟屏支持的范围。')
  return size
}

export function createRemoteWorkspace({directory, hermesDestination, windowsStatus, mac = windowsStatus ? null : createRemoteMac(), grants = createRemoteGrants({directory}), takeover = windowsStatus ? null : createTakeover({directory})}) {
  return async function workspace(body, {local, principal, ip, cancelled}) {
    let device
    async function verify(live) {
      if (live && cancelled()) throw fail(403,'连接已关闭。')
      if (local) return
      if (!principal?.key || !await principal.recheck()) throw fail(403,'请使用同账号的直连设备。')
      const current = await grants.check(ip)
      if (live && cancelled()) throw fail(403,'连接已关闭。')
      if (device && current.id !== device.id) throw fail(403,'设备身份已变化。')
      device = current
    }
    const authorize=()=>verify(true)
    const owner=()=>local?'local':device.id
    async function result(status) {
      const devices = local ? await grants.list() : undefined
      await authorize()
      return local ? {...status,local,devices} : {...status,local,device}
    }
    async function view(status) {
      status={...status,takeover:await takeover.status(owner(),local)}
      if(!local&&!device?.self&&status.running&&!status.takeover.active&&mac.desktopOrigin){
        try {status.desktop=await takeover.desktop(await mac.desktopOrigin(),status.takeover)}
        catch {status.message??='暂时无法读取主屏，请检查 TailRemote 后刷新。'}
      }
      if(device?.self && !status.takeover.active) status.takeover={...status.takeover,available:false,reason:'请从手机或其他设备发起接管。'}
      return result(status)
    }
    await authorize()
    const currentStatus = async () => windowsStatus ? result(await windowsStatus()) : view(await mac.status())
    if (!body) return currentStatus()
    const {action,id} = body
    if (action === 'enable' || action === 'revoke') {
      if (!local) throw fail(403,'只能在本机页面管理设备。')
      await grants.set(id,action === 'revoke')
      if(action==='revoke') await takeover?.revoke(id)
      return currentStatus()
    }
    if (windowsStatus) throw fail(400,'此 Windows 工作区不支持该操作。')
    if(action==='authorizeTakeover'){
      if(!local) throw fail(403,'只能在 Mac 本机申请系统权限。')
      await takeover.authorize()
      return view(await mac.status())
    }
    if(action==='release'){
      await takeover.release(owner(),local)
      return view(await mac.status())
    }
    if(takeover.active) throw fail(409,'请先恢复桌面。')
    if(action==='hermes'){
      if(local||device?.self||!hermesDestination)throw fail(403,'请从另一台直连设备打开 Hermes。')
      if(Object.keys(body).length!==4||typeof id!=='string'||!/^[-\w]{43}$/.test(id)||
          typeof body.epoch!=='string'||typeof body.ticket!=='string')throw fail(400,'无效的 Hermes 会话。')
      const url=await hermesDestination(body,principal)
      return view(await mac.openHermes(url,async()=>{
        await authorize()
        if(takeover.active||url!==await hermesDestination(body,principal))throw fail(409,'工作区已变化，请重试。')
        await authorize()
        if(takeover.active)throw fail(409,'请先恢复桌面。')
      }))
    }
    if(action==='takeover'||action==='landscape'){
      if(local||device?.self) throw fail(403,'请从另一台设备接管这台 Mac。')
      const wide=action==='landscape'
      let prepareLandscape
      if(wide&&('width' in body||'height' in body)){
        if(Object.keys(body).length!==3) throw fail(400,'无效的横屏接管参数。')
        const size=landscapeSize(body)
        prepareLandscape=check=>mac.prepareLandscape(size,check)
      }
      const prepare=wide?async()=>({installed:true,running:true,origin:await mac.desktopOrigin()})
        :check=>mac.run({...body,action:'prepare'},check)
      return takeover.start(owner(),prepare,authorize,()=>verify(false),wide,{prepareLandscape,view})
    }
    if (action === 'windows') {
      const result = await mac.windows()
      await authorize()
      return result
    }
    if (!['prepare','open','move'].includes(action)) throw fail(400,'未知的远程工作区操作。')
    return view(await mac.run(body, authorize))
  }
}
