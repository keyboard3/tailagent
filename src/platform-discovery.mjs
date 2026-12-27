import {homedir} from 'node:os'
import {join} from 'node:path'
import {access,stat,lstat} from 'node:fs/promises'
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
    const local=env.LOCALAPPDATA||join(home,'AppData','Local')
    const hermes=join(local,'Microsoft','WindowsApps','hermes.exe')
    if(await available(hermes,true))found.hermes={executable:hermes,acpArgs:['acp'],env:runtime}
    const dir=join(local,'Programs','DeepSeek Harness')
    const exe=join(dir,'DeepSeek Harness.exe')
    const cli=join(dir,'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
    // Equivalent to the bundled dsh.cmd launcher, without a command shell.
    if(await available(exe)&&await available(join(dir,'resources','runtime','cli','bin','dsh.cmd'))){
      found.deepseek={executable:exe,acpArgs:['--expose-internals',cli,'--profile','acp'],env:{...runtime,ELECTRON_RUN_AS_NODE:'1'}}
    }
  }else if(platform==='darwin'){
    for(const [name,bin,args] of [['hermes','hermes',['acp']],['deepseek','dsh',['--profile','acp']]]){
      for(const dir of [join(home,'.local','bin'),'/opt/homebrew/bin','/usr/local/bin',join(home,'.hermes','hermes-agent','venv','bin')]){
        const executable=join(dir,bin)
        if(await available(executable)){found[name]={executable,acpArgs:args,env:runtime};break}
      }
    }
  }
  return found
}
