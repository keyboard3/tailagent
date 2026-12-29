import type { InjectionKey, Ref } from 'vue'
import type { AgentFilter, Platform, External } from './platform'

export type DeviceRole = 'read' | 'control'
export type Device = { id:string; name:string; alias?:string; os:'Windows'|'Mac'; online:boolean; role?:DeviceRole; until?:number; inboundRole?:DeviceRole; inboundUntil?:number; shared?:boolean; disabled?:boolean; version?:string }
export function availablePeer(peer:Device){
  return peer.online && peer.shared===true && peer.disabled===false
}
export type DeviceHub = {
  current: Ref<Device | undefined>
  autoShared: Ref<boolean>
  localAlias: Ref<string>
  peers: Ref<Device[]>
  all: Ref<boolean>
  filter: Ref<AgentFilter>
  installed: Ref<External[]>
  expanded: Set<string>
  previewKeys: Set<string>
  scrollOffsets: Map<string,number>
  startExternal: (name:External) => void
  start: (device:string, scope:string, project:string) => void
  select: (peer?:Device) => void
  showAll: () => void
  restricted: Ref<boolean>
  open: () => void
  jump: (id:string, platform:Platform, alias:string) => void
}
export const deviceKey:InjectionKey<DeviceHub> = Symbol('devices')
export const localEntry = location.protocol==='http:' && ['127.0.0.1','localhost'].includes(location.hostname)
export const deviceEntry = location.protocol==='https:' && location.port==='10443' && location.hostname.endsWith('.ts.net')
