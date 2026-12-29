import {fork} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {createServer,connect} from 'node:net'
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,realpathSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {supervise,attachServe} from '../src/supervisor.mjs'
import {managedRoute} from './windows-route.mjs'
import {scheduledLaunch,managerLog,checkedRelease,awaitTailnet} from './windows-manager.mjs'
import {createReleaseManager,releaseStore} from '../src/release-manager.mjs'
import {createReleaseSource} from '../src/release-source.mjs'

const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const dir=join(root,'.local','supervisor')
const file=join(dir,'state.json')
const cmd=process.argv[2]??'start'
const args=process.argv.slice(3)
const read=()=>JSON.parse(readFileSync(file,'utf8'))
function save(value){
  const tmp=join(dir,'state-'+value.instance+'.tmp')
  writeFileSync(tmp,JSON.stringify(value),{mode:0o600})
  renameSync(tmp,file)
}
function commandFile(id){
  if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid supervisor instance')
  return join(dir,id+'.request')
}
function portBusy(){
  return new Promise(resolve=>{
    const socket=connect({host:'127.0.0.1',port:4327})
    socket.setTimeout(2500)
    const end=busy=>{socket.destroy();resolve(busy)}
    socket.once('connect',()=>end(true)).once('timeout',()=>end(true)).once('error',e=>end(e.code!=='ECONNREFUSED'))
  })
}
const log=process.platform==='win32'?managerLog(dir):()=>{}
async function service(){
  const windows=process.platform==='win32'
  if(!windows&&process.platform!=='darwin')throw Error('Windows and macOS only.')
  if(!windows&&args.includes('--tailscale'))throw Error('Use existing Tailscale Serve with MOBILE_TAILNET_HOST on Mac.')
  if(args.some(x=>!['--tailscale','--standby'].includes(x)))throw Error('Unknown option')
  const key=createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,24)
  // An exclusive, data-free mutex. Commands stay under the private local folder.
  const mutex=createServer(socket=>socket.destroy())
  mkdirSync(dir,{recursive:true,mode:0o700})
  if(windows&&!await scheduledLaunch(root)){
    log('handed-to-task')
    console.log('Use the registered Relay task. Run scripts/restart-windows-manager.ps1 -EnsureRunning to verify.')
    return
  }
  mutex.listen(windows?'\\\\.\\pipe\\tailagent-supervisor-'+key:join(dir,'manager.sock'))
  await once(mutex,'listening')
  const instance=randomUUID()
  const request=commandFile(instance)
  let control,poll,route
  const publish=state=>{
    save({instance,supervisor:process.pid,...state})
    log('state',state)
  }
  try{
    mkdirSync(dir,{recursive:true,mode:0o700})
    if(await portBusy()){
      if(!args.includes('--standby'))throw Error('Port 4327 is already occupied')
      publish({phase:'standby',pid:null})
      // A pre-supervisor Relay has no IPC channel. Never take over a live port.
      let free=0
      while(free<3){
        await delay(2000)
        if(readCommand()==='stop'){publish({phase:'stopped',pid:null});return}
        free=(await portBusy())?0:free+1
      }
    }
    function readCommand(){
      try{
        const operation=readFileSync(request,'utf8')
        unlinkSync(request)
        return operation
      }catch(e){if(e.code!=='ENOENT')throw e}
    }
    const store=releaseStore(root)
    const env={...process.env}
    if(!env.TAILAGENT_GIT_PROXY&&!env.MOBIDESK_GIT_PROXY){
      try{env.TAILAGENT_GIT_PROXY=readFileSync(join(dir,'git-proxy.txt'),'utf8').trim()}
      catch(e){if(e.code!=='ENOENT')throw e}
    }
    const remote=args.includes('--tailscale')
    if(remote){
      publish({phase:'tailnet-preflight',pid:null})
      if(!await awaitTailnet({log,cancel:()=>readCommand()==='stop'})){
        publish({phase:'stopped',pid:null})
        return
      }
    }
    const probe=windows?checkedRelease({remote,log,current:()=>route}):undefined
    const manager=createReleaseManager({store,source:createReleaseSource({root,env}),control:()=>control,probe})
    control=supervise({
      manager,
      launch(){
        const cwd=manager.location()
        const worker=fork(join(cwd,'src','main.mjs'),['--supervised',...(remote?['--tailscale']:[])],
          {cwd,execArgv:[],windowsHide:true,detached:windows,stdio:['ignore','inherit','inherit','ipc']})
        manager.bind(worker)
        if(remote){
          route=managedRoute(log,{onRecovered:()=>void probe(manager.location())})
          attachServe(worker,route)
        }
        if(windows){
          worker.once('close',(code,signal)=>log('worker-closed',{pid:worker.pid,code,signal}))
          // Release trials already verify through manager.ready. Cover cold starts
          // and operator restarts as well, without committing a new version.
          worker.on('message',packet=>{
            if(packet?.type==='listening'&&!manager.state().intent)void probe(cwd)
          })
        }
        return worker
      },
      report:publish
    })
    poll=setInterval(()=>{const operation=readCommand();if(operation)manager.cli(operation)},800)
    for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>manager.cli('stop'))
    if(await control.done==='failed')process.exitCode=1
  }finally{clearInterval(poll);mutex.close();await route?.stop()}
}
if(cmd==='start'){
  try{await service()}catch(error){
    log('manager-failed',{code:error.code??error.name})
    throw error
  }
}
else if(cmd==='status')console.log(read())
else if(['restart','cancel','stop'].includes(cmd)){
  const state=read()
  if(args.length&&(cmd!=='restart'||args.length!==2||args[0]!=='--instance'||args[1]!==state.instance||
      state.phase!=='listening'||state.intent))throw Error('Expected idle manager instance changed')
  if(['failed','stopped','blocked'].includes(state.phase)||state.phase==='standby'&&cmd!=='stop')
    throw Error('No managed Relay is available')
  if(cmd==='cancel'&&state.phase!=='waiting')throw Error('No pending restart to cancel')
  if(state.intent&&state.intent!==cmd&&cmd!=='cancel')throw Error('Another request is pending')
  const path=commandFile(state.instance)
  writeFileSync(path,cmd,{flag:'wx',mode:0o600})
  console.log('Request queued. Check status for completion.')
}else throw Error('Expected start, restart, cancel, stop or status')
