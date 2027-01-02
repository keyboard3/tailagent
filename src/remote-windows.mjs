import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {promisify} from 'node:util'

const run = promisify(execFile)
const cli = join(process.env.ProgramFiles || 'C:\\Program Files', 'TailRemote', 'tailremote.com')

export function windowsRemoteInstalled() {
  return process.platform === 'win32' && existsSync(cli)
}

async function command(action) {
  const {stdout} = await run(cli, [action], {windowsHide:true, timeout:5000, maxBuffer:65536})
  return stdout.trim()
}

async function inspect(origin) {
  const response = await fetch(origin + '/api/status', {redirect:'error', signal:AbortSignal.timeout(3500)})
  if (!response.ok) throw Error('status unavailable')
  return response.json()
}

export function createRemoteWindows(host, installed = windowsRemoteInstalled, execute = command, read = inspect) {
  const origin = 'https://' + host.replace(/:10443$/, ':7443')
  return async function status() {
    const state = {platform:'windows', installed:installed(), running:false}
    if (!state.installed) return {...state, message:'请在 Windows 上安装 TailRemote。'}
    try {
      const report = await execute('status')
      if (!/^Status:[ \t]*Ready[ \t]*\r?$/im.test(report))
        return {...state, message:'请在 Windows 上启动 TailRemote 并检查服务状态。'}
      const url = await execute('url')
      if (url !== origin && url !== origin + '/')
        return {...state, message:'TailRemote 地址与当前设备不匹配，请检查 Tailscale 配置。'}
      const snapshot = await read(origin)
      const main = snapshot.displays?.find(display => display.primary && !display.isVirtual)
      if (snapshot.platform !== 'windows' || !main || !/^DISPLAY[0-9]+$/.test(main.id))
        return {...state, message:'未找到可用的 Windows 主屏，请检查显示设置。'}
      return {...state, running:true, url:origin + '/display/' + main.id,
        match:snapshot.displayModes === true, canRestore:main.canRestore === true}
    } catch {
      return {...state, message:'无法读取 TailRemote 状态，请在 Windows 上检查服务后刷新。'}
    }
  }
}
