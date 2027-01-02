import { registryReader } from './windows-shared-registry.mjs';

export function keepaliveSettings(){
  const read=registryReader('keepalive');
  return async()=>{
    const value=await read().catch(error=>{
      if(error.code==='ENOENT')return {paused:false};
      throw error;
    });
    if(typeof value.paused!=='boolean')throw Error('Invalid keepalive setting');
    return value;
  };
}

// The host owns the bridge and is the only process allowed to rebind Desktop.
export function createKeepalive({start,settings,active,commit,report,now=Date.now}){
  let session, published=false, pending, attempts=0, next=0, revision, stable;
  async function enabled(){
    return !(await settings()).paused && await active();
  }
  async function step(){
    const preference=await settings();
    if(revision!==preference.revision){
      revision=preference.revision;
      attempts=next=0;
    }
    if(session?.connected()){
      if(!published){
        await commit(session);
        published=true;
        stable=now();
      }
      if(now()-stable>=60000)attempts=0;
      next=0;
      return report('ready');
    }
    if(published){
      published=false;
      next=now()+4000;
    }
    if(preference.paused)return report('paused','请在电脑本机的“切换平台”菜单中恢复保活。');
    if(attempts>=5)return report('failed','自动恢复已停止。请核对桌面、账号和任务，在电脑本机的“切换平台”菜单中重试保活。');
    if(now()<next || !await active())return report('disconnected','Codex 连接已断开，等待重新连接。');
    report('recovering','正在恢复 Codex 共享连接。');
    const initial=!session;
    attempts++;
    try {
      if(session?.live())await session.reconnect();
      else session=await start({enabled,priorAccount:session?.expected,priorDesktop:session?.desktop});
      if(!session.connected())throw Error('unconfirmed');
      await commit(session);
      if(initial)attempts=0;
      stable=now();
      published=true;
      report('ready');
    } catch {
      next=now()+Math.min(60000,4000*2**(attempts-1));
      report('disconnected','尚未恢复连接，请检查 Codex 登录状态、桌面实例和待确认的提交。');
    }
  }
  return ()=>pending??=step().catch(()=>report('failed','无法核对保活设置或共享连接，请检查本机服务。'))
    .finally(()=>{pending=undefined});
}
