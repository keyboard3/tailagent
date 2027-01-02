import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

const official = '/Applications/TailRemote.app/Contents/MacOS/TailRemote'
export const landscape = homedir() + '/Applications/TailRemote Landscape.app/Contents/MacOS/TailRemote'

export function remoteInstalled() {
  return process.platform === 'darwin' && (existsSync(official) || existsSync(landscape))
}

// Only a local user can switch hosts. Never accept a path or edition from the network.
export async function remoteExecutable(command, exists = existsSync) {
  if (!exists(landscape)) return official
  if (!exists(official)) return landscape
  const running = (await command('/bin/ps', ['-x', '-o', 'comm='])).split('\n')
  if (running.includes(landscape)) {
    if (running.includes(official)) throw failure(409, '两个远程程序同时运行，请在 Mac 上退出其中一个。')
    return landscape
  }
  if (running.includes(official)) return official
  throw failure(409, '已安装两个远程程序，请先在 Mac 上打开要使用的版本。')
}
const osascript = '/usr/bin/osascript'
const displayName = 'TailRemote Display'
const execute = promisify(execFile)
const screenScript = `
ObjC.import("AppKit")
const screens = $.NSScreen.screens
const result = []
const top = screens.objectAtIndex(0).frame.size.height
for (let i = 0; i < screens.count; i++) {
  const screen = screens.objectAtIndex(i)
  const {origin, size} = screen.visibleFrame
  result.push({
    name: screen.localizedName.js,
    number: screen.deviceDescription.objectForKey("NSScreenNumber").js,
    width: screen.frame.size.width, height: screen.frame.size.height,
    bounds: [Math.ceil(origin.x), Math.ceil(top-origin.y-size.height),
             Math.floor(origin.x+size.width), Math.floor(top-origin.y)]
  })
}
JSON.stringify(result)
`

// Window IDs, coordinates and the optional Hermes URL travel separately as argv.
// Never activate an app while listing it.
const apps = {
  chrome: { name: 'Google Chrome', create: 'set newWindow to make new window' },
  finder: { name: 'Finder', create: 'set newWindow to make new Finder window' },
  terminal: { name: 'Terminal', create: `set newTab to do script ""
      set newTTY to tty of newTab
      set newWindow to missing value
      repeat with candidate in windows
        if tty of selected tab of candidate is newTTY then
          set newWindow to contents of candidate
          exit repeat
        end if
      end repeat
      if newWindow is missing value then error number -1728` }
}

function windowScript(app) {
  const { name, create } = apps[app]
  const kind = app === 'finder' ? 'Finder window' : 'window'
  const movable = 'visible of w and resizable of w' +
    ({ chrome: '', finder: ' and not collapsed of w', terminal: ' and not miniaturized of w' })[app]
  return `on run argv
  set operation to item 1 of argv
  if operation is not "open" and application "${name}" is not running then return ""
  tell application "${name}"
    if operation is "list" then
      set rows to ""
      repeat with w in ${kind}s
        if ${movable} then
          set {x1, y1, x2, y2} to bounds of w
          set windowTitle to ""
          repeat with partText in paragraphs of (name of w as text)
            set windowTitle to windowTitle & partText & " "
          end repeat
          set rows to rows & (id of w as text) & tab & x1 & tab & y1 & tab & x2 & tab & y2 & tab & windowTitle & linefeed
        end if
      end repeat
      return rows
    end if
    if operation is "open" then
      ${create}
      set requestedId to id of newWindow
    else
      set requestedId to (item 2 of argv) as integer
    end if
    set w to ${kind} id requestedId
    if not (${movable}) then error number -1728
    if operation is "move" then
      set {x1, y1, x2, y2} to bounds of w
      set midX to (x1 + x2) / 2
      set midY to (y1 + y2) / 2
      set onVirtual to (midX ≥ (item 7 of argv as integer) and midX < (item 9 of argv as integer) and midY ≥ (item 8 of argv as integer) and midY < (item 10 of argv as integer))
      if onVirtual is not ((item 11 of argv) is "main") then error number -1728
    end if
    set bounds of w to {(item 3 of argv) as integer, (item 4 of argv) as integer, (item 5 of argv) as integer, (item 6 of argv) as integer}
    delay 0.15
    set {x1, y1, x2, y2} to bounds of w
    ${app === 'chrome' ? `if operation is "open" and (count of argv) is 7 then
      repeat with j from 1 to 4
        set offsetValue to (item j of {x1, y1, x2, y2}) - (item (j + 2) of argv as integer)
        if offsetValue > 48 or offsetValue < -48 then error number -1728
      end repeat
      set URL of active tab of w to item 7 of argv
    end if` : ''}
    return (x1 as text) & tab & y1 & tab & x2 & tab & y2
  end tell
end run`
}

