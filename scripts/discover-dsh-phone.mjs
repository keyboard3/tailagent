import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {isIP} from 'node:net'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {access} from 'node:fs/promises'
import {createOwnerClient} from '../src/owner-client.mjs'

export function phones(status) {
  if(status.BackendState!=='Running') throw Error('Tailscale 未连接')
  return Object.values(status.Peer??{}).filter(p=>p.Online&&p.OS==='android').map(p=>({
    name:p.DNSName?.split('.')[0]||p.HostName,
    ips:(p.TailscaleIPs??[]).filter(ip=>isIP(ip)===4&&/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
      ||isIP(ip)===6&&/^fd7a:115c:a1e0:/i.test(ip))
  }))
}

const endpoint=ip=>'http://'+(isIP(ip)===6?'['+ip+']':ip)+':3082'
export async function probe(ip) {
  try {
    const response=await fetch(endpoint(ip),{redirect:'manual',signal:AbortSignal.timeout(4000)})
    await response.body?.cancel()
    return 'HTTP '+response.status
  } catch(error) {return error.cause?.code||error.name}
}

async function main([target,bridge,token,...extra]) {
  if(extra.length||target&&(!bridge||!token)) throw Error('用法：node scripts/discover-dsh-phone.mjs [手机的 Tailscale IP 客户端路径 令牌文件路径]')
  const exe=process.platform==='win32'?join(process.env.ProgramFiles,'Tailscale','tailscale.exe'):'tailscale'
  const {stdout}=await promisify(execFile)(exe,['status','--json'],{windowsHide:true,timeout:8000,maxBuffer:4194304})
  const devices=phones(JSON.parse(stdout))
  if(!devices.length) throw Error('未发现在线 Android 设备')
  if(!target) {
    for(const {name,ips} of devices) {
      for(const ip of ips) console.log(name,endpoint(ip),await probe(ip))
    }
    return
  }
  // Never send credentials to a discovered LAN address or an unselected peer.
  if(!devices.some(p=>p.ips.includes(target))) throw Error('目标不在在线 Android 设备列表中')
  await Promise.all([access(bridge),access(token)])
  const client=createOwnerClient({executable:process.execPath,timeoutMs:10000,
    acpArgs:[resolve(bridge),endpoint(target),'--token-file',resolve(token)]})
  try {
    const result=await client.start()
    if(result?.protocolVersion!==1) throw Error()
    console.log('ACP v1',JSON.stringify(result.agentInfo?.name??'未知代理'))
  } catch {throw Error('ACP 初始化失败，请检查监听地址、客户端和令牌文件')}
  finally {await client.close().catch(()=>{})}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1})
