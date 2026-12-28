// Run after npm run build. Both simulated origins are confined to this loopback fixture.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { get } from 'node:http'
import { chromium, devices } from 'playwright'
import { mobileServer } from '../src/http.mjs'
import { inspectTailnet } from '../src/connect-tailnet.mjs'
import { probeEntrance } from '../src/first-connection.mjs'

const host = 'studio.example.ts.net:10443'
const entrance = 'https://' + host + '/'
const self = { BackendState:'Running', Self:{ Online:true, ID:'pc', DNSName:'studio.example.ts.net.', UserID:1 },
  User:{ 1:{ ID:1, LoginName:'demo@example.com' } } }
const serve = { TCP:{ 10443:{ HTTPS:true } }, Web:{ [host]:{ Handlers:{ '/':{ Proxy:'http://127.0.0.1:4327' } } } } }
let state = 'offline', checks = 0
const errors = []
const session = { mode:'phone', host:'Windows', generation:randomUUID(), scope:'s'.repeat(43),
  paired:false, trusted:true, workspace:true, activityRevision:1 }
const row = { id:randomUUID(), title:'第一条会话', project:'手机连接演示', updatedAt:Date.now()/1000 }
const turn = { id:randomUUID(), status:'completed', items:[{ id:randomUUID(), kind:'answer', text:'已在手机打开这条会话。' }] }
const server = mobileServer({}, { windows:true, tailnetHost:host, connectionOptions:{
  environment:async()=>({ runtime:'ready', assistant:'ready' }),
  network:async options=>{
    checks++
    return inspectTailnet({ ...options, read:async args=>args[0]==='status'?
      (state==='offline'?{ BackendState:'Stopped' }:self):serve })
  },
  probe:async (target,proof)=>{
    assert.equal(target,entrance)
    if (state==='tls') return 'tls'
    return probeEntrance(target,proof,(_,options,cb)=>get(origin,{ ...options, headers:{ ...options.headers, Host:host } },cb))
  },
} })
server.listen(0,'127.0.0.1')
await once(server,'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel:'msedge' })
async function fixture(mobile) {
  const page = await browser.newPage({ ...(mobile?devices['Pixel 7']:{viewport:{width:1180,height:820}}),
    deviceScaleFactor:1, serviceWorkers:'block' })
  page.setDefaultTimeout(8000)
  page.on('pageerror',error=>errors.push(error))
  await page.route('**/*',async route=>{
    try {
      const request = route.request()
      const url = new URL(request.url())
      assert.equal(url.origin,mobile?'https://'+host:origin)
      assert.equal(request.method(),'GET')
      if (url.pathname==='/api/first-connection') {
        assert.ok(!mobile)
        return await route.continue()
      }
      if (!url.pathname.startsWith('/api/')) {
        if (!mobile) return await route.continue()
        return await route.fulfill({ response:await page.request.get(origin+url.pathname,{headers:{Host:host}}) })
      }
      const path = url.pathname.replace(/^\/api\/owner/,'')
      if (path.endsWith('/live')) return await route.fulfill({contentType:'application/x-ndjson',body:'{"type":"ready"}\n'})
      const json = {
        '/status':{...session,local:!mobile},
        '/threads':{ threads:[row], activityRevision:1 },
        ['/threads/'+row.id]:{ turns:[turn], requests:[], activeId:null, settings:{}, activityRevision:1 },
        '/models':{models:[]}, '/account':{limits:[]}, '/devices':{devices:[],directConnect:false},
      }[path]
      return json?await route.fulfill({ json }):await route.fulfill({ status:404,json:{} })
    } catch(error) {
      errors.push(error)
      await route.abort()
    }
  })
  return page
}
try {
  const desktop = await fixture(false)
  await desktop.clock.install()
  await desktop.goto(origin+'/#connect')
  const panel = desktop.getByRole('dialog',{name:'连接手机'})
  const qr = panel.getByRole('img',{name:'手机私网入口二维码'})
  const recheck = panel.getByRole('button',{name:'重新检查'})
  await panel.getByText(/电脑未连接私网/).waitFor()
  assert.equal(await qr.count(),0)
  state='ready'
  await recheck.click()
  await qr.waitFor()
  const address = await panel.getByLabel('私网地址').inputValue()
  assert.equal(address,entrance)
  assert.equal(await qr.locator('path').getAttribute('fill'),'black')
  assert.equal(await qr.getAttribute('viewBox'),'-4 -4 57 57')
  if (process.env.CONNECT_SCREENSHOT) await panel.screenshot({path:process.env.CONNECT_SCREENSHOT})
  await desktop.clock.fastForward(61000)
  await panel.getByText(/检查结果已过期/).waitFor()
  assert.equal(await qr.count(),0)
  await recheck.click()
  await qr.waitFor()
  state='tls'
  await recheck.click()
  await panel.getByText(/证书未通过验证/).waitFor()
  assert.equal(await qr.count(),0)
  assert.equal(await panel.getByLabel('私网地址').count(),0)
  await desktop.keyboard.press('Escape')
  await desktop.getByRole('button',{name:'切换平台'}).first().click()
  await desktop.getByRole('button',{name:'连接手机',exact:true}).click()
  await panel.getByText(/证书未通过验证/).waitFor()
  await desktop.close()
  const phone = await fixture(true)
  await phone.goto(address+'#connect')
  await phone.locator('.phone-thread').filter({hasText:row.title}).tap()
  await phone.getByText(turn.items[0].text,{exact:true}).waitFor()
  assert.equal(await phone.locator('.first-connection').count(),0)
  assert.equal(checks,5)
  assert.deepEqual(errors,[])
  console.log('first connection smoke passed')
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
  for (const error of errors) console.error(error)
}
