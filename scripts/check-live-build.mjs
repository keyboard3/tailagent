// Run on the host itself. Compare the served web assets, even for an unmanaged launch.
import {readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const origin='http://127.0.0.1:4327'
function entries(html){
  return {
    js:html.match(/<script\b[^>]*\ssrc="(\/assets\/index-[\w-]+\.js)"/)?.[1],
    css:html.match(/<link\b[^>]*\shref="(\/assets\/index-[\w-]+\.css)"/)?.[1],
    worker:'/sw.js'
  }
}

export async function checkLiveBuild(dist,request=fetch){
  async function get(path){
    const response=await request(origin+path,{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{'X-Mobile-Request':'1','Cache-Control':'no-store'}
    })
    if(response.status!==200)throw Error()
    return response
  }
  const html=await readFile(join(dist,'index.html'),'utf8')
  const expected=entries(html)
  if(!expected.js||!expected.css)throw Error()
  const served=await (await get('/')).text()
  const actual=entries(served)
  const checks={}
  const marker=html.match(/<meta name="tailagent-build" content="[^"]+"/)?.[0]
  if(marker)checks.build=served.includes(marker)
  for(const [name,path] of Object.entries(expected)){
    checks[name]=false
    if(actual[name]!==path)continue
    const file=await readFile(join(dist,path.slice(1)))
    try{
      checks[name]=file.length>0 && file.equals(Buffer.from(await (await get(path)).arrayBuffer()))
    }catch{ /* Keep the failed check and report the other results. */ }
  }
  checks.local=false
  checks.connection=false
  try{
    const status=await (await get('/api/owner/status')).json()
    checks.local=status.local===true && ['Windows','Mac'].includes(status.host)
    if(checks.local){
      const state=await (await get('/api/first-connection')).json()
      checks.connection=['runtime','assistant','network','https'].every(key=>state[key]==='ready')
    }
  }catch{ /* Never print raw responses, paths or connection details. */ }
  return checks
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const checks=await checkLiveBuild(resolve(process.argv[2]||'dist'))
    console.log(JSON.stringify(checks))
    if(!Object.values(checks).every(Boolean))process.exitCode=1
  }catch{
    console.error('无法核验网页。请检查构建目录、入口文件和本机 4327 服务。')
    process.exitCode=1
  }
}
