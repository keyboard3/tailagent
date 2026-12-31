import {createHmac, createHash, randomBytes, randomUUID} from 'node:crypto';
import {join,win32} from 'node:path';
import {createImageRegistry} from './images.mjs';
import {activeStatus} from './tasks.mjs';
import {createWindowsLedger} from './windows-ledger.mjs';
import {createWindowsGuard,windowsGuard,wakeWindows,ownsThread,openThread} from './windows-guard.mjs';
import {controlDesktop} from './windows-controller.mjs';
import {createSettingsQueue} from './windows-settings.mjs';
import {isOrdinary, createGateway, threadSummary} from './gateway.mjs';
import {readWindowsIndex} from './windows-index.mjs';
import {readWindowsHeader,readWindowsEvent} from './windows-rollout.mjs';

const sources = ['vscode','cli','exec'];
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const limit = 24;
const denied = () => failure(404,'找不到当前可访问的会话。');
const changed = () => Object.assign(failure(409,'会话范围已变化，请刷新列表。'),{scopeChanged:true});
const unavailable = () => failure(503,'无法核对当前账号的历史记录，请检查 Desktop 后重试。');

function failure(statusCode, message) {
  return Object.assign(new Error(message),{statusCode});
}

function valid(value) {
  return typeof value==='string' && value.length>0 && value.trim()===value;
}

export async function identity(client) {
  const data=await client.request('accountSession/list',{refreshWorkspaceMetadata:false});
  const active=data?.sessions?.filter(s=>s?.isActive===true);
  const row=active?.[0];
  if (active?.length!==1 || row.sessionId!==data.activeSessionId ||
      ![row.sessionId,row.userId,row.selectedWorkspaceAccountId].every(valid)) {
    throw failure(403,'无法确认当前登录账号和工作区。请在 Windows Desktop 中检查登录状态。');
  }
  return {userId:row.userId,accountId:row.selectedWorkspaceAccountId,sessionId:row.sessionId};
}

function page(response,limit) {
  if (!Array.isArray(response?.data) || response.data.length>limit ||
      (response.nextCursor!==null && (!valid(response.nextCursor) || response.nextCursor.length>2048))) {
    throw unavailable();
  }
  return response;
}

function samePath(a,b) {
  const plain=value=>value.replace(/^\\\\\?\\/,'').replace(/\.jsonl\.zst$/,'.jsonl');
  return valid(a) && valid(b) && plain(a)===plain(b);
}

export async function candidates(client,index,id,currentAccountOnly=true) {
  // Inclusion is only a lookup hint. Old builds may ignore it, so validate
  // the exact row against the local index and fall back to ordinary paging.
  const seen=new Set(), rows=new Map();
  let cursor=null;
  const fetchPage=async targeted=>{
    const result=page(await client.request('thread/list',{
      limit:100,cursor,sourceKinds:sources,modelProviders:[],archived:false,
      ...(targeted?{includedThreadIds:[id]}:{}),
      sortKey:'updated_at',sortDirection:'desc',currentAccountOnly,useStateDbOnly:true
    }),100);
    for (const thread of result.data) {
      if (id && thread?.id!==id) continue;
      const entry=index.get(thread?.id);
      if (!entry || !isOrdinary(thread) || thread.attachedToThreadId!=null ||
          entry.source!==thread.source || !samePath(entry.path,thread.path)) continue;
      if (!rows.has(thread.id)) rows.set(thread.id,thread);
    }
    return result;
  };
  if (id) {
    try { await fetchPage(true); }
    catch (error) { if (error.rpcCode!==-32602) throw error; }
    if (rows.has(id)) return [...rows.values()];
  }
  for (let n=0;n<100;n++) {
    const result=await fetchPage(false);
    if (!result.nextCursor || (id && rows.has(id))) return [...rows.values()];
    cursor=result.nextCursor;
    if (seen.has(cursor)) throw unavailable();
    seen.add(cursor);
  }
  throw unavailable();
}

