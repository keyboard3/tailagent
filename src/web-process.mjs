import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const childPath=fileURLToPath(new URL('./web-child.mjs',import.meta.url));
const defaultDist=fileURLToPath(new URL('../dist/',import.meta.url));
const unavailable={status:503};

export function createWebProcess({dist=defaultDist,windows=false}={}) {
  let child,ready=false,closed=false,respawn,restarting,bootTimer;
  let failures=0,nextId=0;
  const pending=new Map();

  function finish(id,result) {
    const request=pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    request.resolve(result);
  }

  function start() {
    if (closed || child) return;
    clearTimeout(respawn);
    const started=Date.now();
    const current=fork(childPath,[dist,windows?'windows':'default'],{
      execArgv:[],detached:true,windowsHide:true,
      env:Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(systemroot|windir)$/i.test(key))),
      stdio:['ignore','ignore','inherit','ipc'],serialization:'advanced'
    });
    child=current;
    bootTimer=setTimeout(()=>current.kill(),5000);
    bootTimer.unref();
    current.on('message',message=>{
      if (child!==current) return;
      if (message.ready===true) {
        clearTimeout(bootTimer);
        ready=true;
      } else finish(message.id,message.result);
    });
    current.on('error',()=>{
      if (current.pid) current.kill();
      else stopped();
    });
    current.once('exit',stopped);

    function stopped() {
      if (child!==current) return;
      clearTimeout(bootTimer);
      ready=false;
      child=undefined;
      for (const id of pending.keys()) finish(id,unavailable);
      if (closed || restarting) return;
      if (Date.now()-started>10000) failures=0;
      respawn=setTimeout(start,Math.min(5000,250*2**failures));
      failures=Math.min(failures+1,5);
      respawn.unref();
    }
  }

  function stop() {
    ready=false;
    if (!child) return Promise.resolve();
    const current=child;
    return new Promise(resolve=>{
      current.once('exit',resolve);
      current.once('error',resolve);
      current.kill();
    });
  }

  function restart() {
    if (closed) return Promise.resolve(false);
    restarting??=(async()=>{
      clearTimeout(respawn);
      await stop();
      if (closed) return false;
      start();
      const current=child;
      return new Promise(resolve=>{
        function cleanup(result) {
          current.off('message',onMessage);
          current.off('exit',onExit);
          current.off('error',onExit);
          resolve(result);
        }
        function onMessage(message) {if (message.ready===true) cleanup(true);}
        function onExit() {cleanup(false);}
        current.on('message',onMessage);
        current.once('exit',onExit);
        current.once('error',onExit);
      });
    })().finally(()=>{
      restarting=undefined;
      if (!child && !closed) start();
    });
    return restarting;
  }

  return {
    restart,
    async replace(next) {
      if(closed||restarting)return false;
      const old=dist;
      dist=next;
      try{
        if(await restart()){
          const page=await this.serveAsset('/','identity');
          if(page.status===200&&String(page.body).includes('/assets/index-'))return true;
        }
      }catch{}
      dist=old;
      await restart();
      return false;
    },
    get pid() {return child?.pid;},
    serveAsset(path,acceptEncoding) {
      if (!ready || pending.size>=16) return unavailable;
      const id=++nextId;
      return new Promise(resolve=>{
        const timer=setTimeout(()=>finish(id,unavailable),5000);
        timer.unref();
        pending.set(id,{resolve,timer});
        child.send({id,path,acceptEncoding},error=>{if (error) finish(id,unavailable);});
      });
    },
    close() {
      closed=true;
      clearTimeout(respawn);
      return stop();
    }
  };
}
