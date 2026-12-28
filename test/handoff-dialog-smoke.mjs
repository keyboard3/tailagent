// Run after npm run build. Every request is fulfilled from dist or synthetic status.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const html=await readFile('dist/index.html','utf8')
const browser=await chromium.launch({channel:'chrome'})
const origin='http://127.0.0.1:8421'
const generation='00000000-0000-4000-8000-000000000001'
const lastCompletedAt=Date.UTC(2026,2,1,12,30)
const blockers=[
  {kind:'task',title:'整理周报',elapsedSeconds:3661},
  {kind:'automation',title:'每日同步'},
  {kind:'app',app:'编辑器',pid:123,locks:5,completed:3,running:1,unknown:1,lastCompletedAt},
  {kind:'unknown',pid:456,locks:1},
  {kind:'task',title:'<b>'+'A'.repeat(180)+'</b>'}
]

async function check(host){
  const page=await browser.newPage({
    viewport:{width:320,height:568},isMobile:true,hasTouch:true,
    colorScheme:host==='Windows'?'dark':'light',serviceWorkers:'block'
  })
  page.setDefaultTimeout(9000)
  const errors=[],writes=[]
  page.on('pageerror',error=>errors.push(error.message))
  const status={
    generation,host,mode:'waiting',automatic:true,phase:host==='Mac'?'busy':'failed',local:true,paired:true,
    trusted:false,changing:false,cancellable:true,message:'等待电脑确认空闲',
    blockers:host==='Mac'?blockers:undefined
  }
  await page.route('**/*',async route=>{
    const request=route.request()
    const url=new URL(request.url())
    if(url.origin!==origin)return route.abort()
    const path=url.pathname
    if(request.method()==='POST'){
      writes.push([path,request.postDataJSON(),request.headers()['x-owner-generation']])
      if(path==='/api/owner/take'){
        status.phase='busy'
        return route.fulfill({json:{waiting:true}})
      }
      if(path==='/api/owner/recheck'){
        status.phase='checking'
        status.message='正在核对电脑状态'
        return route.fulfill({json:{}})
      }
      if(path==='/api/owner/cancel'){
        status.automatic=false
        status.mode='desktop'
        return route.fulfill({json:{}})
      }
      return route.abort()
    }
    if(path==='/api/owner/status')return route.fulfill({json:status})
    if(path.startsWith('/api/'))return route.fulfill({status:404,json:{}})
    if(path==='/'){
      const body=host==='Windows'?html.replace('<html ','<html data-windows '):html
      return route.fulfill({contentType:'text/html',body})
    }
    return route.fulfill({path:join('dist',path)})
  })
  try{
    await page.goto(origin)
    const dialog=page.getByRole('dialog')
    const button=name=>dialog.getByRole('button',{name,exact:true})
    if(host==='Windows')await page.getByRole('button',{name:'重试接管'}).tap()
    await page.getByRole('dialog',{name:'接管暂时受阻'}).waitFor()
    assert.match(await dialog.innerText(),/等待电脑确认空闲/)
    if(host==='Mac'){
      const text=await dialog.innerText()
      for(const detail of [
        '整理周报','1 小时 1 分钟 1 秒','每日同步','编辑器','PID 123','5 个锁','1 个运行中',
        '3 个已完成','1 个状态未知','手动退出','未知进程','PID 456','任务管理器','<b>'
      ])assert.ok(text.includes(detail),detail)
      const date=await page.evaluate(ms=>new Date(ms).toLocaleString(),lastCompletedAt)
      assert.ok(text.includes(date))
      assert.equal(await dialog.locator('b').count(),0)
    }else{
      assert.equal(await dialog.getByRole('list').count(),0)
    }
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().bottom<=innerHeight))
    assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)))
    await button('继续等待').tap()
    await dialog.waitFor({state:'hidden'})
    status.phase='checking'
    status.message='自动检查中'
    await page.locator('main').getByText('自动检查中',{exact:true}).waitFor()
    status.phase='busy'
    status.message='仍在等待'
    await page.locator('main').getByText('仍在等待',{exact:true}).waitFor()
    assert.equal(await dialog.count(),0)
    const take=['/api/owner/take',{generation,automatic:true},generation]
    const expected=host==='Windows'?[take]:[]
    assert.deepEqual(writes,expected)
    await page.getByRole('button',{name:'查看等待原因'}).tap()
    await button('重新检测').tap()
    await dialog.getByText('正在核对电脑状态',{exact:true}).waitFor()
    assert.equal(await button('重新检测').isDisabled(),true)
    assert.equal(await dialog.getByRole('list').count(),0)
    status.phase='busy'
    status.message='检测后仍在等待'
    await dialog.getByText('检测后仍在等待',{exact:true}).waitFor()
    if(host==='Mac'){
      status.phase='quitting'
      status.cancellable=false
      status.message='正在等待桌面退出并核对会话写锁。'
      await dialog.waitFor({state:'hidden'})
      await page.getByText(status.message,{exact:true}).waitFor()
      assert.match(await page.locator('li[aria-current="step"]').innerText(),/正常退出桌面/)
      assert.equal(await page.getByRole('button',{name:'取消等待'}).count(),0)
      status.phase='starting'
      status.message='正在启动 Web 工作区'
      await dialog.waitFor({state:'hidden'})
      await page.getByText('正在启动 Web 工作区',{exact:true}).waitFor()
    }else{
      await button('取消接管').tap()
      await dialog.waitFor({state:'hidden'})
    }
    expected.push(['/api/owner/recheck',{generation},generation])
    if(host==='Windows')expected.push(['/api/owner/cancel',{generation},generation])
    assert.deepEqual(writes,expected)
    assert.deepEqual(errors,[])
    console.log('PASS handoff dialog',host)
  }finally{
    await page.close()
  }
}

try{
  for(const host of ['Mac','Windows'])await check(host)
}finally{
  await browser.close()
}
