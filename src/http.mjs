import {threadName} from './thread-name.mjs';
import {createServer} from 'node:http';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {localPath} from './install-root.mjs'
import {imageKeyPattern} from './images.mjs';
import {validateFiles} from './uploads.mjs';
import {parsePlatformUpload} from './platform-upload.mjs';
import {createHistoryStreams} from './history-streams.mjs';
import {validControl} from './windows-controller.mjs';
import {createWindowsStreams} from './windows-streams.mjs';
import {createListStream} from './list-stream.mjs';
import {createServeIdentity} from './owner-identity.mjs';
import {createDevices} from './devices.mjs';
import {browserBridge} from './collaboration.mjs';
import {createFirstConnection} from './first-connection.mjs';
import {managementRequest} from './maintenance.mjs';
import {createWebAssets,isWebAsset} from './web-assets.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const unknown = {state:'unknown',message:'已记录此请求，请核对会话。消息仍可能稍后执行。'};
const uploadBodyLimit = 20 * 1024**2 + 128 * 1024;
const uploadConcurrency = 2;

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) return;
  const chunks=[];
  let size=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    if ((size+=chunk.length)>limit) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,size);
}

async function parseUpload(body, contentType, ownerPath, shared=false) {
  if(ownerPath?.startsWith('/api/owner/platforms/'))return parsePlatformUpload(body,contentType);
  let form;
  try { form=await new Response(body,{headers:{'Content-Type':contentType}}).formData(); }
  catch { return; }
  if(ownerPath){
    const payload=form.getAll('payload'),files=form.getAll('files');
    if([...form.keys()].some(key=>key!=='payload'&&key!=='files')||
        payload.length!==1||typeof payload[0]!=='string'||Buffer.byteLength(payload[0])>420000||
        !files.length||!files.every(file=>file instanceof File))return;
    let data;
    try{data=JSON.parse(payload[0])}catch{return;}
    if(!data||typeof data!=='object'||Array.isArray(data))return;
    const creating=ownerPath==='/api/owner/threads';
    const allowed=creating?['clientId','text','projectKey','model','effort','accessMode','review']:
      ['clientId','text','action','turnId','expectedTurnId','review'];
    if (shared && creating) allowed.push('access','approval','confirmFull');
    if(Object.keys(data).some(key=>!allowed.includes(key))||
        (data.review!==undefined&&(data.review!==true||(!creating&&data.action!=='send')))||
        (!creating&&!['send','steer'].includes(data.action)))return;
    validateFiles(files);
    return {...data,files};
  }
  for (const key of form.keys()) {
    if (key!=='text' && key!=='clientId' && key!=='files') return;
  }
  const texts=form.getAll('text'), ids=form.getAll('clientId'), files=form.getAll('files');
  if (texts.length!==1 || ids.length!==1 || !files.length || !files.every(file=>file instanceof File)) return;
  return {text:texts[0],clientId:ids[0],files};
}

function json(res, status, body) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(body));
}

