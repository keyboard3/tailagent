import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {pipeline} from 'node:stream/promises'

const limit=128*1024*1024
const root='/root/workspace/'
const sha=/^[a-f0-9]{64}$/i
const fail=(publicMessage,statusCode=502)=>{throw Object.assign(new Error(publicMessage),{publicMessage,statusCode})}
const extensions=/\.(apk|pdf|zip|tar|gz|7z|docx?|xlsx?|pptx?|csv|txt|md|json|png|jpe?g|webp|gif|mp[34]|wav)$/i

// Links identify candidates only. The phone independently verifies the session's published files.
export function artifacts(text,sessionKey){
  const files=new Map()
  if(typeof text!=='string'||!text.includes(root))return []
  for(const match of text.matchAll(/\[[^\]\n]{1,256}\]\(<?(\/root\/workspace\/[^<>\n)\r]{1,1024})>?\)/g)){
    let path
    try{path=decodeURIComponent(match[1])}catch{continue}
    const parts=path.slice(root.length).split('/')
    if(!extensions.test(path)||/[\\?#:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path)||
       parts.some(part=>!part||part.startsWith('.')||Buffer.byteLength(part)>255))continue
    files.set(path,{path,name:parts.at(-1)})
    if(files.size>=16)break
  }
  const digest=text.match(/\b[a-f0-9]{64}\b/ig)
  if(files.size===1&&digest?.length===1&&/sha-?256/i.test(text))
    files.values().next().value.sha256=digest[0].toLowerCase()
  return [...files.values()].map(file=>({...file,
    id:createHash('sha256').update(JSON.stringify([sessionKey,file.path,file.sha256])).digest('base64url')}))
}

export function resolveArtifact(session,id){
  if(typeof id!=='string'||!/^[-\w]{43}$/.test(id))fail('无效的文件标识。',400)
  for(let i=session.messages.length-1;i>=0;i--){
    const message=session.messages[i]
    if(message.role!=='answer')continue
    const file=artifacts(message.text,session.id).find(f=>f.id===id)
    if(file)return {...file,sessionId:session.sessionId}
  }
  fail('这条会话中没有该文件，请重新打开会话。',404)
}

async function phone(){
  // Read only the known single-file bridge's bootstrap. No evaluation, redirects or client URLs.
  const source=await readFile(join(homedir(),'.tailagent','dsh-phone-acp.mjs'),'utf8')
  const match=source.match(/^if \(argv\.length === 0\) argv\.push\("(http:\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}:3082)", "([^"\s]+)"\);/m)
  if(!match)fail('请更新手机桥接配置。')
  return {origin:match[1],token:match[2]}
}

let active=0
export async function sendArtifact(res,file,authorize,config=phone){
  if(active>=3)fail('下载任务较多，请稍后重试。',429)
  active++
  const abort=new AbortController()
  const stop=()=>abort.abort()
  const timer=setTimeout(stop,180000)
  res.once('close',stop)
  try{
    const {origin,token}=await config()
    await authorize()
    const upstream=await fetch(origin+'/v1/artifacts/download',{
      method:'POST',redirect:'error',signal:abort.signal,
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Accept-Encoding':'identity'},
      body:JSON.stringify({sessionId:file.sessionId,path:file.path})
    })
    if(upstream.status===404)fail('手机未提供此文件。请确认已接入下载接口，且文件仍在。',404)
    if(upstream.status===409)fail('手机上的文件已变化，请重新打包。',409)
    if(upstream.status===413)fail('文件超过 128 MiB。',413)
    if(upstream.status===429)fail('手机端下载任务较多，请稍后重试。',429)
    if(upstream.status!==200||upstream.headers.has('content-encoding'))fail('手机未能提供下载，请检查桥接授权。')
    const size=Number(upstream.headers.get('content-length'))
    const digest=upstream.headers.get('x-artifact-sha256')?.toLowerCase()
    if(!Number.isSafeInteger(size)||size<1||size>limit||!sha.test(digest))fail('手机返回的文件大小或校验信息无效。')
    if(file.sha256&&file.sha256!==digest)fail('文件与消息中的 SHA-256 不符，已阻止下载。',409)
    await authorize()
    const name=encodeURIComponent(file.name).replaceAll("'",'%27')
    res.writeHead(200,{'Content-Type':/\.apk$/i.test(file.name)?'application/vnd.android.package-archive':'application/octet-stream',
      'Content-Length':size,'Content-Disposition':"attachment; filename*=UTF-8''"+name,
      'X-Artifact-Name':name,'X-Artifact-SHA256':digest,'Cache-Control':'private, no-store',
      'Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff'})
    // Hold the last chunk so a corrupt or revoked stream can never complete.
    await pipeline(upstream.body,async function* verify(chunks){
      let last,bytes=0
      const hash=createHash('sha256')
      for await(const chunk of chunks){
        bytes+=chunk.length
        if(bytes>size)throw Error('length')
        hash.update(chunk)
        if(last)yield last
        last=chunk
      }
      if(bytes!==size||hash.digest('hex')!==digest)throw Error('integrity')
      await authorize()
      yield last
    },res,{signal:abort.signal})
  }catch(error){
    if(res.headersSent){res.destroy();return}
    if(error.publicMessage)throw error
    fail('手机连接中断或下载超时，请重试。')
  }finally{
    clearTimeout(timer)
    res.off('close',stop)
    stop()
    active--
  }
}
