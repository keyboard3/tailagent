import {createHash,randomUUID} from 'node:crypto'
import {hostname,userInfo} from 'node:os'
import {dirname} from 'node:path'
import {lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {localPath} from './install-root.mjs'

const key=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)
const thread=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
function localHost(){
  const {username,homedir}=userInfo()
  return createHash('sha256').update(JSON.stringify([hostname(),username,homedir])).digest('base64url')
}

// An installation-local preference, never a login ticket or an instruction
// to start a turn. The scope and principal must be verified again on startup.
export function ownerRecovery({file=localPath('owner-recovery.json'),device=localHost(),platformKey}={}){
  function valid(value){
    return value?.version===1&&value.device===device&&key(value.scope)&&
      (value.principal===null||key(value.principal))&&Array.isArray(value.threads)&&
      value.threads.length<=1024&&value.threads.every(thread)&&new Set(value.threads).size===value.threads.length
  }
  function save(scope,principal,threads){
    const value={version:1,device,scope,principal:principal??null,threads}
    if(!valid(value))throw Error('无法保存主控恢复信息。')
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    const tmp=file+'.'+randomUUID()
    try{
      writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true})
      renameSync(tmp,file)
    }catch(error){
      try{unlinkSync(tmp)}catch{}
      throw error
    }
  }
  function clear(){
    try{unlinkSync(file)}catch(error){if(error.code!=='ENOENT')throw error}
  }
  async function read(){
    let stat
    try{stat=lstatSync(file)}catch(error){if(error.code==='ENOENT')return;throw error}
    if(!stat.isFile()||stat.nlink!==1||stat.size>65536)throw Error('主控恢复文件无效。')
    const value=JSON.parse(readFileSync(file,'utf8'))
    if(!valid(value)||value.principal!==null&&await platformKey?.(true)!==value.principal)
      throw Error('设备身份已改变。')
    return value
  }
  return {read,save,clear}
}
