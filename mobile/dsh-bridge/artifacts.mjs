// Import into the phone's existing Node HTTP bridge, AFTER bearer authentication.
import {constants} from 'node:fs'
import {open,realpath} from 'node:fs/promises'
import {resolve,relative,isAbsolute,sep} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {createHash} from 'node:crypto'

const limit=128*1024*1024
const prefix='/root/workspace/'
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=1024&&!/[\x00-\x1f]/.test(id)
const validPath=path=>typeof path==='string'&&path.startsWith(prefix)&&path.length<=1024&&
  !/[\\?#:\x00-\x1f\x7f]/.test(path)&&path.slice(prefix.length).split('/').every(x=>x&&!x.startsWith('.'))
const outside=path=>isAbsolute(path)||path==='..'||path.startsWith('..'+sep)

// lookup must use trusted build/export records. A chat message alone is not a grant.
export function createArtifactHandler({lookup,root='/root/workspace'}){
  if(typeof lookup!=='function')throw TypeError('Missing artifact lookup')
  let active=0
  return async function download(req,res){
    const error=(status,code)=>{
      if(res.headersSent||res.destroyed)return res.destroy()
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify({error:code}))
    }
    if(req.method!=='POST'||req.url!=='/v1/artifacts/download')return error(404,'not_found')
    if(req.headers['content-type']?.split(';')[0]!=='application/json')return error(415,'json_required')
    if(active>=3)return error(429,'busy')
    active++
    let file
    try{
      const chunks=[]
      let bytes=0
      for await(const chunk of req){
        bytes+=chunk.length
        if(bytes>8192)return error(413,'request_too_large')
        chunks.push(chunk)
      }
      let data
      try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return error(400,'invalid_request')}
      if(!validId(data?.sessionId)||!validPath(data?.path))return error(400,'invalid_request')
      const {sessionId,path}=data
      const record=await lookup(sessionId,path)
      if(!record||record.sessionId!==sessionId||record.path!==path||!/^[a-f0-9]{64}$/i.test(record.sha256))
        return error(404,'not_published')
      const base=await realpath(root)
      const target=resolve(base,path.slice(prefix.length))
      if(outside(relative(base,target))||await realpath(target)!==target)return error(403,'invalid_path')
      file=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      const stat=await file.stat()
      if(!stat.isFile()||stat.nlink!==1||stat.size<1)return error(404,'not_file')
      if(stat.size>limit)return error(413,'too_large')
      const hash=createHash('sha256')
      for await(const chunk of file.createReadStream({autoClose:false,start:0,end:stat.size-1}))hash.update(chunk)
      const digest=hash.digest('hex')
      if(digest!==record.sha256.toLowerCase())return error(409,'file_changed')
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':stat.size,
        'X-Artifact-SHA256':digest,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      await pipeline(file.createReadStream({start:0,end:stat.size-1,autoClose:false}),res)
    }catch(e){error(e.code==='ENOENT'?404:500,'unavailable')}
    finally{active--;await file?.close().catch(()=>{})}
  }
}