function selectThreads(rows,params) {
  const {includedThreadIds,sectionId,limit,cursor}=params;
  let filtered=rows.filter(row=>(!includedThreadIds || includedThreadIds.includes(row.id)) &&
    (!sectionId || row.section?.id===sectionId));
  if (sectionId) filtered.sort((a,b)=>(a.section.position??0)-(b.section.position??0));
  const start=cursor==null?0:filtered.findIndex(row=>row.id===cursor)+1;
  if (cursor!=null && start===0) throw changed();
  const data=filtered.slice(start,start+limit);
  return {data,nextCursor:start+data.length<filtered.length ? data.at(-1).id : null};
}

function directory(value) {
  if (typeof value!=='string') return '';
  const path=value.replace(/^\\\\\?\\/,'');
  return /^[a-z]:\\/i.test(path) ? win32.normalize(path).replace(/\\$/,'') : '';
}

// Old Store builds often omit projectId on every row. These inferred groups
// are presentation only and must never supply roots for file authorization.
async function groupProjects(client,rows) {
  const projects=[], seen=new Set();
  let cursor=null;
  for (let i=0;i<5;i++) {
    const result=page(await client.request('project/list',{limit:100,cursor,sortKey:'position'}),100);
    projects.push(...result.data.filter(p=>valid(p?.id) && valid(p.name)));
    if (!result.nextCursor) break;
    cursor=result.nextCursor;
    if (seen.has(cursor) || i===4) throw unavailable();
    seen.add(cursor);
  }
  const groups=new Map();
  for (const row of rows) {
    const cwd=directory(row.cwd);
    const matches=row.projectId ? projects.filter(p=>p.id===row.projectId) :
      projects.filter(p=>cwd && p.roots?.some(root=>directory(root?.path)===cwd));
    const project=matches.length===1?matches[0]:null;
    if (!project && !cwd) continue;
    const key=project ? threadSummary({...row,projectId:project.id}).projectKey :
      createHash('sha256').update('cwd:'+cwd).digest('base64url').slice(0,22);
    const name=(project?.name || win32.basename(cwd) || cwd).slice(0,240);
    if (!groups.has(key)) groups.set(key,{key,name,rows:[]});
    groups.get(key).rows.push(row);
  }
  return groups;
}

const waiting='上次提交尚未在历史中确认，请等待 Desktop 同步，勿重复发送。';
const conflict=message=>failure(409,message);
const unknown=()=>({state:'unknown',message:waiting});
const received=(turns,clientId)=>turns.some(t=>t.items?.some(i=>i.type==='userMessage' && i.clientId===clientId));

