import {gzipSync} from 'node:zlib';
import {readFile,stat} from 'node:fs/promises';
import {join,extname} from 'node:path';

const types={'.ttf':'font/ttf','.webmanifest':'application/manifest+json','.png':'image/png','.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
const maximumAssetSize=16*1024**2;

export function isWebAsset(path) {
  return /^\/assets\/codicon-[\w-]{8}\.ttf$/.test(path) || ['/', '/sw.js', '/mark.svg', '/manifest.webmanifest'].includes(path) ||
    /^\/assets\/(?:codex|deepseek)-[\w-]{8}\.png$/.test(path) ||
    /^\/icon-(180|192|512|512-maskable)\.png$/.test(path) || /^\/assets\/[\w.-]+\.(js|css|svg)$/.test(path);
}

export function createWebAssets({dist,windows,diagnostics}) {
  async function read(path,encoding) {
    const filename=join(dist,path);
    if ((await stat(filename)).size>maximumAssetSize) throw new Error('Web asset exceeds size limit');
    const data=await readFile(filename,encoding);
    if (Buffer.byteLength(data)>maximumAssetSize) throw new Error('Web asset exceeds size limit');
    return data;
  }

  return async function serveAsset(path,acceptEncoding) {
    if (!isWebAsset(path)) return {status:404};
    const file=path==='/'?'index.html':path;
    let body;
    try { body=await read(file); }
    catch (error) {
      // An installed window can resume with the previous entry HTML.
      // Only map a missing Vite entry to its current same-origin counterpart.
      const stale=/^\/assets\/index-[\w-]{8}\.(js|css)$/.exec(path);
      if (error.code!=='ENOENT' || !stale) throw error;
      const html=await read('index.html','utf8');
      const entry=[...html.matchAll(/(?:src|href)="(\/assets\/index-[\w-]+\.(?:js|css))"/g)]
        .map(match=>match[1]).find(name=>extname(name)===extname(file));
      if (!entry || entry===path) throw error;
      return {status:307,headers:{Location:entry}};
    }
    if (windows && path==='/') body=body.toString('utf8').replace('<html ', '<html data-windows ');
    if (diagnostics && path==='/') body=body.toString('utf8').replace('<html ', '<html data-diagnostics ');
    const headers={'Content-Type':types[extname(file)]};
    // Fingerprinted public build files can be reused across page loads.
    if (windows && /^\/assets\/[\w.-]+-[\w-]{8}\.(js|css)$/.test(path)) {
      headers['Cache-Control']='private, max-age=31536000, immutable';
      headers.Vary='Accept-Encoding';
      if (body.length>1024 && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(acceptEncoding??'')) {
        body=gzipSync(body,{level:4});
        headers['Content-Encoding']='gzip';
      }
    }
    return {status:200,headers,body};
  };
}
