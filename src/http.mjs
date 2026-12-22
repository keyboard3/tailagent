import {createServer} from 'node:http';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {imageKeyPattern} from './images.mjs';
import {validateFiles} from './uploads.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const types = {'.webmanifest':'application/manifest+json','.png':'image/png','.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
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

async function parseUpload(body, contentType) {
  let form;
  try { form=await new Response(body,{headers:{'Content-Type':contentType}}).formData(); }
  catch { return; }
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

function streams(gateway, interval) {
  const groups = new Map();
  return (id, res) => {
    let group = groups.get(id);
    if ((!group && groups.size >= 6) || group?.clients.size >= 6)
      return json(res,429,{message:'打开的页面过多，请关闭部分页面。'});
    res.writeHead(200,{'Content-Type':'text/event-stream', 'X-Accel-Buffering':'no'});
    res.write('retry: 2500\n\n');
    if (!group) {
      group = {clients:new Set(), last:null, idle:0};
      groups.set(id,group);
    }
    const {clients} = group;
    clients.add(res);
    res.once('close', () => {
      clients.delete(res);
      if (!clients.size) {
        clearTimeout(group.timer);
        groups.delete(id);
      }
    });
    if (group.last) res.write(group.last);
    if (clients.size > 1) return;
    async function poll() {
      try {
        const frame = 'data: '+ JSON.stringify(await gateway.history(id))+'\n\n';
        const changed = group.last !== frame;
        group.idle = changed ? 0 : group.idle + 1;
        group.last = frame;
        for (const client of clients) {
          if (client.writableLength > 2**20) client.destroy();
          else if (changed || group.idle % 5 === 0) client.write(changed ? frame : ': ping\n\n');
        }
        if (clients.size) group.timer = setTimeout(poll, interval * (group.idle > 12 ? 3 : 1));
      } catch {
        for (const client of clients) client.end();
      }
    }
    void poll();
  };
}

export function mobileServer(gateway, {
  dist=fileURLToPath(new URL('../dist/',import.meta.url)),
  records=fileURLToPath(new URL('../.local/submissions/',import.meta.url)), interval=850, tailnetHost, push
}={}) {
  if (tailnetHost !== undefined && !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:10443$/.test(tailnetHost))
    throw new Error('无效的 Tailscale 主机名或端口');
  const subscribe = streams(gateway,interval);
  let uploading=0;
  return createServer({requestTimeout:15000},async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'");
    const fail = (code,message) => json(res,code,{message});
    const h=req.headers;
    const remote = tailnetHost && h.host === tailnetHost;
    const host = remote ? tailnetHost : '127.0.0.1:'+req.socket.localPort;
    const origin = (remote ? 'https://' : 'http://') + host;
    if (h.host !== host) return fail(403,'访问地址不匹配，请使用配置的主机名和端口。');
    if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\'))
      return fail(403,'访问路径无效。');
    let uploadSlot=false;
    try {
      const {pathname:path,searchParams} = new URL(req.url,origin);
      // Launchers can navigate from another site. Only the static app shell
      // may be opened that way, never a subresource or an API endpoint.
      const launch = remote && req.method === 'GET' && path === '/' &&
        h['sec-fetch-mode'] === 'navigate' && h['sec-fetch-dest'] === 'document';
      if (!launch && ((h.origin && h.origin !== origin) ||
          (h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site']))))
        return fail(403,'仅限已配置的同源访问。');
      if (path==='/api/push') {
        if (!push) return fail(503,'通知服务暂不可用。');
        if (req.method==='GET') return json(res,200,{publicKey:push.publicKey});
        if (req.method!=='POST') return fail(405,'操作不可用。');
        if (h.origin!==origin || h['x-mobile-request']!=='1' ||
            h['content-type']?.split(';')[0]!=='application/json') return fail(403,'请求校验失败。');
        const body=await readBody(req,32768);
        if (!body) return fail(413,'通知请求过大。');
        let input;
        try { input=JSON.parse(body.toString()); }
        catch { return fail(400,'通知请求无效。'); }
        try {
          const result=await push.handle(input);
          return json(res,200,{subscribed:result.subscribed===true});
        } catch (error) {
          if (error.reason==='provider') return json(res,400,{reason:'provider',message:'暂不支持该推送服务。'});
          return fail([400,403,409,429].includes(error.statusCode)?error.statusCode:503,'通知设置未能保存。');
        }
      }
      const cursor=searchParams.get('cursor') || undefined;
      if (cursor?.length > 4096) return fail(400,'无效分页参数。');
      if (req.method === 'GET') {
        if (path==='/' || path==='/sw.js' || path==='/mark.svg' || path==='/manifest.webmanifest' ||
            /^\/icon-(180|192|512)\.png$/.test(path) || /^\/assets\/[\w.-]+\.(js|css|svg)$/.test(path)) {
          const file=path==='/'?'index.html':path;
          let data;
          try { data=await readFile(join(dist,file)); }
          catch (error) {
            // An installed window can resume with the previous entry HTML.
            // Only map a missing Vite entry to its current same-origin counterpart.
            const stale=/^\/assets\/index-[\w-]{8}\.(js|css)$/.exec(path);
            if (error.code!=='ENOENT' || !stale) throw error;
            const html=await readFile(join(dist,'index.html'),'utf8');
            const entry=[...html.matchAll(/(?:src|href)="(\/assets\/index-[\w-]+\.(?:js|css))"/g)]
              .map(match=>match[1]).find(name=>extname(name)===extname(file));
            if (!entry || entry===path) throw error;
            res.writeHead(307,{Location:entry});
            return res.end();
          }
          res.writeHead(200,{'Content-Type':types[extname(file)]});
          return res.end(data);
        }
        if (path==='/api/replies') return json(res,200,await gateway.replies());
        if (path==='/api/models') return json(res,200,await gateway.models());
        if (path==='/api/projects') return json(res,200,await gateway.projects());
        const project=path.match(/^\/api\/projects\/([a-zA-Z0-9_-]{22})\/threads$/);
        if (project) return json(res,200,await gateway.projectThreads(project[1],cursor));
        if (path==='/api/threads') return json(res,200,await gateway.list(cursor));
      }
      const image=path.match(/^\/api\/threads\/([^/]+)\/images\/([^/]+)$/);
      if (image) {
        const [,id,key]=image;
        if (!uuid.test(id) || !imageKeyPattern.test(key) || req.url!==path) return fail(404,'找不到页面。');
        if (req.method!=='GET') return fail(405,'操作不可用。');
        const {bytes,mime}=await gateway.image(id,key);
        res.writeHead(200,{'Content-Type':mime,'Content-Length':bytes.length});
        return res.end(bytes);
      }
      const match=path.match(/^\/api\/threads\/([^/]+)(?:\/(events|messages|pin))?$/);
      if (!match || !uuid.test(match[1])) return fail(404,'找不到页面。');
      const [,id,action]=match;
      if (!action && req.method==='GET') return json(res,200,await gateway.history(id,cursor));
      if (action==='events' && req.method==='GET') return subscribe(id,res);
      if (!['messages','pin'].includes(action) || req.method!=='POST') return fail(405,'操作不可用。');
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
      if (action==='pin') {
        if (typeof data?.pinned!=='boolean' || Object.keys(data).length!==1)
          return fail(400,'请指定是否置顶。');
        return json(res,200,await gateway.pin(id,data.pinned));
      }
      if (typeof data?.clientId!=='string' || !uuid.test(data.clientId) ||
          typeof data.text!=='string' || (!multipart && !data.text.trim()) || data.text.length>16000)
        return fail(400,multipart ? '附件请求的字段无效。' : '请输入 1 至 16000 字的消息并提供请求标识。');
      if (multipart) validateFiles(data.files);
      await mkdir(records,{recursive:true,mode:0o700});
      try {
        await writeFile(join(records,data.clientId),'',{flag:'wx',mode:0o600,flush:true});
      } catch (e) {
        if (e.code==='EEXIST') return json(res,200,unknown);
        throw e;
      }
      try {
        const {clientId,text}=data;
        const message=multipart ? {clientId,text,files:data.files} : {clientId,text};
        return json(res,200,await gateway.send(id,message));
      } catch (e) {
        if (multipart && e.notDispatched && e.statusCode >= 400 && e.statusCode <= 599)
          return json(res,e.statusCode,{state:'rejected',message:e.message});
        if (!e.statusCode) return json(res,200,unknown);
        throw e;
      }
    } catch (e) {
      if (e.code==='ENOENT') return fail(404,'资源不存在，请检查构建结果。');
      if (e.statusCode>=400 && e.statusCode<=599) return fail(e.statusCode,e.message);
      return fail(503,'暂时无法读取 Codex，请稍后再试。');
    } finally {
      if (uploadSlot) uploading--;
    }
  });
}