function failure(status, message) {
  return Object.assign(new Error(message), { status })
}

const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) && Number(id) <= 2147483647
const dimension = n => Number.isInteger(n) && n >= 320 && n <= 2048
function validate(body) {
  const { action, app, width, height, target, id } = body ?? {}
  const fields = action === 'prepare' ? ['action', 'width', 'height']
    : action === 'open' ? ['action', 'app'] : ['action', 'app', 'id', 'target']
  if (!body || Object.keys(body).some(key => !fields.includes(key)) ||
      !(action === 'prepare' ? dimension(width) && dimension(height)
        : typeof app === 'string' && Object.hasOwn(apps, app) &&
          (action === 'open' || (action === 'move' && validId(id) && ['virtual', 'main'].includes(target))))) {
    throw failure(400, '无效的远程窗口操作或屏幕尺寸。')
  }
}

function validBounds(b) {
  return Array.isArray(b) && b.length === 4 && b.every(Number.isInteger) && b[0] < b[2] && b[1] < b[3]
}

function onScreen(b, screen) {
  if (!screen || !validBounds(b)) return false
  const [left, top, right, bottom] = screen.bounds
  const x = (b[0] + b[2]) / 2
  const y = (b[1] + b[3]) / 2
  return left <= x && x < right && top <= y && y < bottom
}