export function createWindowsBrowser(connection,{
  readIndex=readWindowsIndex,readHeader=readWindowsHeader,readEvent=readWindowsEvent,
  guard=windowsGuard,wake=wakeWindows,ledger=createWindowsLedger(),uploadStore,
  wakeDelay=10000,owns=ownsThread,open=openThread,settingsDelay,settingsTtl
}={}) {
  const secret=randomBytes(32);
  const cursors=new Map(),writing=new Map();
  let active,images,paused;
  const changes=createSettingsQueue({
    delay:settingsDelay,ttl:settingsTtl,
    probe:(id,desktop)=>guard===windowsGuard
      ? createWindowsGuard({discover:async()=>desktop}).windowsGuard(id,desktop)
      : guard(id,desktop),
    commit:job=>run(job.scope,'control',[job.id,job.input],{job}),
  });
  function fingerprint(desktop,account) {
    return createHmac('sha256',secret)
      .update(JSON.stringify([desktop.generation,account.userId,account.accountId,account.sessionId])).digest('base64url');
  }
  function activate(scope) {
    if (active!==scope) {
      changes.clear();
      active=scope;
      images=createImageRegistry();
      cursors.clear();
    }
  }
  function pageKey(scope,route,position) {
    if (position==null) return null;
    for (const [key,item] of cursors) {
      if (item.scope===scope && item.route===route && item.position===position) return key;
    }
    if (cursors.size>=512) cursors.delete(cursors.keys().next().value);
    const key=randomUUID();
    cursors.set(key,{scope,route,position});
    return key;
  }

  // Only internal owner operations receive the current pause token. Never
  // accept it via forScope options, or reuse it across handoffs.
  async function run(expected,action,args,options,pauseToken) {
    function checkAccess() {
      if (paused && !pauseToken) throw conflict('正在交接控制权，请刷新页面。');
      if (paused!==pauseToken) throw changed();
    }
    checkAccess();
    const target=['rename','pin','history','image','send','wake','control','controls','writer','handoffAccess','attention'].includes(action)?args[0]:null;
    const write=['send','pin','rename','control'].includes(action);
    if (write && writing.has(target)) {
      if (action==='send' && writing.get(target)===args[1].clientId) return unknown();
      throw conflict('正在处理该会话，请稍后核对。');
    }
    if (write) writing.set(target,action==='send'?args[1].clientId:null);
    let dispatched=false;
    try {
      return await connection.read(async(client,desktop,fresh)=>{
        options?.signal?.throwIfAborted();
        const account=await identity(client);
        checkAccess();
        if (options?.confirmOwnerAccount && await options.confirmOwnerAccount(account)!==true) {
          if (action==='list') return {accountChanged:true};
          throw changed();
        }
        checkAccess();
        const scope=fingerprint(desktop,account);
        activate(scope);
        if (expected!=null && scope!==expected) throw changed();
        const job=options?.job;
        if (job) changes.assertCurrent(job);
        if (action==='scope') return {scope};
        const route=action+':'+(target??(action==='projectThreads'?args[0]:''));
        const pageIndex=action==='list'?0:['history','projectThreads'].includes(action)?1:-1;
        if (pageIndex>=0 && args[pageIndex]!=null) {
          const saved=cursors.get(args[pageIndex]);
          if (saved?.scope!==scope || saved.route!==route) throw changed();
          args[pageIndex]=saved.position;
        }
        async function confirm() {
          client=await fresh();
          const login=await identity(client);
          if (options?.confirmOwnerAccount && await options.confirmOwnerAccount(login)!==true) throw changed();
          checkAccess();
          const current=fingerprint(desktop,login);
          activate(current);
          if (scope!==current) throw changed();
        }
        async function loadIndex() {
          try { return await readIndex(desktop.home,account,target); }
          catch { throw failure(503,'无法读取当前账号索引。请检查 Desktop 与 Node.js 版本。'); }
        }
        const location=row=>({home:desktop.home,path:row.path,id:row.id});
        async function authorized(row) {
          const h=await readHeader(location(row));
          return h?.userId===account.userId && h.accountId===account.accountId;
        }
        async function gather() {
          if (action==='models') return [];
          const index=await loadIndex();
          if (target && !index.has(target)) throw denied();
          const all=await candidates(client,index,target);
          const result=[];
          for (let i=0;i<all.length;i+=6) {
            const batch=all.slice(i,i+6);
            const ok=await Promise.all(batch.map(row=>authorized(index.get(row.id))));
            batch.forEach((row,j)=>{
              if (!ok[j] || (target && row.id!==target)) return;
              const name=row.name?.trim() || row.preview?.trim()?.split(/\r?\n/,1)[0].slice(0,100);
              result.push({...row,name,path:index.get(row.id).path});
            });
          }
          if (target && result.length!==1) throw denied();
          return result;
        }
        let rows=await gather();
        // Validate the selected thread under Desktop's own account policy.
        // Web may still hold the lock, so don't probe for a free writer here.
        if (action==='handoffAccess') {
          await confirm();
          return {scope,allowed:true};
        }
        const checkRow=id=>{
          const row=rows.find(t=>t.id===id);
          if (!row) throw denied();
          return row;
        };
        const latest=async()=>page(await client.request('thread/turns/list',{
          threadId:target,limit:12,sortDirection:'desc',itemsView:'full'
        }),12).data;
        const hint='请等待 Desktop 同步。若长时间未执行，请在 Desktop 打开该会话，勿重复发送。';
        if (action==='send' && await ledger.known(args[1].clientId)) {
          // A consumed queue item may be absent from history for several seconds.
          // Retrying a recorded ID is reconciliation only, even after restart.
          const clientId=args[1].clientId;
          const turns=await latest();
          const queue=page(await client.request('thread/queue/list',{threadId:target,limit:12}),12);
          await confirm();
          if (received(turns,clientId) || queue.data.some(item=>item.clientUserMessageId===clientId)) {
            return {scope,state:'accepted',message:hint};
          }
          return {scope,...unknown()};
        }
        if (action==='send' && changes.pending(scope,target))
          throw conflict('模型变更尚未生效。请先等待或取消预约，草稿已保留。');
        async function barrier(turns) {
          const previous=await ledger.pending(target);
          if (!previous) return;
          if (received(turns??await latest(),previous)) await ledger.clear(target,previous);
          else throw conflict(waiting);
        }
        const lock=async()=>{
          const result=await guard(target,desktop);
          if (result?.ok!==true) throw conflict(result?.reason||'无法确认会话写锁。');
          return result;
        };
        let lastTurn;
        async function preflight(waking=false) {
          await lock();
          await confirm();
          rows=await gather();
          const row=checkRow(target);
          if (row.status?.type!=='notLoaded' || row.canAcceptDirectInput===false) throw conflict('会话暂不可写。');
          const turns=await latest();
          const queue=page(await client.request('thread/queue/list',{threadId:target,limit:1}),1);
          const event=await readEvent(location(row));
          if ((lastTurn && lastTurn!==turns[0]?.id) || !turns[0]?.id || turns[0].status!=='completed' || turns[0].error!=null ||
              event?.type!=='task_complete' || event.turnId!==turns[0].id) throw conflict('最近一轮尚未确认结束。');
          if(action==='send' && args[1].expectedTurnId && args[1].expectedTurnId!==event.turnId)
            throw conflict('会话已更新，请重新核对建议。');
          lastTurn=event.turnId;
          if (waking) {
            if (lastTurn!==args[2] || queue.nextCursor || queue.data.length!==1 ||
                queue.data[0]?.clientUserMessageId!==args[1] || received(turns,args[1]) ||
                await ledger.pending(target)!==args[1]) throw conflict(waiting);
          } else {
            await barrier(turns);
            if (queue.data.length || queue.nextCursor) throw conflict('该会话已有消息排队。');
            if (action==='send' && received(turns,args[1].clientId)) throw conflict(waiting);
          }
        }

        if (action==='wake') {
            // The desktop often consumed this submission before the timer.
            // Skip expensive lock inspection in that case. This early check
            // can only cancel a wake, never authorize one.
            const queued=page(await client.request('thread/queue/list',{threadId:target,limit:1}),1);
            if (queued.nextCursor || queued.data.length!==1 || queued.data[0]?.clientUserMessageId!==args[1]) return;
          await preflight(true);
          checkAccess();
          await wake(target,desktop);
          return;
        }
        let attempted=false;
        const transport={
          close(){},
          async request(method,params) {
            if (method==='thread/list') return selectThreads(rows,params);
            if (method==='project/list' || method==='model/list') return client.request(method,params);
            const row=checkRow(params.threadId);
            if (method==='thread/queue/add' || method==='thread/section/move' || method==='thread/name/set') {
              const rename=method==='thread/name/set';
              const send=method==='thread/queue/add';
              try {
                if (attempted || action!==(send?'send':rename?'rename':'pin') || row.id!==target) throw denied();
                attempted=true;
                if (rename) {
                  if ((await lock()).loaded!==false) throw conflict('请关闭桌面端打开的会话再修改名称。');
                  await confirm();
                  rows=await gather();
                  if (checkRow(target).status?.type!=='notLoaded') throw conflict('该会话正在使用，请稍后再修改名称。');
                  checkAccess();
                } else await preflight();
                if (send) {
                  if (!await ledger.reserve(target,args[1].clientId)) {
                    throw Object.assign(conflict(waiting),{duplicate:true});
                  }
                  // File preparation can be slow. Take the final status sample
                  // after it and keep the same expected turn across the check.
                  try {
                    if (pauseToken) {
                      await confirm();
                      if ((await lock()).loaded!==true) throw conflict('桌面已释放会话，请刷新后再发送。');
                    }
                    const [turn]=await latest();
                    const queue=page(await client.request('thread/queue/list',{threadId:target,limit:1}),1);
                    const event=await readEvent(location(checkRow(target)));
                    checkAccess();
                    if (queue.data.length || queue.nextCursor || turn?.id!==lastTurn ||
                        (args[1].expectedTurnId && turn.id!==args[1].expectedTurnId) || turn.status!=='completed' ||
                        turn.error!=null || event?.turnId!==lastTurn || event.type!=='task_complete') {
                      throw conflict('会话状态已变化，请重新核对。');
                    }
                  } catch (error) {
                    await ledger.clear(target,args[1].clientId);
                    throw error;
                  }
                } else if (!rename && (!threadSummary(rows[0]).canPin ||
                    threadSummary(rows[0]).pinned!==threadSummary(row).pinned)) throw conflict('会话分组已变化，请刷新。');
              } catch (error) {
                throw Object.assign(error.statusCode?error:unavailable(),{dispatched:false});
              }
              dispatched=true;
              let result;
              try { result=await client.dispatch(method,params); }
              catch (error) {
                if (error.dispatched===false || [-32600,-32601,-32602].includes(error.rpcCode)) {
                  dispatched=false;
                  if (send) await ledger.clear(target,args[1].clientId);
                } else {
                  await confirm();
                  rows=await gather();
                }
                throw error;
              }
              if (rename) await confirm();
              if (!send) rows=await gather();
              return result;
            }
            const result=await client.request(method,params);
            if (method==='thread/read' && (!isOrdinary(result?.thread) || result.thread.id!==row.id ||
                result.thread.attachedToThreadId!=null || !samePath(result.thread.path,row.path))) throw denied();
            if (method==='thread/turns/list' && params.cursor==null && result?.data?.[0]) {
              const turn=result.data[0];
              if (turn.status==='interrupted') {
                const event=await readEvent(location(row));
                if (event?.turnId!==turn.id || event.type!=='turn_aborted') turn.status='unknown';
              }
              if (target && turn.status==='completed') lastTurn=turn.id;
            }
            return result;
          }
        };
        const gateway=createGateway({transport,images,uploadStore,
          ...(desktop.home&&{rolloutRoot:join(desktop.home,'.codex','sessions')}),
          guard:async()=>{
            // The final lock and login sample is taken after any attachment work.
            if (write) return {ok:true};
            const event=await readEvent(location(checkRow(target)));
            if (event?.type!=='task_complete' || event.turnId!==lastTurn) {
              return {ok:false,reason:'无法确认最近一轮的结束事件。'};
            }
            try { await barrier(); }
            catch (error) { return {ok:false,reason:error.statusCode?error.message:waiting}; }
            // History only advertises availability. Each mutation re-discovers
            // the generation around the lock query and rechecks the login.
            const preview=guard===windowsGuard ? createWindowsGuard({discover:async()=>desktop}).windowsGuard : guard;
            return preview(target,desktop);
          },
          wake:async()=>{
            if (!dispatched || !lastTurn) return;
            const wakeArgs=[target,args[1].clientId,lastTurn];
            setTimeout(()=>run(scope,'wake',wakeArgs,{
              background:true,confirmOwnerAccount:options?.confirmOwnerAccount
            },pauseToken).catch(()=>{
              // Consumption may have won the race. Never repeat an enqueue or URI.
            }),wakeDelay).unref();
          }
        });
        let result;
        async function goalStatus() {
          const {goal}=await client.request('thread/goal/get',{threadId:target});
          if (goal===null) return null;
          if (goal?.threadId!==target || !['active','paused','blocked','usageLimited','budgetLimited','complete'].includes(goal.status))
            throw unavailable();
          return goal.status;
        }
        async function checkGoal() {
          if (await goalStatus()==='active') throw conflict('目标正在执行，请先在电脑上核对。');
        }
        const attention=()=>{
          const runtime=checkRow(target).status;
          const status=runtime?.type==='active' && activeStatus(runtime.activeFlags);
          return status && status!=='running' ? status : undefined;
        };
        if (action==='attention') {
          result={waitingStatus:attention()};
        } else if (action==='writer') {
          const loaded=await lock().then(value=>value.loaded,()=>undefined);
          result={writer:loaded===true?'desktop':loaded===false?'free':'unknown'};
        } else if (action==='controls') {
          const {models}=await gateway.models();
          // Only disclose the status of this thread. Keep the goal and budget local.
          const status=await goalStatus().catch(()=> 'unknown');
          const loaded=await lock().then(value=>value.loaded,()=>undefined);
          const ready=!['active','unknown'].includes(status);
          result={models,goalStatus:status,available:loaded===false && ready,
            canDefer:loaded===true && ready,settingsChange:changes.view(scope,target)};
        } else if (action==='control') {
          if (!job && ['settings','defer'].includes(args[1].action) && changes.pending(scope,target))
            throw conflict('模型变更正在等待，请先取消。');
          const authorize=async()=>{
            await confirm();
            rows=await gather();
            checkRow(target);
            checkAccess();
          };
          result=await controlDesktop(args[1],{
            authorize,
            cancel:key=>changes.cancel(scope,target,key),
            open:()=>open(target,desktop),
            models:()=>gateway.models(),
            preflight:async expected=>{
              await preflight();
              await checkGoal();
              if (lastTurn!==expected) throw conflict('最近一轮已变化，请刷新会话后重试。');
            },
            read:async()=> (await transport.request('thread/read',{threadId:target,includeTurns:false})).thread,
            unowned:async()=>{
              const {loaded}=await lock();
              if (typeof loaded!=='boolean') throw conflict('无法核对桌面状态。');
              return !loaded;
            },
            resume:async()=> (await client.resumeForSettings(target)).thread,
            owns:()=>owns(target,desktop,client.writerPid),
            checkIdle:async expected=>{
              if (scope!==fingerprint(desktop,await identity(client))) throw changed();
              await checkGoal();
              const row=checkRow(target);
              if (!await authorized(row)) throw denied();
              const [turn]=await latest();
              const queue=page(await client.request('thread/queue/list',{threadId:target,limit:1}),1);
              const event=await readEvent(location(row));
              if (turn?.id!==expected || turn.status!=='completed' || turn.error!=null || event?.type!=='task_complete' ||
                  event.turnId!==expected || queue.data.length || queue.nextCursor || await ledger.pending(target))
                throw conflict('会话状态已变化，未修改模型。');
            },
            apply:(model,effort)=>{
              if (job) {changes.assertCurrent(job);job.attempted=true;}
              return client.setThreadModel(target,model,effort);
            },
          });
        } else if (action==='projects' || action==='projectThreads') {
          const groups=await groupProjects(client,rows);
          if (action==='projects') result={projects:[...groups.values()].map(({key,name})=>({key,name}))};
          else {
            const group=groups.get(args[0]);
            if (!group) throw failure(404,'找不到该项目。');
            const {data,nextCursor}=selectThreads(group.rows,{limit,cursor:args[1]});
            result={threads:data.map(row=>({...threadSummary(row),project:group.name,projectKey:group.key})),nextCursor};
          }
        } else {
          result=await gateway[action](...args);
          // Reuse this exact authorized row set for the navigation sidebar.
          // As before, a failed project directory must not hide recent chats.
          if (action==='list' && !args[0] && options?.includeProjects) {
            try {
              const groups=await groupProjects(client,rows);
              result.projects=[...groups.values()].map(({key,name})=>({key,name}));
            } catch { result.projects=null; }
          }
        }
        if (rows.length) {
          const current=await loadIndex();
          for (let i=0;i<rows.length;i+=6) {
            await Promise.all(rows.slice(i,i+6).map(async row=>{
              const entry=current.get(row.id);
              if (!entry || row.path!==entry.path || row.source!==entry.source || !await authorized(entry)) throw denied();
            }));
          }
        }
        await confirm();
        if (action==='image') return result;
        if (action==='control' && result.state==='waiting') {
          result.settingsChange=changes.reserve(scope,target,desktop,args[1]);
        } else if (action==='control' && !job && result.state==='confirmed') {
          changes.forget(scope,target);
        }
        if (action==='history') {
          if (!args[1] && !result.waitingStatus && ['inProgress','unknown'].includes(result.turns.at(-1)?.status)) {
            const waiting=attention();
            if (waiting) result.waitingStatus=waiting;
          }
          result.settingsChange=changes.view(scope,target);
          if (result.reason==='该会话已有消息排队。') result.reason+='若长时间未执行，请在 Desktop 打开该会话。';
          for (const turn of result.turns) for (const item of turn.items) {
            for (const image of item.images??[]) image.url+='?scope='+scope;
          }
        }
        if (action==='send' && result.state==='accepted') {
          result.message=hint;
        }
        if (pageIndex>=0) result.nextCursor=pageKey(scope,route,result.nextCursor);
        return {...result,scope};
      },write ? undefined : options);
    } catch (error) {
      if (dispatched && action==='rename') return {state:'unknown',name:args[1]};
      if (dispatched || error.duplicate) return action==='pin'?{state:'unknown',pinned:args[1]}:unknown();
      if (action==='send') error.notDispatched=true;
      throw error;
    } finally {
      if (write) writing.delete(target);
    }
  }

  function forScope(scope,options) {
    if (!valid(scope)) throw changed();
    return Object.fromEntries(['projects','projectThreads','list','history','image','tasks','replies','taskNotifications','models','pin','rename','send','control','controls']
      .map(action=>[action,(...args)=>run(scope,action,args,options)]));
  }
  function checkHandoff(){
    if (writing.size || changes.hasActive()) throw conflict('有提交或模型预约尚未结束，请先核对或取消预约。');
  }
  return {check:connection.check,scope:options=>run(null,'scope',[],options),forScope,checkHandoff,
    async ownerDesktopReady(confirmOwnerAccount,{signal}={}){
      if (typeof confirmOwnerAccount!=='function') throw changed();
      const result=await run(null,'list',[null],{confirmOwnerAccount,signal},paused);
      if (result.accountChanged) return result;
      if (!Array.isArray(result.threads)) throw unavailable();
      return {ready:true,desktopScope:result.scope};
    },
    // Web writes depend on the current official Desktop identity, never
    // on the generation of a particular thread's old Desktop link.
    async ownerDesktopCompanion(confirmOwnerAccount){
      const token=paused;
      if(!token||typeof confirmOwnerAccount!=='function')throw changed();
      await run(null,'scope',[],{confirmOwnerAccount},token);
      return true;
    },
    async ownerThreadDesktop(confirmOwnerAccount,id){
      const token=paused;
      if (!token || typeof confirmOwnerAccount!=='function') throw changed();
      if (typeof id!=='string' || !uuid.test(id.toLowerCase())) throw denied();
      const target=id.toLowerCase();
      const options={confirmOwnerAccount};
      const {scope}=await run(null,'scope',[],options,token);
      return {
        scope,
        async check(){
          await run(scope,'scope',[],options,token);
          return true;
        },
        async canHandoff(){
          return (await run(scope,'handoffAccess',[target],options,token)).allowed;
        },
        async writer(){
          return (await run(scope,'writer',[target],options,token)).writer;
        },
        open:()=>run(scope,'control',[target,{action:'open'}],options,token),
        history:()=>run(scope,'history',[target,null],options,token),
        attention:async()=>(await run(scope,'attention',[target],options,token)).waitingStatus,
        async send(input){
          const {clientId,text,files,expectedTurnId}=input??{};
          if (typeof clientId!=='string' || !uuid.test(clientId))
            throw Object.assign(failure(400,'消息 ID 无效。'),{notDispatched:true});
          if (!valid(expectedTurnId)) throw Object.assign(conflict('请先核对最近一轮。'),{notDispatched:true});
          return run(scope,'send',[target,{clientId,text,files,expectedTurnId}],options,token);
        }
      };
    },
    pauseDesktop(){
      checkHandoff();
      paused=Symbol();
    },
    resumeDesktop(){ paused=undefined; active=undefined; },
    ownerIdentity:()=>connection.read(client=>identity(client)),
  };
}
