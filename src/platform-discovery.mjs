import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {access,stat,lstat,readdir} from 'node:fs/promises'
import {constants} from 'node:fs'

// Only known install locations. Never launch a command from a browser or workspace.
export async function discoverPlatforms({platform=process.platform,home=homedir(),env=process.env,
  available=async (file,alias=false)=>{try{
    await access(file,constants.X_OK)
    // Windows App Execution Aliases are reparse points, stat() may return EACCES.
    if(alias&&(await lstat(file)).isSymbolicLink())return true
    return (await stat(file)).isFile()
  }catch{return false}}}={}){
  const found={}
  const runtime=Object.fromEntries(Object.entries(env).filter(([name])=>
    /^(?:SystemRoot|windir|SystemDrive|ProgramFiles(?:\(x86\))?|ProgramW6432|ComSpec|PATHEXT|PATH|LOCALAPPDATA|APPDATA|ALLUSERSPROFILE|ProgramData|USERPROFILE|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|HOME|USER|SHELL|TEMP|TMP|TMPDIR|LANG|LC_ALL|HERMES_HOME|DSH_HOME)$/i.test(name)))
  if(platform==='win32'){
    // Only the explicitly provisioned per-user bridge may run. Never execute downloads.
    const phone=join(home,'.tailagent','dsh-phone-acp.mjs')
    if(await available(phone)&&(await lstat(phone).catch(()=>null))?.isFile()){
      found.dshphone={executable:process.execPath,acpArgs:[phone],env:{SystemRoot:env.SystemRoot}}
    }
    const local=env.LOCALAPPDATA||join(home,'AppData','Local')
    const agy=join(local,'agy','bin','agy.exe')
    if(await available(agy))found.antigravity={executable:agy,acpArgs:['acp','--disable-telemetry'],env:runtime}
    const hermes=join(local,'Microsoft','WindowsApps','hermes.exe')
    if(await available(hermes,true))found.hermes={executable:hermes,acpArgs:['acp'],env:runtime}
    const python=join(local,'Programs','Python','Python313','python.exe')
    if(found.hermes&&await available(python))found.hermes.desktop={
      executable:python,acpArgs:['-I','-B','-X','utf8',fileURLToPath(new URL('./hermes_gateway.py',import.meta.url))],
      env:{...runtime,HERMES_HOME:env.HERMES_HOME||join(local,'hermes')}
    }
    const dir=join(local,'Programs','DeepSeek Harness')
    const exe=join(dir,'DeepSeek Harness.exe')
    const cli=join(dir,'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
    // Equivalent to the bundled dsh.cmd launcher, without a command shell.
    if(await available(exe)&&await available(join(dir,'resources','runtime','cli','bin','dsh.cmd'))){
      found.deepseek={executable:exe,acpArgs:['--expose-internals',cli,'--profile','acp'],env:{...runtime,ELECTRON_RUN_AS_NODE:'1'}}
    }
  }else if(platform==='darwin'){
    const agy=join(home,'.local','bin','agy')
    if(await available(agy))found.antigravity={executable:agy,acpArgs:['acp','--disable-telemetry'],env:runtime}
    const sidecar=join(home,'.gemini/config/sidecars/tailagent-desktop/sidecar.json')
    if((await lstat(sidecar).catch(()=>null))?.isFile()&&
       await available('/Applications/Antigravity.app/Contents/Resources/bin/language_server')&&await available('/usr/bin/python3')){
      found.antigravitydesktop={desktop:{executable:'/usr/bin/python3',
        acpArgs:['-I','-B',fileURLToPath(new URL('./agy_client.py',import.meta.url))],
        env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}}}
    }
    for(const [name,bin,args] of [['hermes','hermes',['acp']],['deepseek','dsh',['--profile','acp']]]){
      const dirs=[join(home,'.local','bin'),'/opt/homebrew/bin','/usr/local/bin',join(home,'.hermes','hermes-agent','venv','bin')]
      if(name==='deepseek')dirs.push('/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin')
      for(const dir of dirs){
        const executable=join(dir,bin)
        if(await available(executable)){
          // The bundled shell launcher resolves dirname, readlink and uname via PATH.
          const env=dir.startsWith('/Applications/DeepSeek Harness.app/')?{...runtime,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}:runtime
          found[name]={executable,acpArgs:args,env}
          break
        }
      }
    }
  }
  if(platform==='darwin'){
    const payload='/Applications/Hermes Agent.app/Contents/Resources/agent-payload'
    const executable=join(payload,'bin','hermes')
    const python=join(payload,'venv','bin','python')
    if(!found.hermes&&await available(executable))found.hermes={executable,acpArgs:['acp'],env:runtime}
    if(found.hermes&&await available(python)){
      found.hermes.desktop={executable:python,
        acpArgs:['-I','-B','-X','utf8',fileURLToPath(new URL('./hermes_gateway.py',import.meta.url))],
        env:{...runtime,HERMES_HOME:env.HERMES_HOME||join(home,'.hermes')}}
    }
  }
  if(platform==='darwin'&&found.hermes&&!found.hermes.desktop){
    const tools=join(home,'.hermes','tools')
    const runtimes=(await readdir(tools).catch(()=>[]))
      .filter(name=>/^python-3\.\d+\.\d+(?:\+\d+)?-darwin-(?:arm64|x86_64)$/.test(name))
      .sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
    const candidates=runtimes.map(name=>join(tools,name,'bin','python3'))
    candidates.push('/opt/homebrew/bin/python3','/usr/local/bin/python3')
    for(const python of candidates){
      if(!await available(python))continue
      found.hermes.desktop={executable:python,
        acpArgs:['-I','-B','-X','utf8',fileURLToPath(new URL('./hermes_gateway.py',import.meta.url))],
        env:{...runtime,HERMES_HOME:env.HERMES_HOME||join(home,'.hermes')}}
      break
    }
  }
  return found
}
