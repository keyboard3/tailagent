import {randomUUID} from 'node:crypto';

// A reservation lives only for the verified Desktop generation and account.
// A timer may observe a release. Only the normal serialized control path can write.
export function createSettingsQueue({probe,commit,delay=12000,ttl=2*60*60*1000}) {
  const jobs=new Map();
  const waiting=job=>job?.state==='waiting'||job?.state==='applying';
  const current=job=>jobs.get(job.id)===job;
  function remove(job) {
    clearTimeout(job.timer);
    if (current(job)) jobs.delete(job.id);
  }
  function finish(job,state) {
    if (!current(job)) return;
    job.state=state;
    clearTimeout(job.timer);
    job.timer=setTimeout(()=>remove(job),10*60*1000);
    job.timer.unref();
  }
  function schedule(job) {
    job.timer=setTimeout(()=>void check(job),Math.max(1,Math.min(delay,job.deadline-Date.now())));
    job.timer.unref();
  }
  async function check(job) {
    if (!current(job)||job.state!=='waiting') return;
    if (Date.now()>=job.deadline) return finish(job,'expired');
    try {
      const lock=await probe(job.id,job.desktop);
      if (!current(job)) return;
      if (Date.now()>=job.deadline) return finish(job,'expired');
      if (lock?.ok!==true || typeof lock.loaded!=='boolean') return finish(job,'stopped');
      if (lock.loaded) return schedule(job);
      job.state='applying';
      const receipt=await commit(job);
      finish(job,receipt.state==='confirmed'?'confirmed':'unknown');
    } catch {
      // Never retry a dispatched or ambiguous write, even across a reconnect.
      finish(job,job.attempted?'unknown':'stopped');
    }
  }
  function find(scope,id) {
    const job=jobs.get(id);
    return job?.scope===scope?job:undefined;
  }
  function view(scope,id) {
    const job=find(scope,id);
    if (!job) return null;
    const {key,state,deadline,input:{model,effort}}=job;
    return {key,state,deadline,model,effort};
  }
  function conflict(message) {throw Object.assign(new Error(message),{statusCode:409});}
  return {
    view,
    hasActive:()=>[...jobs.values()].some(waiting),
    pending:(scope,id)=>waiting(find(scope,id)),
    clear(){for (const job of jobs.values()) remove(job);},
    reserve(scope,id,desktop,input) {
      const old=jobs.get(id);
      if (waiting(old)) conflict('已有模型变更在等待，请先取消。');
      if (old) remove(old);
      if (jobs.size>=32) conflict('等待中的变更过多，请稍后再试。');
      const job={id,scope,desktop,input:{...input,action:'settings'},key:randomUUID(),
        state:'waiting',deadline:Date.now()+ttl,attempted:false};
      jobs.set(id,job);
      schedule(job);
      return view(scope,id);
    },
    cancel(scope,id,key) {
      const job=find(scope,id);
      if (!job||job.key!==key||job.state!=='waiting') conflict('预约状态已变化，请重新核对。');
      remove(job);
    },
    assertCurrent(job) {
      if (!current(job)||job.state!=='applying'||Date.now()>=job.deadline)
        conflict('预约已过期或会话已变化。');
    },
    forget(scope,id) {
      const job=find(scope,id);
      if (job&&!waiting(job)) remove(job);
    },
  };
}
