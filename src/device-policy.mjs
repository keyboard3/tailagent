import {mkdir, stat, unlink, writeFile} from 'node:fs/promises'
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
  return {disabled,set}
}