export function mobileServer(gateway, {
  owner,
  workspace,
  startup,
  identifyOwner,
  connectionOptions,
  deviceOptions,
  maintenance,
  dist=fileURLToPath(new URL('../dist/',import.meta.url)),
  records=localPath('submissions'), interval=850, tailnetHost, push, ios, listWatchRoot, diagnostics, windows=false, web
}={}) {
  if (tailnetHost !== undefined && !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:10443$/.test(tailnetHost))
    throw new Error('无效的 Tailscale 主机名或端口');
  if (diagnostics && (gateway || push || ios || tailnetHost)) throw new Error('诊断模式仅限本机，不能接入业务服务。');
  if (windows && diagnostics) throw new Error('Windows 不支持此诊断模式。');
  const windowsEvents=windows && !workspace && createWindowsStreams();
  const identify=identifyOwner??createServeIdentity(tailnetHost);
  ios?.start(identify);
  const devices=owner&&tailnetHost&&createDevices({owner,workspace,windows,host:tailnetHost,...deviceOptions});
  const subscribe = !windows && !diagnostics && createHistoryStreams(gateway,interval);
  const subscribeList = !windows && !diagnostics && createListStream(gateway,listWatchRoot);
  const serveAsset=web?.serveAsset??createWebAssets({dist,windows,diagnostics});
  const firstConnection=!diagnostics && createFirstConnection({...connectionOptions,gateway,owner,tailnetHost});
  let uploading=0;
  const server=createServer({requestTimeout:15000},async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'");
    let ownerMultipart=false;
    const fail = (code,message) => json(res,code,ownerMultipart?{state:'rejected',message}:{message});
    const h=req.headers;
    const remote = tailnetHost && h.host === tailnetHost;
    const localHost = 'localhost:'+req.socket.localPort;
    const host = remote ? tailnetHost : h.host===localHost ? localHost : '127.0.0.1:'+req.socket.localPort;
    const origin = (remote ? 'https://' : 'http://') + host;
    if (h.host !== host) return fail(403,'访问地址不匹配，请使用配置的主机名和端口。');
    if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\'))
      return fail(403,'访问路径无效。');
    let uploadSlot=false;
    let releaseLegacy;
    try {
      const {pathname:path,searchParams} = new URL(req.url,origin);
      // Launchers can navigate from another site. Only the static app shell
      // may be opened that way, never a subresource or an API endpoint.
      const launch = remote && req.method === 'GET' && path === '/' &&
        h['sec-fetch-mode'] === 'navigate' && h['sec-fetch-dest'] === 'document';
      if (!launch && ((h.origin && h.origin !== origin) ||
          (h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site']))))
        return fail(403,'仅限已配置的同源访问。');
      const local=!remote && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
        !Object.keys(h).some(key=>key==='forwarded'||key.startsWith('x-forwarded-')||key.startsWith('tailscale-'));
      if (!remote&&!local) return fail(403,'仅限本机直接访问。');
      if (ios && path==='/api/native/ios') {
        const post=req.method==='POST';
        if ((!post && req.method!=='GET') || h['x-mobile-request']!=='1' || !h['x-tailagent-ios'] ||
            h.origin!==undefined || h['sec-fetch-site']!==undefined || h['x-mobidesk-link']!==undefined ||
            (post && (!remote || h['content-type']!=='application/json')))
          return fail(403,'仅限原生应用直连。');
        const principal=remote ? await identify(req,true) : undefined;
        if (remote && !principal?.key) return fail(403,'请使用同账号的直连设备。');
        const authorize=async()=>{
          if (res.destroyed || (remote && !await principal.recheck()))
            throw Object.assign(new Error('设备授权已变化。'),{statusCode:403});
        };
        let body;
        if (post) {
          const bytes=await readBody(req,2048);
          if (!bytes) return fail(413,'请求过大。');
          try { body=JSON.parse(bytes.toString()); } catch {}
          if (!body || typeof body!=='object' || Array.isArray(body)) return fail(400,'无效操作。');
        }
        return json(res,200,await ios.handle(body,{principal:principal?.key,authorize,
          generation:h['x-owner-generation'],bundle:h['x-tailagent-ios'],titles:h['x-tailagent-titles']==='1'}));
      }
      if (path==='/api/first-connection') {
        if (!local || !firstConnection || req.method!=='GET' || h['x-mobile-request']!=='1' ||
            h['x-mobidesk-link']!==undefined) return fail(403,'请在本机浏览器检查手机入口。');
        return json(res,200,await firstConnection.check());
      }
      if (web && path==='/api/web/restart') {
        if (!local || req.method!=='POST' || h.origin!==origin || h['x-mobile-request']!=='1' ||
            h['transfer-encoding']!==undefined || Number(h['content-length']??0)!==0)
          return fail(403,'仅限本机重启网页服务。');
        if (!await web.restart()) return fail(503,'网页服务暂未启动。');
        return json(res,200,{restarted:true});
      }
      if (owner && path.startsWith('/api/owner/')) {
        const viaShared=workspace && /^\/api\/owner\/via\/[\w-]{43}\/shared\/workspace(\/.*)$/.exec(path);
        const viaPicture=viaShared && req.method==='GET' && /^\/threads\/[0-9a-f-]{36}\/images\/[\w-]{32}$/.test(viaShared[1]) &&
          /^[\w-]{43}$/.test(searchParams.get('generation')??'');
        const linkUpload=workspace && path==='/api/owner/devices/invoke' && h['x-mobidesk-link']==='1' && !h['sec-fetch-site'];
        ownerMultipart=req.method==='POST'&&h['content-type']?.split(';')[0]==='multipart/form-data'&&
          ((viaShared && /^\/threads(?:\/[0-9a-f-]{36})?$/.test(viaShared[1]))||path==='/api/owner/threads'||/^\/api\/owner\/platforms\/(?:hermes|deepseek)\/[\w-]{43}$/.test(path)||
           /^\/api\/owner\/threads\/[0-9a-f-]{36}$/.test(path));
        const multipart=ownerMultipart;
        if (!['GET','POST'].includes(req.method) || (!viaPicture && h['x-mobile-request']!=='1') ||
            (req.method==='POST' && (h.origin!==origin || (!multipart&&h['content-type']?.split(';')[0]!=='application/json'))))
          return fail(403,'请使用本站的控制面板。');
        if(multipart){
          if(uploading>=uploadConcurrency)return fail(503,'附件上传繁忙，请稍后再试。');
          uploading++;
          uploadSlot=true;
        }
        const name=remote?'__Secure-mobidesk-owner':'mobidesk-local-owner';
        const token=h.cookie?.split(/;\s*/).find(p=>p.startsWith(name+'='))?.slice(name.length+1);
        const started=performance.now();
        const [principal,bytes]=await Promise.all([
          remote ? identify(req,req.method==='POST') : undefined,
          req.method==='POST' ? readBody(req,multipart?uploadBodyLimit:linkUpload?29*1024**2:420000) : undefined,
        ]);
        const ctx={local,token,principal,cancelled:()=>res.destroyed,platformKey:local?identify.platformKey:undefined,generation:h['x-owner-generation'],setTicket(value){
          res.setHeader('Set-Cookie',name+'='+value+'; HttpOnly; SameSite=Strict; Path=/api/owner/; Max-Age=2592000'+(remote?'; Secure':''));
        }};
        if(windows && devices && remote && principal && !h['x-mobidesk-link']){
          const browser=h.cookie?.split(/;\s*/).find(p=>p.startsWith('__Secure-md-device='))?.slice('__Secure-md-device='.length)
          if(req.method==='GET'){
            if(/^[\w-]{43}$/.test(browser??''))ctx.requestBrowser=browser
          }else ctx.collaboration=browserBridge(devices,principal,browser,ctx.generation)??{
            async route(path){
              if(path!=='/devices'||!await principal.recheck())throw Error('Discovery only')
              return devices.route(path,undefined,{principal})
            }
          }
        }
        let body;
        if(req.method==='POST'){
          if(!bytes)return fail(413,'请求过大。');
          if(multipart)body=await parseUpload(bytes,h['content-type'],viaShared?'/api/owner'+viaShared[1]:path,!!viaShared);
          else try{body=JSON.parse(bytes.toString())}catch{return fail(400,'请求格式错误。')}
          if(!body||typeof body!=='object'||Array.isArray(body)||(!multipart&&Object.hasOwn(body,'files')))
            return fail(400,'无效操作。');
        }
        try{
          if(req.method==='GET'&&path.endsWith('/live'))ctx.stream=res
          const checked=performance.now()
          const route=path.slice('/api/owner'.length)
          const stages=[]
          if(route==='/threads'||/^\/threads\/[0-9a-f-]{36}$/.test(route)){
            ctx.preview=req.method==='GET'&&searchParams.get('preview')==='1'
            ctx.knownTurn=searchParams.get('knownTurn')
            let last=checked
            ctx.stage=name=>{
              const now=performance.now()
              stages.push(name+';dur='+(now-last).toFixed(1))
              last=now
            }
          }
          let result
          if(route==='/maintenance'){
            if(h['x-mobidesk-link']!==undefined)return fail(403,'请直接访问本机管理页。')
            result=await managementRequest(owner,maintenance,body,ctx)
          }else if(route==='/devices'||route.startsWith('/devices/')||route.startsWith('/via/')){
            if(!devices||!remote||!principal)return fail(403,'需要已验证的 Tailscale 私网入口。')
            const cookie='__Secure-md-device='
            ctx.browser=h.cookie?.split(/;\s*/).find(p=>p.startsWith(cookie))?.slice(cookie.length)
            ctx.setBrowser=value=>res.setHeader('Set-Cookie',cookie+value+'; Secure; HttpOnly; SameSite=Strict; Path=/api/owner/; Max-Age=43200')
            ctx.linkRequest=h['x-mobidesk-link']==='1'&&!h['sec-fetch-site']
            if(route==='/devices/invoke'&&body?.path?.endsWith?.('/live'))ctx.stream=res
            if(viaShared){
              ctx.authorize=async()=>{
                if(res.destroyed||!await principal.recheck())throw Object.assign(Error('设备授权已变化。'),{statusCode:403});
              };
              if(viaPicture)ctx.generation=searchParams.get('generation');
              ownerMultipart=false;
            }
            result=await devices.route(viaShared?route+new URL(req.url,origin).search:route,body,ctx)
          }else result=await owner.request(route,body,ctx)
          if(res.headersSent||res.destroyed)return
          if(viaPicture && Buffer.isBuffer(result?.bytes)){
            res.writeHead(200,{'Content-Type':result.mime,'Content-Length':result.bytes.length});
            return res.end(result.bytes);
          }
          if(req.method==='GET'&&/^\/threads\/[0-9a-f-]{36}\/images\/[\w-]{32}$/.test(route)&&Buffer.isBuffer(result?.bytes)){
            res.writeHead(200,{'Content-Type':result.mime,'Content-Length':result.bytes.length})
            return res.end(result.bytes)
          }
          if(ctx.stage)
            res.setHeader('Server-Timing',['prepare;dur='+(checked-started).toFixed(1),'dispatch;dur='+(performance.now()-checked).toFixed(1),...stages].join(', '))
          return json(res,200,result)
        }catch(error){
          if(res.headersSent||res.destroyed)return res.end()
          if(multipart&&error.uncertain)return json(res,error.statusCode,{message:error.publicMessage})
          // Only an explicit, definite rejection of a direct thread write can
          // release the browser's pending message. Never infer this from HTTP alone.
          if(!multipart&&/^\/api\/owner\/threads\/[0-9a-f-]{36}$/.test(path)&&
              ['send','steer'].includes(body?.action)&&error.publicMessage&&!error.uncertain&&
              error.statusCode>=400&&error.statusCode<500)
            return json(res,error.statusCode,{state:'rejected',message:error.publicMessage})
          return fail(error.publicMessage?error.statusCode:503,error.publicMessage||'暂时无法确认主控服务、登录账号或会话状态，请在本机检查。')
        }
      }
      const pushRoute=path==='/api/push'
      const webPush=pushRoute&&h['x-owner-generation']!==undefined
      if(owner && !webPush && path.startsWith('/api/'))releaseLegacy=owner.legacy(req,res);
      let api=gateway;
      let scope;
      let streamOptions;
      if (windows && !workspace) {
        if (!push && (path==='/sw.js' || pushRoute)) return fail(403,'通知服务暂不可用。');
        if (!pushRoute && path.startsWith('/api/')) {
          const reading=req.method==='GET';
          const controller=reading ? new AbortController() : null;
          if (controller) res.once('close',()=>controller.abort());
          if (req.method==='GET' && path==='/api/connection') return json(res,200,await gateway.check());
          if (req.method==='GET' && path==='/api/scope') return json(res,200,await gateway.scope({signal:controller.signal}));
          const resource=path.endsWith('/events') || path==='/api/list-events' || path.includes('/images/');
          scope=resource && req.method==='GET' ? searchParams.get('scope') : h['x-mobile-scope'];
          if (!scope || !/^[\w-]{43}$/.test(scope)) return fail(403,'请刷新页面并重新核对当前账号。');
          api=gateway.forScope(scope,reading ? {
            signal:controller.signal,background:path==='/api/projects' || path==='/api/replies',
            includeProjects:path==='/api/threads' && searchParams.get('projects')==='1'
          } : undefined);
          if (reading && resource) streamOptions={
            afterRead:searchParams.get('afterRead')==='1',
            forPoll:signal=>gateway.forScope(scope,{signal,background:true})
          };
        }
      }
      if (diagnostics) {
        if (req.method!=='GET') return fail(405,'诊断模式仅支持读取。');
        if (path==='/api/connection') return json(res,200,await diagnostics());
        if (path.startsWith('/api/') || path==='/sw.js') return fail(403,'诊断模式未开放此功能。');
      }
      if (pushRoute) {
        if (!push) return fail(503,'通知服务暂不可用。');
        if (!['GET','POST'].includes(req.method)) return fail(405,'操作不可用。');
        if (h['x-mobidesk-link']!==undefined || (webPush && h['x-mobile-request']!=='1') ||
            (req.method==='POST' && (h.origin!==origin || h['x-mobile-request']!=='1' ||
            h['content-type']?.split(';')[0]!=='application/json'))) return fail(403,'请直接访问本站通知设置。');
        let channel
        if(workspace){
          const desktopScope=h['x-mobile-scope']
          if(webPush || h['x-mobile-request']!=='1' || !desktopScope ||
              (remote && !(await identify(req,true))) || desktopScope!==await push.sharedScope())
            return fail(403,'请刷新页面并重新核对当前账号。')
          channel={desktopScope}
        }else if(webPush){
          if(!owner?.pushScope)return fail(403,'请先核对主控状态。')
          const principal=remote?await identify(req,true):undefined
          channel={ownerScope:await owner.pushScope({local,principal,generation:h['x-owner-generation']})}
        }else if(windows){
          const desktopScope=h['x-mobile-scope']
          if(!/^[\w-]{43}$/.test(desktopScope??'')||(await gateway.scope()).scope!==desktopScope)
            return fail(403,'请刷新页面并重新核对当前账号。')
          channel={desktopScope}
        }
        if (req.method==='GET') return json(res,200,{publicKey:push.publicKey});
        const body=await readBody(req,32768);
        if (!body) return fail(413,'通知请求过大。');
        let input;
        try { input=JSON.parse(body.toString()); }
        catch { return fail(400,'通知请求无效。'); }
        try {
          const result=await push.handle(input,channel);
          return json(res,200,{subscribed:result.subscribed===true});
        } catch (error) {
          if (error.reason==='provider') return json(res,400,{reason:'provider',message:'暂不支持该推送服务。'});
          return fail([400,403,409,429].includes(error.statusCode)?error.statusCode:503,'通知设置未能保存。');
        }
      }
      if ((!windows || workspace) && gateway?.shared && path.startsWith('/api/shared/')) {
        const target=path.slice('/api/shared/'.length);
        const picture=workspace && req.method==='GET' &&
          /^workspace\/threads\/[0-9a-f-]{36}\/images\/[\w-]{32}$/.test(target) &&
          /^[\w-]{43}$/.test(searchParams.get('generation')??'');
        if ((!picture && h['x-mobile-request']!=='1') || h['x-mobidesk-link']!==undefined)
          return fail(403,'请直连共享服务。');
        const principal=workspace && remote ? await identify(req,req.method==='POST') : undefined;
        if (workspace && remote && !principal?.key)
          return fail(403,'请使用同账号的直连设备。');
        if (req.method==='GET' && target==='status')
          return json(res,200,{available:await gateway.shared.available(),startup:startup?.status()});
        if (workspace && target.startsWith('workspace/')) {
          const route=path.slice('/api/shared/workspace'.length);
          const post=req.method==='POST';
          if (!post && req.method!=='GET') return fail(405,'操作不可用。');
          const authorize=async()=>{
            if (res.destroyed || (remote && !await principal.recheck()))
              throw Object.assign(new Error('设备授权已变化。'),{statusCode:403});
          };
          let input;
          if (post) {
            ownerMultipart=true;
            const type=h['content-type']?.split(';')[0];
            const multipart=type==='multipart/form-data' && /^\/threads(?:\/[0-9a-f-]{36})?$/.test(route);
            if (h.origin!==origin || (!multipart && type!=='application/json'))
              return fail(403,'请使用本站工作区。');
            if (multipart) {
              if (uploading>=uploadConcurrency) return fail(429,'附件上传繁忙，请稍后重试。');
              uploading++;
              uploadSlot=true;
            }
            const bytes=await readBody(req,multipart?uploadBodyLimit:420000);
            if (!bytes) return fail(413,'请求过大。');
            if (multipart) input=await parseUpload(bytes,h['content-type'],'/api/owner'+route,true);
            else try { input=JSON.parse(bytes.toString()); } catch { return fail(400,'请求格式错误。'); }
            if (!input || typeof input!=='object' || Array.isArray(input) || (!multipart && Object.hasOwn(input,'files')))
              return fail(400,'无效操作。');
            await authorize();
          }
          const query=new URL(req.url,origin).search;
          ownerMultipart=false;
          const result=await workspace(route+query,input,{
            authorize,
            method:req.method,generation:h['x-owner-generation']??searchParams.get('generation'),
            stream:!post && route.endsWith('/live')?res:undefined
          }).catch(error=>{
            if (error.notDispatched) ownerMultipart=true;
            throw error;
          });
          if (res.headersSent || res.destroyed) return;
          if (!post && Buffer.isBuffer(result?.bytes)) {
            res.writeHead(200,{'Content-Type':result.mime,'Content-Length':result.bytes.length});
            return res.end(result.bytes);
          }
          return json(res,200,result);
        }
        if (workspace) return fail(410,'请刷新页面并使用共享工作区。');
        if (req.method!=='POST' || h.origin!==origin || h['content-type']?.split(';')[0]!=='application/json')
          return fail(403,'请使用本站共享面板。');
        const bytes=await readBody(req,65536);
        if (!bytes) return fail(413,'请求过大。');
        let input;
        try { input=JSON.parse(bytes.toString()); } catch { return fail(400,'无效请求。'); }
        if (!input || typeof input!=='object' || Array.isArray(input)) return fail(400,'无效请求。');
        if (!local && !(await identify(req,true))) return fail(403,'仅本机或已验证的同账号设备可以管理共享会话。');
        if (target==='options') return json(res,200,await gateway.shared.options());
        if (target==='create') {
          if (typeof input.clientId!=='string' || !uuid.test(input.clientId)) return fail(400,'无效请求标识。');
          await mkdir(records,{recursive:true,mode:0o700});
          try { await writeFile(join(records,input.clientId),'',{flag:'wx',mode:0o600,flush:true}); }
          catch (e) {
            if (e.code==='EEXIST') return fail(409,'已收到创建请求，请核对会话列表。');
            throw e;
          }
          return json(res,200,await gateway.shared.create(input));
        }
        if (!uuid.test(target) || typeof input.turnId!=='string' || !uuid.test(input.turnId))
          return fail(400,'无效会话或轮次。');
        return json(res,200,await gateway.shared.action(target,input));
      }
      if (workspace && path.startsWith('/api/'))
        return fail(410,'请刷新页面并使用共享工作区。');
      const cursor=searchParams.get('cursor') || undefined;
      if (cursor?.length > 4096) return fail(400,'无效分页参数。');
      if (req.method === 'GET') {
        if (isWebAsset(path)) {
          const {status,headers,body}=await serveAsset(path,h['accept-encoding']);
          if (res.destroyed) return;
          if (status===404) return fail(404,'资源不存在，请检查构建结果。');
          if (status===503) return fail(503,'网页服务暂不可用，请稍后重试。');
          if (remote && path==='/' && h['x-tailagent-connect']==='1' && firstConnection?.proof &&
              h['tailscale-funnel-request']===undefined) {
            res.setHeader('X-TailAgent-Connection',firstConnection.proof);
          }
          res.writeHead(status,headers);
          return res.end(body);
        }
        if (path==='/api/replies') return json(res,200,await api.replies());
        if (path==='/api/tasks') return json(res,200,await api.tasks());
        if (path==='/api/models') return json(res,200,await api.models());
        if (path==='/api/projects') return json(res,200,await api.projects());
        const project=path.match(/^\/api\/projects\/([a-zA-Z0-9_-]{22})\/threads$/);
        if (project) return json(res,200,await api.projectThreads(project[1],cursor));
        if (path==='/api/threads') return json(res,200,await api.list(cursor));
        if (path==='/api/list-events') {
          if (!(windows ? windowsEvents(api,scope,null,res,streamOptions) : subscribeList(res))) return fail(429,'打开的页面过多，请关闭部分页面。');
          return;
        }
      }
      const image=path.match(/^\/api\/threads\/([^/]+)\/images\/([^/]+)$/);
      if (image) {
        const [,id,key]=image;
        if (!uuid.test(id) || !imageKeyPattern.test(key) || req.url!==(windows ? path+'?scope='+scope : path)) return fail(404,'找不到页面。');
        if (req.method!=='GET') return fail(405,'操作不可用。');
        const {bytes,mime}=await api.image(id,key);
        res.writeHead(200,{'Content-Type':mime,'Content-Length':bytes.length});
        return res.end(bytes);
      }
      const match=path.match(/^\/api\/threads\/([^/]+)(?:\/(events|messages|pin|rename|control))?$/);
      if (!match || !uuid.test(match[1])) return fail(404,'找不到页面。');
      const [,id,action]=match;
      if (windows && action==='control' && req.method==='GET') return json(res,200,await api.controls(id));
      if (!action && req.method==='GET') return json(res,200,await api.history(id,cursor));
      if (action==='events' && req.method==='GET') {
          if (!(windows ? windowsEvents(api,scope,id,res,streamOptions) : subscribe(id,res,searchParams.get('delta')==='1')))
          return fail(429,'打开的页面过多，请关闭部分页面。');
        return;
      }
      if ((!['messages','pin','rename'].includes(action) && !(action==='control' && (windows || api.interrupt))) || req.method!=='POST') return fail(405,'操作不可用。');
      const contentType=h['content-type'];
      const mediaType=contentType?.split(';')[0];
      const multipart=action==='messages' && mediaType==='multipart/form-data';
      if (h.origin!==origin || h['x-mobile-request']!=='1' ||
          (!multipart && mediaType!=='application/json')) return fail(403,'请求校验失败。');
      if (multipart) {
        if (uploading>=uploadConcurrency) {
          res.setHeader('Connection','close');
          return fail(429,'正在处理的附件上传过多，请稍后再试。');
        }
        uploading++;
        uploadSlot=true;
      }
      const body=await readBody(req,multipart ? uploadBodyLimit : 65536);
      if (!body) {
        res.setHeader('Connection','close');
        return fail(413,multipart ? '附件请求过大。' : '消息过长。');
      }
      let data;
      if (multipart) {
        data=await parseUpload(body,contentType);
      } else {
        try { data=JSON.parse(body.toString()); }
        catch { return fail(400,'无效消息。'); }
      }
      if (action==='control' && !windows) {
        if (data?.action !== 'interrupt' || typeof data.turnId !== 'string' || !uuid.test(data.turnId) ||
            Object.keys(data).length !== 2) return fail(400,'无效停止请求。');
        return json(res,200,await api.interrupt(id,data.turnId));
      }
      if (action==='control') {
        if (!validControl(data)) return fail(400,'不支持的桌面操作或参数。');
        return json(res,200,await api.control(id,data));
      }
      if (action==='rename') {
        if (!data || Object.keys(data).length!==1 || !Object.hasOwn(data,'name')) return fail(400,'请输入会话名称。');
        return json(res,200,await api.rename(id,threadName(data.name)));
      }
      if (action==='pin') {
        if (typeof data?.pinned!=='boolean' || Object.keys(data).length!==1)
          return fail(400,'请指定是否置顶。');
        return json(res,200,await api.pin(id,data.pinned));
      }
      if (typeof data?.clientId!=='string' || !uuid.test(data.clientId) ||
          typeof data.text!=='string' || (!multipart && !data.text.trim()) || data.text.length>16000)
        return fail(400,multipart ? '附件请求的字段无效。' : '请输入 1 至 16000 字的消息并提供请求标识。');
      if (multipart) validateFiles(data.files);
      if (!windows) {
        await mkdir(records,{recursive:true,mode:0o700});
        try {
          await writeFile(join(records,data.clientId),'',{flag:'wx',mode:0o600,flush:true});
        } catch (e) {
          if (e.code==='EEXIST') return json(res,200,unknown);
          throw e;
        }
      }
      try {
        const {clientId,text}=data;
        const message=multipart ? {clientId,text,files:data.files} : {clientId,text};
        if (!multipart && data.expectedTurnId !== undefined) {
          if (typeof data.expectedTurnId !== 'string' || !data.expectedTurnId || data.expectedTurnId.length > 256)
            return fail(400,'轮次编号无效。');
          message.expectedTurnId=data.expectedTurnId;
        }
        const shared = h['x-shared-turn'];
        if (shared !== undefined) {
          const [kind, turnId, ...extra] = shared.split('/');
          if (windows || !['start','steer'].includes(kind) || extra.length || !uuid.test(turnId) ||
              (message.expectedTurnId !== undefined && message.expectedTurnId !== turnId))
            return fail(400,'无效共享轮次。');
          message.sharedAction = kind;
          message.expectedTurnId = turnId;
        }
        const result=await api.send(id,message);
        if (windows && result.state==='accepted') windowsEvents.accepted(scope,id,clientId);
        return json(res,200,result);
      } catch (e) {
        if ((multipart || windows) && !e.scopeChanged && e.notDispatched && e.statusCode >= 400 && e.statusCode <= 599)
          return json(res,e.statusCode,{state:'rejected',message:e.message});
        if (!e.statusCode) return json(res,200,unknown);
        throw e;
      }
    } catch (e) {
      if (res.destroyed) return;
      if (windows && e.scopeChanged) return json(res,409,{message:e.message,scopeChanged:true});
      if (e.code==='ENOENT') return fail(404,'资源不存在，请检查构建结果。');
      if (e.statusCode>=400 && e.statusCode<=599) return fail(e.statusCode,e.message);
      return fail(503,'暂时无法读取 Codex，请稍后再试。');
    } finally {
      releaseLegacy?.();
      if (uploadSlot) uploading--;
    }
  });
  server.once('close',()=>devices?.close())
  return server
}
