import {win32 as path} from 'node:path';
import {discoverWindowsDesktop,createDesktopVerifier} from './windows-desktop.mjs';
import {createWindowsStdio} from './windows-stdio.mjs';

const reasons = {
  package:'无法确认官方 Store 安装。请检查 Codex Desktop 的安装或更新状态。',
  'not-running':'未找到当前用户的 Desktop 及其服务。请打开官方 Desktop，等待加载后重试。',
  ambiguous:'发现多个候选服务。请确认只运行一个官方 Desktop 实例。',
  session:'Relay 处于后台会话（Session 0）。请在运行 Desktop 的 Windows 桌面打开 PowerShell 启动 Relay。',
  identity:'无法确认进程所属用户或登录会话。请在 Desktop 所在桌面启动 Relay。',
  home:'无法确认默认的 Codex 数据目录。暂不支持自定义 CODEX_HOME。',
  options:'检测到自定义服务参数，暂不支持此 Desktop 连接方式。',
  source:'运行中的服务与官方安装包不匹配。请等待更新完成，重新打开 Desktop 后再试。',
  inspection:'无法检查 Desktop。请检查 Windows PowerShell 和进程查询权限。',
  handshake:'服务未返回预期的 Windows 平台、版本或数据目录。',
  spawn:'无法启动已核验的官方程序。请检查安装及运行权限。',
  timeout:'官方服务响应超时。请稍后重试。',
  rpc:'官方服务拒绝了只读检查。请核对 Desktop 版本和登录状态。',
  protocol:'官方服务返回了无法识别的数据。请核对版本。',
  too_large:'官方服务返回的数据过大。',
  shutdown:'无法确认诊断子进程已退出。请检查进程后重启 Relay。',
  disconnected:'官方服务连接已断开。请确认 Desktop 正常运行后重试。'
};

function failed(error) {
  const code = Object.hasOwn(reasons,error?.code) ? error.code : 'inspection';
  return {state:'unavailable', code, message:reasons[code]};
}

function assertValid(ok, code) {
  if (!ok) throw Object.assign(new Error(),{code});
}

async function handshake(client, desktop) {
  const info = await client.initialize();
  const version = typeof info?.userAgent === 'string' && info.userAgent.match(/\b\d+\.\d+\.\d+[\w.-]*/)?.[0];
  assertValid(version && info.platformOs === 'windows' && typeof info.codexHome === 'string' &&
    path.relative(path.join(desktop.home,'.codex'), info.codexHome) === '', 'handshake');
  return version;
}

async function probe(client, desktop) {
  const version = await handshake(client, desktop);
  const loaded = await client.request('thread/loaded/list',{limit:1});
  assertValid(Array.isArray(loaded?.data) && !loaded.data.length && !loaded.nextCursor,'protocol');

  // Older builds ignore account filters. Never expose a row, ID, count or cursor.
  const page = await client.request('thread/list',{
    useStateDbOnly:true, limit:1, currentAccountOnly:true, archived:false,
    sourceKinds:['vscode','cli','exec'], modelProviders:[]
  });
  assertValid(Array.isArray(page?.data) && page.data.length <= 1 &&
    page.data.every(row => typeof row?.id === 'string' && row.id.length), 'protocol');
  return {
    state:'connected', desktopVersion:desktop.desktopVersion, version,
    source:'OpenAI.Codex (Store)', transport:'stdio', session:desktop.session,
    message:'已在同一登录会话通过只读检查。'
  };
}

