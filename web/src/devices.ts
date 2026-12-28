import type { InjectionKey, Ref } from 'vue'
import type { Platform } from './platform'

export type DeviceRole = 'read' | 'control'
export type Device = { id:string; name:string; os:'Windows'|'Mac'; online:boolean; role?:DeviceRole; until?:number; inboundRole?:DeviceRole; inboundUntil?:number }
export type DeviceHub = {
  current: Ref<Device | undefined>
  restricted: Ref<boolean>
  open: () => void
  jump: (id:string, platform:Platform, alias:string) => void
}
export const deviceKey:InjectionKey<DeviceHub> = Symbol('devices')
export const localEntry = location.protocol==='http:' && ['127.0.0.1','localhost'].includes(location.hostname)
export const deviceEntry = location.protocol==='https:' && location.port==='10443' && location.hostname.endsWith('.ts.net')
