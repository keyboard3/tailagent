import {spawn,execFile} from 'node:child_process'
import {once} from 'node:events'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {createCompanion} from './server.mjs'
import {discoverPlatforms} from './platform-discovery.mjs'

const ts=join(process.env.ProgramFiles,'Tailscale','tailscale.exe')
const read=async args=>JSON.parse((await promisify(execFile)(ts,[...args,'--json'],{timeout:10000,maxBuffer:4*1024*1024,windowsHide:true})).stdout)
const status=await read(['status'])
if(status.BackendState!=='Running'||!status.Self?.Online||status.Self.Tags?.length)throw Error('Personal Tailscale host is required')
const host=status.Self.DNSName.toLowerCase().replace(/\.$/,'')+':10444'
function occupied(v){
  if(!v||typeof v!=='object')return false
  if(v.TCP?.['10444']||v.Web?.[host]||v.AllowFunnel?.[host])return true
  if(typeof v.Proxy==='string'&&/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):4328(?:\/|$)/i.test(v.Proxy))return true
  return Object.values(v).some(occupied)
}
const config=await read(['serve','status'])
if(!config||occupied(config))throw Error('Private route is already in use')
const {server,platforms}=createCompanion({host})
if(!Object.keys(await discoverPlatforms()).length)throw Error('No local agents found')
server.listen(4328,'127.0.0.1')
await once(server,'listening')
console.log('Companion listening on loopback 4328')
const route=spawn(ts,['serve','--https=10444','http://127.0.0.1:4328'],{windowsHide:true,stdio:['ignore','ignore','inherit']})
let stopping=false
async function stop(){
  if(stopping)return
  if(platforms.busy()){console.warn('Active platform work, staying online.');return}
  stopping=true
  server.close()
  if(route.exitCode===null&&route.pid)route.kill()
  await platforms.close()
}
route.on('error',()=>{console.error('Private route failed');process.exitCode=1;void stop()})
route.once('exit',()=>{
  if(!stopping){
    console.error('Private route ended')
    process.exitCode=1
    const cleanup=setInterval(()=>{if(!platforms.busy()){clearInterval(cleanup);void stop()}},1000)
  }
})
for(const event of ['SIGTERM','SIGINT'])process.on(event,()=>void stop())
