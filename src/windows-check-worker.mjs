import {spawn} from 'node:child_process';
import {win32 as path} from 'node:path';
import {createInterface} from 'node:readline';
import {isDeepStrictEqual} from 'node:util';

// Only fixed code runs in the interpreter. One response per request, no cached
// results, no retries. A pipe error, protocol error or timeout retires the child.
export function checkWorker(setup,operation,{desktop=false,env=process.env}={}) {
  const script=String.raw`
  $ErrorActionPreference='Stop'
  $ProgressPreference='SilentlyContinue'
  # Windows PowerShell augments the inherited module path on startup.
  $env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')
  $utf=[Text.UTF8Encoding]::new($false,$true)
  [Console]::InputEncoding=$utf
  [Console]::OutputEncoding=$utf
  ${setup}
  function Read-Sample($data) {
    ${operation}
  }
  while ($null -ne ($line=[Console]::ReadLine())) {
    try {
      $data=$utf.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
      $out=Read-Sample $data 2>&1
      if ($out -isnot [string]) { throw 'invalid response' }
      [Console]::WriteLine($out)
    } catch { [Console]::WriteLine('failed') }
  }`;
  let worker,tail=Promise.resolve();
  function start(system,shell,childEnv) {
    const child=spawn(path.join(shell,'powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,cwd:system,stdio:['pipe','pipe','pipe'],env:childEnv});
    const handles=[child,child.stdin,child.stdout,child.stderr];
    let pending,stopped=false,timer;
    function stop() {
      if (stopped) return;
      stopped=true;
      if (worker?.stop===stop) worker=undefined;
      clearTimeout(timer);
      pending?.reject(new Error('Windows check unavailable'));
      pending=undefined;
      child.stdin.destroy();
      child.kill();
    }
    for (const handle of handles) handle.on('error',stop);
    child.once('exit',stop);
    child.stderr.on('data',stop);
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    lines.on('error',stop);
    lines.once('close',stop);
    lines.on('line',line=>{
      if (!pending || line.length>32768 || line==='failed') return stop();
      let result;
      try { result=JSON.parse(line); } catch { return stop(); }
      clearTimeout(timer);
      const request=pending;
      pending=undefined;
      for (const handle of handles) handle.unref();
      request.resolve(result);
    });
    return {stop,env:childEnv,request(data) {
      const line=Buffer.from(JSON.stringify(data)).toString('base64')+'\n';
      return new Promise((resolve,reject)=>{
        if (pending || stopped) return reject(new Error('Windows check busy'));
        pending={resolve,reject};
        for (const handle of handles) handle.ref();
        timer=setTimeout(stop,15000);
        child.stdin.write(line);
      });
    }};
  }
  return data=>{
    const next=tail.then(()=>{
      const { SystemRoot, TEMP, TMP }=env;
      if (!/^[a-z]:\\[^\\]/i.test(SystemRoot ?? '')) {
        worker?.stop();
        throw new Error('Windows system directory unavailable');
      }
      const system=path.join(SystemRoot,'System32');
      const shell=path.join(system,'WindowsPowerShell','v1.0');
      const childEnv=desktop ? {...env} : {SystemRoot,TEMP,TMP};
      for (const name of Object.keys(childEnv)) {
        if (name.toLowerCase()==='psmodulepath') delete childEnv[name];
      }
      childEnv.PSModulePath=path.join(shell,'Modules');
      if (worker && !isDeepStrictEqual(worker.env,childEnv)) worker.stop();
      worker??=start(system,shell,childEnv);
      return worker.request(data);
    });
    tail=next.catch(()=>{});
    return next;
  };
}
