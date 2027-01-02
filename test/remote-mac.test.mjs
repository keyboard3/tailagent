import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { createRemoteMac, remoteExecutable } from '../src/remote-mac.mjs'

const main = { name: 'Main', width: 1600, height: 1200, bounds: [0, 30, 1600, 1200] }
const phone = { name: 'TailRemote Display', width: 640, height: 1312, bounds: [-640, -112, 0, 1200] }
const url = 'https://example.tail123.ts.net:7443'
const prepare = { action: 'prepare', width: 540, height: 960 }
const move = { action: 'move', app: 'chrome', id: '42', target: 'main' }
const open = { action: 'open', app: 'terminal' }
const allow = async () => {}

function fixture(options = {}) {
  const events = []
  let hasScreen = options.hasScreen ?? true
  let running = options.running ?? true
  let inspections = 0
  const command = async (file, args) => {
    const [op] = args
    if (file.endsWith('osascript')) {
      if (op === '-l') return JSON.stringify(hasScreen ? [main, phone] : [main])
      const verb = args[2]
      if (verb === 'list') {
        if (args[1].includes('application "Finder"')) throw new Error('-1743')
        return args[1].includes('application "Terminal"') ? '' : '42\t-640\t-112\t0\t1200\tHello\tthere'
      }
      events.push([verb, args[3], ...args.slice(4)])
      options.onScript?.(args[1])
      return (options.actual ?? args.slice(4,8)).join('\t')
    }
    if (op === 'status') {
      if (++inspections === options.appearAt) hasScreen = true
      if (!running) return 'Status: Not running'
      return options.status ?? 'Status:   Ready\nDisplays:\n  - Main (1600x1200, 60Hz, primary)\n' +
        (hasScreen ? '  - TailRemote Display (640x1312, 1280x2624 px, 60Hz, virtual)\n' : '') + 'Sessions: '+(options.sessions??'none')+'\n'
    }
    if (op === 'url') return options.url ?? url
    events.push(args)
    if (op === 'start') running = true
    if (op === 'display' && !options.timeout) hasScreen = true
    return ''
  }
  const api = createRemoteMac({ installed: () => true, executable: async () => "fixture", command, wait: allow })
  return { ...api, events, authorize: async () => { events.push('authorized') } }
}

const hermes = 'http://127.0.0.1:8642/'

test('Hermes opens a new Chrome window with the URL passed only via argv', async () => {
  for (const address of [hermes, hermes + '#/session_12-ab?profile=default']) {
    const api = fixture({ onScript: source => {
      assert.match(source, /tell application "Google Chrome"/)
      assert.match(source, /make new window/)
      assert.match(source, /set URL of active tab of w to item 7 of argv/)
      assert.equal(source.includes(address), false)
    } })
    assert.deepEqual(await api.openHermes(address, api.authorize), await api.status())
    assert.deepEqual(api.events, ['authorized', ['open', '0', ...phone.bounds.map(String), address]])
  }
})

test('only openHermes accepts strictly scoped local URLs', async () => {
  await assert.rejects(fixture({sessions:'active'}).openHermes(hermes, allow), { status: 409 })
  await assert.rejects(fixture({url:'invalid'}).openHermes(hermes, allow), { status: 503 })
  const api = fixture()
  for (const address of [null, hermes.replace('http:', 'https:'), hermes.replace('127.0.0.1', 'localhost'),
    hermes.replace('8642', '1023'), hermes.replace('8642', '65536'), hermes + '?query',
    hermes + '#/../x?profile=default', hermes + '#/x?profile=other', hermes + '\n']) {
    await assert.rejects(api.openHermes(address, api.authorize), { status: 400 })
  }
  await assert.rejects(api.run({ action: 'open', app: 'chrome', url: hermes }, api.authorize), { status: 400 })
  assert.deepEqual(api.events, [])
})

test('Hermes shares the window lock, authorization and display checks', async () => {
  const api = fixture()
  await assert.rejects(api.openHermes(hermes, async () => {
    await assert.rejects(api.run(open, allow), { status: 409 })
    throw new Error('denied')
  }), /denied/)
  assert.deepEqual(api.events, [])
  await assert.rejects(fixture({ hasScreen: false }).openHermes(hermes, allow), { status: 409 })
  await assert.rejects(fixture({ actual: main.bounds }).openHermes(hermes, allow), { status: 409 })
})

test('prepare reuses existing geometry and accepts only a TailRemote HTTPS tailnet URL', async () => {
  const api = fixture()
  assert.deepEqual(await api.run(prepare, api.authorize), {
    installed: true, running: true, url: url + '/display/virtual', display: { width: 640, height: 1312 }
  })
  assert.deepEqual(api.events, [])
  assert.equal((await fixture({ url: url + '/redirect' }).status()).url, undefined)
})

test('prepare authorizes each write and never replaces a screen seen on recheck', async () => {
  const api = fixture({ running: false, hasScreen: false })
  await api.run(prepare, api.authorize)
  assert.deepEqual(api.events, ['authorized', ['start'], 'authorized',
    ['display', 'add', '--width', '540', '--height', '960', '--hidpi']])
  const race = fixture({ hasScreen: false, appearAt: 2 })
  await race.run(prepare, race.authorize)
  assert.deepEqual(race.events, [])
})

