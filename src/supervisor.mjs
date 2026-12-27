// The supervisor can request a drain only over the IPC channel it created.
// It never looks up or terminates a process by port, image name or PID.
export function supervise({launch,report,retry=3000,stable=60000,backoff=1200,limit=5,manager}){
  let child,phase='starting',intent='',failures=0,timer,stableTimer,ackTimer,finished=false
  let finish
  const done=new Promise(resolve=>{finish=resolve})
  const state=()=>({phase,intent,failures,pid:child?.pid??null})
  function publish(next){phase=next;report(state())}
  function halt(reason){
    clearTimeout(timer);clearTimeout(stableTimer);clearTimeout(ackTimer)
    finished=true;publish(reason);finish(reason)
  }
  function drain(){
    if(!child||!intent||!['listening','waiting'].includes(phase))return
    clearTimeout(timer)
    const target=child
    publish('checking')
    // A lost response cannot establish that the old instance has stopped.
    ackTimer=setTimeout(()=>{if(child===target&&phase==='checking')publish('blocked')},90000)
    ackTimer.unref()
    const error=err=>{if(err&&target===child&&phase==='checking')publish('blocked')}
    try{target.send({type:'drain',...manager?.approval()},error)}catch(e){error(e)}
  }
  function request(command){
    if(finished||!['stop','restart','cancel'].includes(command))return false
    if(command==='cancel'){
      if(!intent||phase!=='waiting')return false
      clearTimeout(timer);intent='';publish('listening');return true
    }
    if(intent&&intent!==command)return false
    intent=command
    if(!child&&intent==='stop'){halt('stopped');return true}
    if(phase==='listening')drain()
    else publish(phase)
    return true
  }
  function retryLaunch(){
    if(++failures>limit)return halt('failed')
    publish('backoff')
    timer=setTimeout(start,Math.min(30000,backoff*2**(failures-1)))
  }
  function start(){
    if(finished||child)return
    let current
    try{current=child=launch()}catch{manager?.closed(false);return retryLaunch()}
    publish('starting')
    current.on('message',packet=>{
      if(current!==child||finished)return
      if(['denied','busy','draining','blocked'].includes(packet?.type))clearTimeout(ackTimer)
      if(packet?.type==='listening'&&phase==='starting'){
        publish('listening')
        manager?.ready(current)
        stableTimer=setTimeout(()=>{failures=0;publish(phase)},stable)
        if(intent)drain()
      }else if(packet?.type==='denied'&&phase==='checking'){
        intent='';manager?.denied();publish('listening')
      }else if(packet?.type==='busy'&&phase==='checking'){
        publish('waiting')
        timer=setTimeout(drain,retry)
      }else if(packet?.type==='draining')publish('draining')
      else if(packet?.type==='blocked'||packet?.type==='listen-failed')publish('blocked')
    })
    current.on('error',()=>{if(child===current)publish('blocked')})
    // close follows exit, including failed spawns and closed stdio.
    current.once('close',code=>{
      if(child!==current)return
      clearTimeout(timer);clearTimeout(stableTimer);clearTimeout(ackTimer)
      child=undefined
      const planned=phase==='draining'&&code===0
      manager?.closed(planned&&intent==='restart')
      if(phase==='blocked'||(phase==='draining'&&!planned))return halt('failed')
      if(intent==='stop'||(planned&&!intent))return halt('stopped')
      intent=''
      if(!planned)return retryLaunch()
      publish('restarting')
      timer=setTimeout(start,backoff)
    })
  }
  start()
  return {done,state,request}
}

// The worker validates the local Serve configuration before listening. Its
// parent owns only this foreground route so a worker crash cannot orphan it.
export function attachServe(worker,route){
  let started=false,closed=false
  function ready(packet){
    if(closed||started||packet?.type!=='listening')return
    started=true
    route.start()
  }
  function stop(){
    if(closed)return
    closed=true
    worker.off('message',ready)
    if(started)void route.stop()
  }
  worker.on('message',ready)
  worker.once('exit',stop)
  worker.once('close',stop)
}
