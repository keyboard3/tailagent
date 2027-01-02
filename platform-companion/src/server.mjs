import {fileURLToPath} from 'node:url'
import {createServer} from 'node:http'
import {createWebAssets,isWebAsset} from './web-assets.mjs'
import {createServeIdentity} from './owner-identity.mjs'
import {createPlatforms} from './platforms.mjs'
import {serveReader} from '../../src/reader.mjs'

import {parsePlatformUpload} from './platform-upload.mjs'

const limit=400000
const uploadLimit=20*1024**2+128*1024
const activity=/^\/api\/platforms\/(hermes|deepseek|antigravity)\/activity$/
const route=/^\/api\/platforms(?:\/(hermes|deepseek|antigravity)(?:\/([\w-]{43})(?:\/(\d{1,12}))?)?)?$/
const actions=new Set(['connect','ensure','more','new','disconnect','browse','add','create','quota','imageInventory','imageRemove','providerList','providerSave'])
const sessionActions=new Set(['open','older','read','send','cancel','model','effort','permission','answer','steer','accountUsage','subagents','imageRead'])

export function createCompanion({host,identify=createServeIdentity(host),platforms=createPlatforms(),assets=createWebAssets({dist:fileURLToPath(new URL('../dist/',import.meta.url)),windows:true})}){
  if(!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:10444$/.test(host))throw Error('Invalid private host')
  let uploading=0
  const origin='https://'+host
  const server=createServer({requestTimeout:15000,headersTimeout:10000},async (req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-src https: http:; frame-ancestors 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'")
    function json(status,body){
      if(res.destroyed||res.headersSent)return
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(body))
    }
    const deny=()=>json(403,{message:'请用这台电脑所属的 Tailscale 账号打开私网入口。'})
    let uploadSlot=false
    try{
      const {headers:h,url:path,method}=req
      if(h.host!==host||req.headersDistinct.host?.length!==1||!['GET','POST'].includes(method))return deny()
      const write=method==='POST'
      const launch=!write&&path==='/'&&h['sec-fetch-mode']==='navigate'&&h['sec-fetch-dest']==='document'
      if(!launch&&((h.origin&&h.origin!==origin)||(h['sec-fetch-site']&&!['same-origin','none'].includes(h['sec-fetch-site']))))return deny()
      const contentType=h['content-type']?.split(';')[0]
      const multipart=write&&contentType==='multipart/form-data'
      if(write&&(h.origin!==origin||(!multipart&&contentType!=='application/json')))return deny()
      const match=route.exec(path)||(!write&&activity.exec(path))
      const preview=write&&path==='/api/file-preview'
      const reader=method==='GET'&&path.split('?',1)[0]==='/api/reader'
      const asset=!write&&isWebAsset(path)&&path!=='/sw.js'
      if(!match&&!reader&&!asset&&!preview)return json(404,{message:'没有这个入口。'})
      if((match||reader||preview)&&h['x-mobile-request']!=='1')return deny()
      const who=await identify(req,write)
      if(!who?.key)return deny()
      if(reader)return await serveReader(req,res,new URL(path,origin).searchParams.get('url'))
      if(asset){
        const {status,headers,body}=await assets(path,h['accept-encoding'])
        if(status!==200)return json(404,{message:'请重新打开页面。'})
        res.writeHead(status,{'Content-Type':headers['Content-Type'],...(headers['Content-Encoding']?{'Content-Encoding':headers['Content-Encoding']}: {})})
        res.end(body)
        return
      }
      let data
      if(write){
        if(preview?multipart:(!match[1]||match[3]||(multipart&&!match[2])))return deny()
        if(multipart){
          if(uploading>=2)return json(503,{message:'附件上传繁忙，请稍后再试。'})
          uploading++
          uploadSlot=true
        }
        const max=multipart?uploadLimit:limit
        if(Number(h['content-length'])>max)return json(413,{message:'请求过大。'})
        const chunks=[]
        let size=0
        for await(const chunk of req.iterator({destroyOnReturn:false})){
          size+=chunk.length
          if(size>max)return json(413,{message:'消息过长。'})
          chunks.push(chunk)
        }
        const bytes=Buffer.concat(chunks)
        if(multipart){
          try{data=await parsePlatformUpload(bytes,h['content-type'])}
          catch(e){return json(e.statusCode||400,{message:e.statusCode?e.message:'附件格式错误。'})}
          if(!data)return json(400,{message:'附件请求格式错误。'})
          if((await identify(req,true))?.key!==who.key)return deny()
        }else{
          try{data=JSON.parse(bytes.toString('utf8'))}catch{return json(400,{message:'请求格式错误。'})}
          if(Object.hasOwn(data??{},'files'))return deny()
        }
        if(!data||typeof data!=='object'||Array.isArray(data))return deny()
        if(!preview&&!(match[2]?sessionActions:actions).has(data.action))return deny()
        if(['answer','steer','accountUsage','subagents','imageRead','imageInventory','imageRemove','providerList','providerSave'].includes(data.action)&&(preview||match[1]!=='hermes'))return deny()
      }
      const recheck=async()=>{
        if((await identify(req,true))?.key!==who.key)
          throw Object.assign(new Error(),{statusCode:403,publicMessage:'设备身份已变化，请重新核对。'})
      }
      if(preview){
        const result=await platforms.previewFile(data,who.key)
        await recheck()
        return json(result.confirm?409:200,result)
      }
      json(200,await platforms.request(path.slice(4),data,who.key,data?.files?recheck:undefined,{authorize:recheck}))
    }catch(e){
      if(e.publicMessage)return json(e.statusCode,{message:e.publicMessage})
      json(503,{message:'平台未能确认操作，请重新核对会话。'})
    }finally{if(uploadSlot)uploading--}
  })
  return {server,platforms}
}
