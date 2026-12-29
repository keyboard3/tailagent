import { names, type Platform } from './platform'

type Visit = { platform: Platform; alias: string; title: string; at: number; id?: string; device?:string; host?:string }
type Local = Visit & { id: string }
const sources = new Map<Platform, string>()
const otherVisits = new Map<string,Visit[]>()
let activeDevice = '', activeHost = document.documentElement.hasAttribute('data-windows')?'Windows':'Mac'
export function changeDevice(id:string,name:string){
  if(activeDevice===id)return
  otherVisits.set(activeDevice,recent().filter(v=>!v.device).map(v=>({
    id:v.id,alias:v.alias,platform:v.platform,title:v.title,at:v.at,device:activeDevice,host:activeHost
  })).slice(0,5))
  otherVisits.delete(id)
  activeDevice=id;activeHost=name
  sources.clear();remote=[];target='';imported=false
}
export function forgetDevice(id:string){
  otherVisits.delete(id)
  if(id===activeDevice){sources.clear();remote=[];target=''}
}
export function acrossDevices(){
  return [...recent(),...Array.from(otherVisits.values()).flat().filter(valid)].sort((a,b)=>b.at-a.at)
}
const isPrivateHost = location.protocol === 'https:' && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(location.hostname)
export const splitCodex = isPrivateHost && location.port === '10443' && document.documentElement.hasAttribute('data-companion')
const maxAge = 30 * 60 * 1000
const valid = (v: Visit) => v && Object.hasOwn(names, v.platform) && typeof v.title === 'string' &&
  typeof v.alias === 'string' && /^[a-f0-9-]{36}$/.test(v.alias) && v.title.length <= 80 &&
  Number.isFinite(v.at) && v.at <= Date.now() && v.at > Date.now() - maxAge
function read(name: string): Local[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(name) || '[]')
    return list.filter(valid).slice(0, 8)
  } catch { return [] }
}
function save(name: string, list: Visit[]) {
  try { sessionStorage.setItem(name, JSON.stringify(list.slice(0, 8))) } catch { /* session-only enhancement */ }
}
let remote: Visit[] = []
let target = ''
// A request jump is consumed alongside the exact thread. Never put it in
// visit history, cross-origin handoff data or a URL.
export type RequestTarget={scope:string; generation:string; id:string; requestId:string}
let exact: {platform:Platform;scope:string;id:string;request?:RequestTarget}|undefined
export function aimThread(platform:Platform,scope:string,id:string,request?:RequestTarget){ exact={platform,scope,id,request} }
export function incomingRequest(){
  return exact?.platform==='codex'?exact.request:undefined
}
export function takeExact(platform:Platform,scope:string){
  if(exact?.platform!==platform)return ''
  const row=exact
  exact=undefined
  return row.scope===scope?row.id:''
}
let imported = false
export function recentThread(platform: Platform, scope: string, alias: string) {
  return read('tailagent:visits:' + platform + ':' + scope).find(row => row.alias === alias)?.id
}
export function activate(platform: Platform, scope: string, consume = true) {
  if (!scope) return ''
  const key = 'tailagent:visits:' + platform + ':' + scope
  const old = sources.get(platform)
  if (old && old !== key) { remote = []; target = '' }
  sources.set(platform, key)
  const cache = 'tailagent:across:' + scope
  if (imported) { save(cache, remote); imported = false }
  else if (!remote.length) remote = read(cache)
  if(consume && exact?.platform===platform)return takeExact(platform,scope)
  const id = consume && read(key).find(row => row.alias === target)?.id
  if (id) target = ''
  return id || ''
}
export function visit(platform: Platform, id: string, title: string) {
  const key = sources.get(platform)
  if (!key || !id) return
  const rows = read(key)
  const alias = rows.find(row => row.id === id)?.alias || crypto.randomUUID()
  save(key, [{ platform, alias, title: title.slice(0, 72), at: Date.now(), id } as Local, ...rows.filter(row => row.id !== id)])
}
export function recent(): Visit[] {
  return [...Array.from(sources.values()).flatMap(read), ...remote.filter(v => !sources.has(v.platform))]
    .filter(valid).sort((a,b) => b.at - a.at)
}
export function aim(alias = '') { target = alias; exact=undefined }

// Same private host, separate origins. Pass a one-use encrypted envelope on top-level
// navigation. The fragment contains only fresh random key material, never thread data.
// No cross-origin API, shared login, raw IDs, draft text or message body is transferred.
const bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const encode = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const cookie = (nonce: string, value: string, seconds: number) => {
  document.cookie = '__Host-md-' + nonce + '=' + value + '; Max-Age=' + seconds + '; Path=/; Secure; SameSite=Strict'
}
export async function navigate(name: Platform | 'platforms', alias = '') {
  const url = new URL('/', location.origin)
  url.port = name === 'codex' ? '10443' : '10444'
  url.hash = name === 'codex' ? '' : name
  if (isPrivateHost && url.port !== location.port && recent().length) {
    try {
      const nonce = crypto.randomUUID()
      const raw = crypto.getRandomValues(new Uint8Array(32))
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const rows = recent().filter(v => name === 'codex' ? v.platform !== 'codex' : v.platform === 'codex')
        .slice(0, 5).map(({platform,alias,title,at}) => ({platform,alias,title,at}))
      const data = new TextEncoder().encode(JSON.stringify({ rows, alias, at: Date.now(), name }))
      const box = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, data)
      cookie(nonce, encode(iv) + encode(new Uint8Array(box)), 45)
      url.hash = name + '~' + nonce + '~' + encode(raw)
    } catch { /* Still navigate when storage is disabled. */ }
  }
  location.assign(url.href)
}
export async function receive() {
  if (!isPrivateHost) return
  const parts = /^#(hermes|deepseek|codex|platforms)~([a-f0-9-]{36})~([a-zA-Z0-9+/=]{44})$/.exec(location.hash)
  if (!parts) return
  const [,name,nonce,secret] = parts
  history.replaceState(history.state, '', location.pathname + (name === 'codex' ? '' : '#' + name))
  try {
    const prefix = '__Host-md-' + nonce + '='
    const value = document.cookie.split('; ').find(s => s.startsWith(prefix))?.slice(prefix.length)
    if (!value) return
    cookie(nonce, '', 0)
    const key = await crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false, ['decrypt'])
    const data = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes(value.slice(0,16))}, key, bytes(value.slice(16)))
    const payload = JSON.parse(new TextDecoder().decode(data))
    if (payload.name !== name || Math.abs(Date.now() - payload.at) > 45000 || !Array.isArray(payload.rows)) return
    remote = payload.rows.filter(valid).slice(0,5)
    imported = true
    target = typeof payload.alias === 'string' ? payload.alias : ''
  } catch { /* Expired handoff: load the authenticated platform normally. */ }
}