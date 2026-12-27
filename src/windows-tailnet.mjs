import {execFile, spawn} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';

export function tailnetHost(status,config) {
  const dns=status?.Self?.DNSName?.toLowerCase().replace(/\.$/,'');
  if (status?.BackendState!=='Running' || !status.Self?.Online ||
      !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns)) {
    throw new Error('请先连接 Tailscale 并确认设备的 MagicDNS 名称。');
  }
  const host=dns+':10443';
  function conflicts(value) {
    if (!value || typeof value!=='object') return false;
    if (value.TCP?.['10443'] || value.Web?.[host] || value.AllowFunnel?.[host]) return true;
    if (typeof value.Proxy==='string' && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):4327(?:\/|$)/i.test(value.Proxy)) return true;
    return Object.values(value).some(conflicts);
  }
  if (!config || conflicts(config)) {
    throw new Error('无法确认 Tailscale 10443 端口空闲，未改动已有入口。');
  }
  return host;
}

// Foreground Serve is scoped to this process. Never reset or modify other routes.
export async function prepareWindowsTailnet() {
  const exe=join(process.env.ProgramFiles,'Tailscale','tailscale.exe');
  async function query(args) {
    try {
      const {stdout}=await promisify(execFile)(exe,[...args,'--json'],{
        timeout:10000,windowsHide:true,maxBuffer:4*1024*1024
      });
      return JSON.parse(stdout);
    } catch {
      throw new Error('无法读取 Tailscale 状态。请检查客户端和权限，或不带 --tailscale 启动本机服务。');
    }
  }
  const host=tailnetHost(await query(['status']),await query(['serve','status']));
  return {host,...windowsServe(exe)};
}

export function windowsServe(exe=join(process.env.ProgramFiles,'Tailscale','tailscale.exe')) {
  let child,stopping=false,finished;
  return {
    start() {
      child=spawn(exe,['serve','--https=10443','http://127.0.0.1:4327'],{
        stdio:['ignore','inherit','inherit'],windowsHide:true
      });
      finished=new Promise(resolve=>child.once('close',resolve));
      child.on('error',()=>console.error('无法启动 Tailscale Serve。'));
      child.on('exit',()=>{
        if (!stopping) console.warn('Tailscale 私网入口已停止，本机服务仍在运行。');
      });
    },
    stop() {
      stopping=true;
      if (child && child.exitCode===null) child.kill();
      return finished;
    }
  };
}