export function createWindowsConnection({discover=discoverWindowsDesktop, connect=createWindowsStdio}={}) {
  let active, checking, closed=false;
  const verifier=discover===discoverWindowsDesktop ? createDesktopVerifier() : null;
  let recent,checkedAt,refreshing,refreshTimer;
  let lastRead=-Infinity;
  async function current(desktop) {
    if (verifier) return verifier.current(desktop);
    const now=await discover();
    return ['session','home','generation','executable','desktopVersion'].every(key=>now[key]===desktop[key]);
  }
  function refresh() {
    return refreshing??=Promise.resolve().then(discover).then(result=>{
      recent=result.session==='interactive' ? result : undefined;
      checkedAt=performance.now();
      clearTimeout(refreshTimer);
      // A list-only client polls every 18 s. Prepare the next full check
      // while it is active; never keep hashing the binaries when idle.
      if (verifier && recent && !closed) {
        refreshTimer=setTimeout(()=>{
          if (!closed && recent && performance.now()-lastRead<21000) void refresh().catch(()=>{});
        },22500);
        refreshTimer.unref();
      }
      return result;
    }).catch(error=>{ recent=undefined; throw error; })
      .finally(()=>{ refreshing=undefined; });
  }
  async function inspect() {
    lastRead=performance.now();
    const snapshot=recent;
    if (snapshot && performance.now()-checkedAt<30000 && await current(snapshot) && snapshot===recent) {
      if (verifier && performance.now()-checkedAt>22500) void refresh().catch(()=>{});
      return snapshot;
    }
    recent=undefined;
    if (refreshing) {
      const result=await refreshing;
      if (result.session==='interactive' && await current(result)) return result;
      recent=undefined;
    }
    return refresh();
  }
  const queue=[];
  let running;

  function drain() {
    if (running || !queue.length) return;
    const entry=queue.shift();
    entry.signal?.removeEventListener('abort',entry.cancel);
    running=Promise.resolve().then(entry.operation).then(entry.resolve,entry.reject).finally(()=>{
      running=undefined;
      drain();
    });
  }

  // Keep at most one live child, including while changing Desktop generations.
  function enqueue(operation,{signal,background=false}={}) {
    if (closed || queue.length+Number(!!running)>=16) return Promise.reject(Object.assign(new Error('连接繁忙，请稍后重试。'),{statusCode:503}));
    return new Promise((resolve,reject)=>{
      const entry={operation,signal,resolve,reject,background,queued:performance.now()};
      entry.cancel=()=>{
        const index=queue.indexOf(entry);
        if (index!==-1) queue.splice(index,1);
        reject(signal.reason);
      };
      if (signal?.aborted) return entry.cancel();
      signal?.addEventListener('abort',entry.cancel,{once:true});
      // Skip only recent background reads. Keep writes FIFO and bound starvation.
      const index=background ? -1 : queue.findIndex(item=>item.background && entry.queued-item.queued<3000);
      if (index<0) queue.push(entry);
      else queue.splice(index,0,entry);
      drain();
    });
  }

  async function release() {
    if (!active) return;
    await active.client.close();
    active=undefined;
  }

  async function check() {
    for (let attempt=0; attempt<2; attempt++) {
      try {
        const desktop=await discover();
        if (closed) return failed({code:'disconnected'});
        assertValid(desktop.session==='interactive','session');
        const key=JSON.stringify([desktop.generation,desktop.desktopVersion,desktop.executable,desktop.home,desktop.session]);
        if (active && active.key!==key) await release();
        if (closed) return failed({code:'disconnected'});
        active ??= {key,client:connect(desktop)};
        return await probe(active.client, desktop);
      } catch (error) {
        try { await release(); } catch { return failed({code:'shutdown'}); }
        if (!['io','exit','timeout'].includes(error.code)) return failed(error);
        if (attempt || closed) return failed(error.code==='timeout' ? error : {code:'disconnected'});
      }
    }
  }

  async function read(operation) {
    // Older accountSession/list reads process memory. Never authorize a new
    // browser request from a client left over from a previous request.
    await release();
    try {
      const desktop=await inspect();
      assertValid(!closed && desktop.session==='interactive','session');
      const fresh=async(recheck=true)=>{
        await release();
        assertValid(!closed,'disconnected');
        if (recheck && !await current(desktop)) {
          recent=undefined;
          throw Object.assign(new Error('Desktop 已重启，请刷新。'),{statusCode:409,scopeChanged:true});
        }
        const client=connect({...desktop,timeoutMs:15000});
        active={client};
        await handshake(client,desktop);
        return client;
      };
      return await operation(await fresh(false),desktop,()=>fresh());
    } catch (error) {
      if (error.statusCode) throw error;
      throw Object.assign(new Error(failed(error).message),{statusCode:503});
    } finally {
      await release();
    }
  }

  return {
    warm() {
      if (closed || !verifier) return;
      verifier.warm();
      void refresh().catch(()=>{});
    },
    read(operation,options) { return enqueue(()=>read(operation),options); },
    check() {
      if (closed) return Promise.resolve(failed({code:'disconnected'}));
      return checking ??= enqueue(check).catch(failed).finally(()=>{ checking=undefined; });
    },
    async close() {
      closed=true;
      clearTimeout(refreshTimer);
      while (running) await running;
      verifier?.close();
      await release();
    }
  };
}

export async function windowsDoctor() {
  const connection=createWindowsConnection();
  const result=await connection.check();
  try { await connection.close(); } catch { return failed({code:'shutdown'}); }
  return result;
}
