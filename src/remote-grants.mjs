import {createHash} from 'node:crypto'
import {isIP} from 'node:net'
import {join} from 'node:path'
import {createDevicePolicy} from './device-policy.mjs'
import {readSelf} from './owner-identity.mjs'

const fail = (statusCode,message) => Object.assign(Error(message),{statusCode})

export function createRemoteGrants({directory,read=readSelf}) {
  const policy=createDevicePolicy(join(directory,'disabled-nodes'))
  async function devices() {
    const state=await read()
    const self=state?.Self
    if (state?.BackendState!=='Running' || !self?.Online || !self.ID || !self.UserID || self.Tags?.length)
      throw fail(503,'无法读取本机 Tailscale 身份。')
    return [self,...Object.values(state.Peer??{})]
      .filter(node=>node.ID && node.UserID===self.UserID && !node.Tags?.length && Array.isArray(node.TailscaleIPs))
      .map(node=>({
        id:createHash('sha256').update(JSON.stringify([self.ID,self.UserID,node.ID])).digest('base64url'),
        self:node.ID===self.ID,label:node.HostName || node.DNSName || node.OS || '设备',
        ips:node.TailscaleIPs
      }))
  }
  return {
    async check(ip) {
      if (!isIP(ip)) throw fail(403,'无法确认 Tailscale 来源设备。')
      const matches=(await devices()).filter(node=>node.ips.includes(ip))
      if (matches.length!==1) throw fail(403,'请使用同账号的 Tailscale 设备直连。')
      const {id,label,self}=matches[0]
      if (await policy.disabled(id)) throw fail(403,'此设备的远程工作区已停用，请在 Mac 本机重新启用。')
      return {id,label,self}
    },
    async list() {
      return Promise.all((await devices()).map(async ({id,label})=>({id,label,disabled:await policy.disabled(id)})))
    },
    async set(id,disabled) {
      if (!(await devices()).some(device=>device.id===id)) throw fail(404,'设备已变化，请刷新。')
      await policy.set(id,disabled)
    }
  }
}