test('a display write with an unconfirmed outcome cannot be retried blindly', async () => {
  const api = fixture({ hasScreen: false, timeout: true })
  await assert.rejects(api.run(prepare, allow), { status: 503 })
  await assert.rejects(api.run(prepare, allow), { status: 409 })
  assert.equal(api.events.length, 1)
})

test('unknown or conflicting screen evidence blocks creation', async () => {
  for (const status of ['Status: Ready', 'Status: Ready\nDisplays:\n  - Main (1600x1200, primary)', 'unknown']) {
    const api = fixture({ status })
    await assert.rejects(api.run(prepare, api.authorize), error => error.status >= 400)
    assert.deepEqual(api.events, [])
  }
})

test('only fixed actions, positive decimal window ids and integer dimensions are allowed', async () => {
  const api = fixture()
  for (const body of [null, { ...prepare, width: 1 }, { ...prepare, height: '900' },
    { ...open, command: 'pwd' }, { ...open, url }, { ...open, app: 'constructor' },
    { ...move, id: '1 or 2' }, { ...move, target: 'x' }]) {
    await assert.rejects(api.run(body, api.authorize), { status: 400 })
  }
  assert.deepEqual(api.events, [])
})

test('listing keeps successful results and reports automation denial separately', async () => {
  const result = await fixture().windows()
  assert.deepEqual(result.windows, [{ app: 'chrome', id: '42', title: 'Hello there', onDisplay: true }])
  assert.match(result.message, /自动化.*Finder/)
})

test('open and move pass dynamic bounds as argv and verify returned position', async () => {
  const api = fixture()
  await api.run(open, api.authorize)
  await api.run(move, api.authorize)
  assert.deepEqual(api.events, ['authorized', ['open', '0', ...phone.bounds.map(String)],
    'authorized', ['move', '42', ...main.bounds.map(String), ...phone.bounds.map(String), 'main']])
  await assert.rejects(fixture({ actual: main.bounds }).run(open, allow), { status: 409 })
})

test('concurrent actions and revocation cannot start additional writes', async () => {
  const api = fixture({ running: false, hasScreen: false })
  let calls = 0
  const first = api.run(prepare, async () => {
    if (++calls === 2) throw Object.assign(new Error('revoked'), { status: 403 })
  })
  await assert.rejects(api.run(open, allow), { status: 409 })
  await assert.rejects(first, { status: 403 })
  assert.deepEqual(api.events, [['start']])
})


test('the workspace follows the local host without choosing between stopped or conflicting editions', async () => {
  const original = '/Applications/TailRemote.app/Contents/MacOS/TailRemote'
  const custom = homedir() + '/Applications/TailRemote Landscape.app/Contents/MacOS/TailRemote'
  const choose = running => remoteExecutable(async (file, args) => {
    assert.equal(file, '/bin/ps')
    assert.deepEqual(args, ['-x', '-o', 'comm='])
    return running.join('\n')
  }, () => true)
  for (const file of [original, custom]) {
    assert.equal(await remoteExecutable(assert.fail, path => path === file), file)
    assert.equal(await choose(['/bin/zsh', file]), file)
  }
  await assert.rejects(choose([original, custom]), {status: 409})
  await assert.rejects(choose([]), {status: 409})
  await assert.rejects(choose(['/tmp' + custom]), {status: 409})
})

test('adaptive landscape owns only its temporary display and cleans up once', async () => {
  let screen, sessions = 'none'
  const writes = []
  const mac = createRemoteMac({installed: () => true, executable: async () => 'fixture', wait: allow,
    command: async (file, args) => {
      if (file.endsWith('osascript')) return JSON.stringify(screen ? [main,screen] : [main])
      if (args[0] === 'url') return url
      if (args[0] === 'status') return 'Status: Ready\nDisplays:\n  - Main (1600x1200, 60Hz, primary)\n' +
        (screen ? '  - TailRemote Display (1842x900, 60Hz, virtual)\n' : '') + 'Sessions: ' + sessions
      writes.push(args)
      screen = args[1] === 'add' ? {...phone, number: 8, width: 1842, height: 900} : undefined
    }})
  const size = {width:1842,height:900}
  await assert.rejects(mac.prepareLandscape({width:900,height:1842},allow),{status:400})
  await assert.rejects(mac.prepareLandscape(size,async()=>{throw Error('denied')}),/denied/)
  sessions = 'active'
  await assert.rejects(mac.prepareLandscape(size,allow),{status:409})
  sessions = 'none'
  const first = await mac.prepareLandscape(size,allow)
  assert.deepEqual(first.status.display,size)
  assert.equal(first.status.url,url+'/display/virtual')
  await assert.rejects(mac.prepareLandscape(size,allow),{status:409})
  screen.number = 9
  await first.cleanup()
  assert.deepEqual(writes,[['display','add','--width','1842','--height','900']])
  screen = undefined
  const second = await mac.prepareLandscape(size,allow)
  await Promise.all([second.cleanup(),second.cleanup()])
  assert.deepEqual(writes.slice(1),[writes[0],['display','remove']])
  assert.equal(screen,undefined)
})
