import {randomUUID} from 'node:crypto'

// One offer per native connection. Never cache the key, RPC response or raw errors.
const offers=new WeakMap()
export function providerRequest(data){
  return data?.action==='providerList'||data?.action==='providerSave'
}
export function validProviderRequest(data){
  const saving=data.action==='providerSave'
  return typeof data.epoch==='string'&&Object.keys(data).length===(saving?5:2)&&
    (!saving||typeof data.id==='string'&&/^[a-z0-9-]{1,48}$/.test(data.id)&&
      typeof data.ticket==='string'&&typeof data.secret==='string'&&/^[A-Za-z0-9._~+/=:-]{4,2048}$/.test(data.secret))
}
export async function manageProviders(p,data,authorize){
  const offer=offers.get(p)
  if(data.action==='providerSave'){
    if(!offer||offer.ticket!==data.ticket||!offer.allowed.has(data.id)||Date.now()>=offer.until)
      return {status:'rejected'}
    offers.delete(p)
    await authorize()
    if(Date.now()>=offer.until)return {status:'rejected'}
    try{
      const reply=await p.client.request('providerSave',{target:offer.target,id:data.id,secret:data.secret})
      await authorize()
      if(reply?.status==='rejected'&&reply.reason==='managed')return {status:'rejected',reason:'managed'}
      return {status:['saved','rejected','unsupported'].includes(reply?.status)?reply.status:'unknown'}
    }catch{return {status:'unknown'}}
  }
  offers.delete(p)
  await authorize()
  const result=await p.client.request('providerList',{}).catch(()=>null)
  await authorize()
  if(!/^[a-f0-9]{64}$/.test(result?.target)||!/^[a-zA-Z0-9_-]{1,64}$/.test(result?.profile||'')||
      !Array.isArray(result.providers))return {providers:[],reason:'unsupported'}
  const providers=[]
  const allowed=new Set()
  for(const row of result.providers){
    if(!row||typeof row.id!=='string'||!/^[a-z0-9-]{1,48}$/.test(row.id)||typeof row.name!=='string'||
        !['key','login','external'].includes(row.kind))continue
    const {id,name,kind}=row
    const configured=typeof row.configured==='boolean'?row.configured:null
    const writable=!result.reason&&row.writable===true&&kind==='key'&&configured!==null
    if(writable)allowed.add(id)
    providers.push({id,name,kind,configured,writable})
  }
  const ticket=allowed.size?randomUUID():undefined
  if(ticket)offers.set(p,{ticket,allowed,target:result.target,until:Date.now()+300_000})
  return {providers,profile:result.profile,ticket,reason:result.reason==='managed'?'managed':undefined}
}
