import {randomUUID} from 'node:crypto'
import {mkdir, readFile, rename, stat, unlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {localPath} from './install-root.mjs'
import {ensure} from './device-link.mjs'

export function createDevicePolicy(root=localPath('disabled-devices')){
  function file(id){
    ensure(typeof id==='string'&&/^[\w-]{43}$/.test(id))
    return join(root,id)
  }
  async function disabled(id){
    try{
      await stat(file(id))
      return true
    }catch(error){
      if(error.code==='ENOENT')return false
      throw error
    }
  }
  async function set(id,value){
    const path=file(id)
    if(value){
      await mkdir(root,{recursive:true,mode:0o700})
      await writeFile(path,'',{flag:'wx',mode:0o600,flush:true}).catch(error=>{
        if(error.code!=='EEXIST')throw error
      })
    }else{
      await unlink(path).catch(error=>{
        if(error.code!=='ENOENT')throw error
      })
    }
  }
  async function alias(id){
    try{return await readFile(file(id)+'.name','utf8')}
    catch(error){if(error.code==='ENOENT')return '';throw error}
  }
  async function setAlias(id,value){
    ensure(typeof value==='string'&&value.length<=48&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
      '名称最多 48 个字符，不能包含换行或控制字符。',400)
    const path=file(id)+'.name'
    const name=value.trim()
    if(!name){
      await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error})
      return ''
    }
    await mkdir(root,{recursive:true,mode:0o700})
    const tmp=path+'.'+randomUUID()
    try{
      await writeFile(tmp,name,{flag:'wx',mode:0o600,flush:true})
      await rename(tmp,path)
    }finally{await unlink(tmp).catch(()=>{})}
    return name
  }
  return {disabled,set,alias,setAlias}
}
