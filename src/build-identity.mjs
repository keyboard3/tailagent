import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'

// Compare source trees across Git checkouts with different line endings.
export function sourceId(dir){
  const hash=createHash('sha256')
  function visit(path){
    const entries=readdirSync(join(dir,path),{withFileTypes:true})
    for(const item of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      const name=item.name
      const file=path+name
      const entry=join(dir,file)
      if(item.isDirectory())visit(file+'/')
      else if(item.isFile()&&/\.(mjs|py)$/.test(name)){
        hash.update(file+'\0').update(readFileSync(entry,'utf8').replaceAll('\r\n','\n')).update('\0')
      }
    }
  }
  visit('')
  return hash.digest('hex').slice(0,12)
}

export async function deploymentInfo(serveAsset,backend){
  const info={backend}
  try{
    const page=await serveAsset('/','identity')
    if(page.status!==200)return info
    const html=String(page.body)
    const entry=html.match(/src="\/assets\/index-([\w-]{8,32})\.js"/)
    const css=html.match(/href="\/assets\/index-([\w-]{8,32})\.css"/)
    if(entry&&css)info.web=entry[1]+'.'+css[1]
    const marker=html.match(/name="tailagent-build" content="([a-f0-9]{40}|unknown)(-dirty)?:([a-f0-9]{12})"/)
    if(marker){
      if(marker[1]!=='unknown')info.base=marker[1]
      info.modified=!!marker[2]
      info.expectedBackend=marker[3]
    }
  }catch{} // Maintenance remains available when the web worker is down.
  return info
}