export function createRemoteMac({
  installed = remoteInstalled,
  executable = remoteExecutable,
  command = async (file, args) => (await execute(file, args, { timeout: 15000 })).stdout.trim(),
  wait = sleep
} = {}) {
  let busy = false
  let pendingDisplay = false
  async function screens() {
    try {
      const all = JSON.parse(await command(osascript, ['-l', 'JavaScript', '-e', screenScript]))
      if (!Array.isArray(all) || !all.length || all.some(s => !s.name || !validBounds(s.bounds) ||
          !(s.width > 0 && s.height > 0))) throw new Error()
      const virtual = all.filter(s => s.name === displayName)
      if (virtual.length > 1) throw new Error()
      return { main: all[0], virtual: virtual[0], count: all.length }
    } catch {
      throw failure(503, '无法确认 Mac 显示器布局，请在 Mac 上检查显示器设置。')
    }
  }

  async function cli(...args) {
    try {
      return await command(await executable(command), args)
    } catch (error) {
      if (error.status === 409) throw error
      if (args[0] === 'status' && /not running/i.test(error.stderr ?? '')) return 'Status: Not running'
      throw failure(503, 'TailRemote 操作失败，请在 Mac 上检查服务状态和录屏权限。')
    }
  }

  async function inspect() {
    const text = await cli('status')
    if (/^(?:Status:\s*)?(?:not running|stopped|offline)\s*$/im.test(text.trim())) return { running: false }
    if (!/^Status:\s*Ready\s*$/im.test(text)) throw failure(503, '无法确认 TailRemote 已就绪，请在 Mac 上检查服务。')
    const layout = await screens()
    const rows = text.match(/^Displays:[ \t]*\r?\n((?:[ \t]+- [^\n]+(?:\n|$))+)/m)?.[1].trim().split('\n') ?? []
    const reliable = rows.length === layout.count && rows.every(row => /\(\d+x\d+,.*\)\s*$/.test(row))
    const virtualRows = rows.filter(row => /TailRemote Display|\bvirtual\b/i.test(row))
    const { virtual } = layout
    const consistent = reliable && (virtual
      ? virtualRows.length === 1 && virtualRows[0].includes(`${displayName} (${virtual.width}x${virtual.height},`)
      : virtualRows.length === 0)
    if (consistent && virtual) pendingDisplay = false
    return { running: true, layout, consistent, idle: /^Sessions:[ \t]*none[ \t]*$/im.test(text) }
  }

  async function status() {
    if (!installed()) return { installed: false, running: false, message: '需要在 Mac 上安装 TailRemote。' }
    const result = { installed: true, running: false }
    try {
      const state = await inspect()
      result.running = state.running
      if (!state.running) return result
      if (!state.consistent) throw failure(409, 'TailRemote 和 Mac 的屏幕信息不一致，请稍后重试。')
      if (state.layout.virtual) {
        const { width, height } = state.layout.virtual
        result.display = { width, height }
        const url = await cli('url')
        if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:7443\/?$/i.test(url)) {
          throw failure(503, '未获取到可用的 TailRemote 内网地址。')
        }
        result.url = url.replace(/\/$/, '') + '/display/virtual'
      }
    } catch (error) {
      result.message = error.message
    }
    return result
  }

  async function script(app, ...args) {
    try {
      return await command(osascript, ['-e', windowScript(app), ...args])
    } catch (error) {
      const name = apps[app].name
      const diagnostic = error.stderr ?? error.message
      if (/-1743|-1744|not authorized/i.test(diagnostic)) {
        throw failure(403, `请在 Mac 的“系统设置 → 隐私与安全性 → 自动化”中允许控制 ${name}。`)
      }
      if (/-1728/.test(diagnostic)) throw failure(409, `${name} 窗口已关闭或不可移动，请刷新列表。`)
      throw failure(503, `无法操作 ${name}，请检查应用是否已安装、窗口状态和自动化权限。`)
    }
  }

  async function windows() {
    if (!installed()) throw failure(503, '需要在 Mac 上安装 TailRemote。')
    const { virtual } = await screens()
    const result = { windows: [] }
    const messages = []
    for (const app of Object.keys(apps)) {
      try {
        const rows = await script(app, 'list')
        for (const row of rows.split('\n')) {
          const [id, ...parts] = row.split('\t')
          const bounds = parts.splice(0, 4).map(Number)
          if (!validId(id) || !validBounds(bounds)) continue
          const title = parts.join(' ').trim().slice(0, 256) || apps[app].name
          result.windows.push({ app, id, title, onDisplay: onScreen(bounds, virtual) })
        }
      } catch (error) {
        messages.push(error.message)
      }
    }
    if (messages.length) result.message = messages.join(' ')
    return result
  }

  async function poll(requireDisplay) {
    for (let i = 0; i < 10; i++) {
      await wait(300)
      const state = await inspect()
      if (state.running && state.consistent && (!requireDisplay || state.layout.virtual)) return state
    }
    throw failure(503, '尚未确认 TailRemote 和虚拟屏状态，请稍后刷新。')
  }

  // The caller owns the takeover lock until the mirror and saved windows are restored.
  async function prepareLandscape({width, height}, authorize) {
    validate({action: 'prepare', width, height})
    if (width < height) throw failure(400, '需要横屏尺寸。')
    if (busy) throw failure(409, '正在处理其他屏幕操作，请稍后重试。')
    if (pendingDisplay) throw failure(409, '上次创建结果尚未确认，请在 Mac 上检查 TailRemote。')
    busy = true
    let number, cleanupPromise
    async function removeOwned() {
      const state = await inspect()
      if (!state.running || !state.consistent) throw failure(409, '请在 Mac 上检查临时横屏。')
      const screen = state.layout.virtual
      if (!screen || screen.number !== number) return
      if (!state.idle || screen === state.layout.main || screen.width !== width || screen.height !== height)
        throw failure(409, '屏幕状态已变化，已保留虚拟屏，请在 Mac 上检查。')
      await cli('display', 'remove')
      for (let i = 0; i < 10; i++) {
        await wait(200)
        if ((await screens()).virtual?.number !== number) return
      }
      throw failure(503, '未能确认临时横屏已移除。')
    }
    const cleanup = () => cleanupPromise ??= removeOwned()
    try {
      const origin = await desktopOrigin()
      await authorize()
      const before = await inspect()
      if (!before.running || !before.consistent || !before.idle) throw failure(409, '请先关闭其他连接并确认屏幕状态。')
      if (before.layout.virtual) throw failure(409, '已有虚拟屏，请先在 TailRemote 中移除，或使用原始桌面。')
      await authorize()
      pendingDisplay = true
      let state
      try {
        await cli('display', 'add', '--width', String(width), '--height', String(height))
        state = await poll(true)
      } catch {
        // A timed-out add can still complete. Never remove an unidentified screen.
        throw failure(503, '无法确认临时横屏是否创建成功，请在 Mac 上检查 TailRemote 虚拟屏。')
      }
      const screen = state.layout.virtual
      if (!Number.isInteger(screen.number) || screen.number <= 0 || screen.width !== width || screen.height !== height)
        throw failure(409, '未能确认临时横屏尺寸，请在 Mac 上检查虚拟屏。')
      number = screen.number
      return {status: {installed: true, running: true, display: {width, height}, url: origin + '/display/virtual'}, cleanup}
    } finally {
      busy = false
    }
  }

  async function run(body, authorize) {
    validate(body)
    return operate(body, authorize)
  }

  async function openHermes(url, authorize) {
    const match = typeof url === 'string' &&
      /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/(?:#\/[a-zA-Z0-9_-]+\?profile=default)?$/.exec(url)
    if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) {
      throw failure(400, '无效的 Hermes 本机地址。')
    }
    return operate({ action: 'open', app: 'chrome' }, authorize, url)
  }

  async function operate(body, authorize, hermesUrl) {
    if (busy) throw failure(409, '正在处理另一个窗口操作，请稍后重试。')
    if (!installed()) throw failure(503, '需要在 Mac 上安装 TailRemote。')
    busy = true
    try {
      const { action, app, target = 'virtual', id = '0', width, height } = body
      let state = await inspect()
      if (action === 'prepare') {
        if (!state.running) {
          await authorize()
          await cli('start')
          state = await poll(false)
        }
        if (!state.consistent) throw failure(409, '屏幕信息不一致，已停止创建虚拟屏。')
        if (!state.layout.virtual) {
          // "display add" replaces an existing display. Never retry the write.
          if (pendingDisplay) throw failure(409, '上次创建结果尚未确认，请在 Mac 上检查 TailRemote。')
          state = await inspect()
          if (!state.consistent) throw failure(409, '屏幕状态变化，已停止创建虚拟屏。')
          if (!state.layout.virtual) {
            await authorize()
            pendingDisplay = true
            await cli('display', 'add', '--width', String(width), '--height', String(height), '--hidpi')
            await poll(true)
          }
        }
      } else {
        if (!state.consistent || !state.layout.virtual) throw failure(409, '请先准备手机虚拟屏。')
        if (hermesUrl) {
          if (!state.idle) throw failure(409, '请先确认 TailRemote 没有其他连接，再打开 Hermes。')
          const origin = await cli('url')
          if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:7443\/?$/i.test(origin))
            throw failure(503, '未获取到可用的 TailRemote 内网地址。')
        }
        const screen = state.layout[target]
        if (target === 'main' && screen === state.layout.virtual) throw failure(409, '虚拟屏当前是主屏，请先在 Mac 上更改主屏。')
        await authorize()
        const args = [action, id, ...screen.bounds.map(String)]
        if (action === 'move') args.push(...state.layout.virtual.bounds.map(String), target)
        if (hermesUrl) args.push(hermesUrl)
        const actual = (await script(app, ...args)).split('\t').map(Number)
        if (!onScreen(actual, screen) || actual.some((v, i) => Math.abs(v - screen.bounds[i]) > 48)) {
          throw failure(409, '窗口未能铺满目标屏幕，请检查窗口最小尺寸或退出全屏后重试。')
        }
      }
      return await status()
    } finally {
      busy = false
    }
  }
  async function desktopOrigin() {
    if(!installed()) throw failure(503,'需要在 Mac 上安装 TailRemote。')
    const url=await cli('url')
    if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:7443\/?$/i.test(url)) throw failure(503,'无法确认 TailRemote 地址。')
    return url.replace(/\/$/,'')
  }
  return { installed, status, windows, run, openHermes, desktopOrigin, prepareLandscape }
}
