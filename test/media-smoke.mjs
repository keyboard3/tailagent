// Serve the production browser bundle with an isolated same-origin transcript.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { chromium, devices } from 'playwright'
import { mobileServer } from '../src/http.mjs'

const id = randomUUID()
const key = 'm'.repeat(32)
const url = '/api/threads/' + id + '/images/' + key
const fence = (body) => ['```mermaid', body, '```'].join('\n')
const userText = '[用户链接](https://example.org/user)'
const patch = '--- a/旧文件\n+++ b/新文件\n@@ -8 +12 @@\n-old\n+<img src=x>\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+new\n'
const body = [
  '```diff\n' + patch + '```',
  '```patch\nplain text\n```',
  '[官网](https://example.org/path?q=1&x=2) [本地源码](/Users/sample/src/App.vue#L12)',
  '![远端图](https://outside.invalid/photo.jpg) [拒绝](javascript:alert(1))',
  fence('flowchart TD\nA["手机<br/>浏览器"] -->|"内部消息"| B[桌面]\n  style B fill:#fff3cd,stroke:#d69e00,stroke-width:2px,color:#123456,font-size:90px\nstyle A opacity:0'),
  fence('sequenceDiagram\niframe->>统一调度器: 申请指定任务的调度许可\n统一调度器->>执行器: 允许执行或等待\n执行器-->>iframe: 返回结果'),
  fence('flowchart TD\nA --> ['),
  fence('flowchart TD\nA --> B; style B fill:url(https://outside.invalid/image)'),
  fence('graph LR\nA --> B; style B fill:red; click B callback'),
  fence('graph TD\nA --> B\nstyle A fill:javascript:alert(1)'),
  '```js\nconst untouched = true\nif (a < b && b > 0) {\n  run()\n}\n```',
  '行内 `code`',
  '    echo hello'
].join('\n\n')
const diagramSpacing = Array.from({length:45}, (_, index) => `图表之间的正文第 ${index + 1} 段。`).join('\n\n')
const longBody = Array.from({length:8}, (_, index) =>
  fence(`flowchart TD\nA[起点] --> B[长消息图表 ${index + 1}]`)
).join('\n\n' + diagramSpacing + '\n\n') + '\n\n' + diagramSpacing
const items = [
  { id:'1', kind:'user', text:userText, images:[{url,alt:'截图'}] },
  { id:'long-diagrams', kind:'answer', text:longBody },
  { id:'2', kind:'answer', text:body },
  { id:'3', kind:'answer', text:'', images:[{url,alt:'生成的图片'}, {url:'https://outside.invalid/evil',alt:'拒绝'}] }
]
items.push({kind:'answer',automation:true,id:'notice',text:'**待确认** · 有一条反馈需要处理'})
const server = mobileServer({
  projects:async()=>({projects:[]}),
  replies:async()=>({now:Date.now(),replies:[]}),
  list:async()=>({threads:[{id,title:'图表测试',project:'测试',updatedAt:1}],nextCursor:null}),
  image:async(target, token)=>{
    assert.equal(target,id)
    assert.equal(token,key)
    return {mime:'image/png',bytes:await readFile('web/public/icon-180.png')}
  },
  history:async(_,cursor)=>({turns:[{id:cursor?'turn':'quiet',status:'completed',items:cursor?items:[]}],
    writable:false,reason:'',nextCursor:cursor?null:'older'})
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try {
  browser=await chromium.launch({channel:'chrome'})
  const page=await browser.newPage({...devices['Pixel 7'],deviceScaleFactor:1})
  const origin='http://127.0.0.1:'+server.address().port
  const issues=[]
  page.on('pageerror',err=>issues.push(err.message))
  page.on('console',m=>{if(m.type()==='error') console.log(m.text().slice(0,200))})
  await page.route('**/*',route=>{
    if(route.request().url()===origin+'/api/shared/status')return route.fulfill({json:{available:false}})
    if(route.request().url()===origin+'/api/owner/status')
      return route.fulfill({json:{mode:'desktop',host:'Mac',local:true,generation:id}})
    if(new URL(route.request().url()).origin===origin)return route.continue()
    issues.push('external request')
    return route.abort()
  })
  page.setDefaultTimeout(9000)
  await page.goto(origin)
  await page.locator('.thread-button').click()
  const notice=page.locator('.automation-message[data-answer-id="notice"]')
  await notice.locator('strong').waitFor({state:'attached'})
  assert.match(await notice.innerText(),/自动化提醒/)
  assert.doesNotMatch(await notice.innerText(),/最终回复|heartbeat/)
  const longDiagrams=page.locator('[data-answer-id="long-diagrams"] .mermaid-diagram')
  assert.equal(await longDiagrams.count(),8)
  const lastDiagram=longDiagrams.last()
  const lastPreview=lastDiagram.locator('.mermaid-preview svg')
  await longDiagrams.first().scrollIntoViewIfNeeded()
  await longDiagrams.first().locator('.mermaid-preview svg').waitFor()
  assert.equal(await lastPreview.count(),0)
  await lastDiagram.scrollIntoViewIfNeeded()
  await lastPreview.waitFor()
  assert.match(await lastPreview.textContent(),/长消息图表 8/)
  const answer=page.locator('[data-answer-id="2"]')
  const diagrams=answer.locator('.mermaid-diagram')
  for (let index=0; index<6; index++) {
    const diagram=diagrams.nth(index)
    await diagram.scrollIntoViewIfNeeded()
    await diagram.locator(index<2?'.mermaid-preview svg':'.mermaid-error').waitFor()
  }
  assert.equal(await answer.locator('.mermaid-preview svg').count(),2)
  assert.equal(await page.locator('.mermaid-preview a,.mermaid-preview foreignObject,.mermaid-preview script,.markdown img,.markdown a[href^="javascript:"]').count(),0)
  const styled = answer.locator('.mermaid-preview').first()
  assert.match(await styled.textContent(),/手机/)
  assert.equal(await styled.locator('rect[fill="#fff3cd"][stroke="#d69e00"][stroke-width="2px"]').count(),1)
  assert.equal(await styled.locator('text[fill="#123456"]').textContent(),'桌面')
  assert.equal(await styled.locator('[opacity="0"],[font-size="90px"],[style]').count(),0)
  assert.equal(await answer.locator('.mermaid-source[open]').count(),4)
  assert.equal(await answer.locator('.mermaid-error').count(),4)
  assert.equal(await answer.locator('.mermaid-error').filter({hasText:'外部资源'}).count(),3)
  assert.equal(await page.getByRole('link',{name:'官网'}).getAttribute('href'),'https://example.org/path?q=1&x=2')
  assert.equal(await page.getByRole('link',{name:'用户链接'}).count(),1)
  assert.equal(await page.locator('.markdown code').filter({hasText:'untouched'}).count(),1)
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async text=>{if(window.denyCopy)throw Error('denied');window.copied=text}
  }}))
  assert.equal(await answer.locator('.copy-code').count(),8)
  const diff=page.locator('.diff-view').first()
  assert.equal(await diff.locator('.diff-file').count(),2)
  assert.equal(await diff.locator('bdi').first().textContent(),'旧文件 → 新文件')
  assert.equal(await diff.locator('[data-kind=del] span').first().textContent(),'8')
  assert.equal(await diff.locator('[data-kind=add]').first().locator('span').last().textContent(),'12')
  assert.equal(await diff.locator('img').count(),0)
  assert.equal(await page.locator('.diff-raw').textContent(),'plain text\n')
  await diff.getByText('复制原文').tap()
  assert.equal(await page.evaluate(()=>window.copied),patch)
  await diff.getByLabel('全屏查看差异').tap()
  const expanded=page.locator('.diff-dialog[open]')
  await expanded.locator('.diff-file > button').first().tap()
  assert.equal(await expanded.locator('.patch').count(),1)
  await expanded.getByLabel('关闭全屏').tap()
  await expanded.waitFor({state:'hidden'})
  const js=page.locator('.code-block:has(code.language-js)')
  await js.screenshot({path:'.tmp/copy-code.png'})
  await js.getByRole('button',{name:'复制代码'}).tap()
  assert.equal(await page.evaluate(()=>window.copied),'const untouched = true\nif (a < b && b > 0) {\n  run()\n}\n')
  await js.getByText('已复制').waitFor()
  await answer.locator('.mermaid-source[open] .copy-code').first().tap()
  assert.equal(await page.evaluate(()=>window.copied),'flowchart TD\nA --> [\n')
  await page.evaluate(()=>{window.denyCopy=true})
  await answer.locator('.copy-code').last().tap()
  assert.equal(await page.evaluate(()=>window.getSelection().getRangeAt(0).toString()),'echo hello\n')
  await page.locator('.markdown-local-toggle').click()
  await page.getByText('/Users/sample/src/App.vue#L12',{exact:true}).first().waitFor()
  const pictures=page.locator('.chat-thumbnail')
  const cdp=await page.context().newCDPSession(page)
  async function gestures(surface) {
    const {x,y,width,height}=await surface.boundingBox()
    const cx=Math.round(x+width/2), cy=Math.round(y+height/2)
    const touch=(type,...offsets)=>cdp.send('Input.dispatchTouchEvent',{
      type,touchPoints:offsets.map((dx,id)=>({id,x:cx+dx,y:cy}))
    })
    const content=surface.locator(':scope > :first-child')
    const initial=(await content.boundingBox()).width
    await touch('touchStart',-22,22)
    await touch('touchMove',-65,65)
    await touch('touchEnd')
    assert.ok((await content.boundingBox()).width>initial*2)
    const left=await surface.evaluate(el=>el.scrollLeft)
    await touch('touchStart',50)
    await touch('touchMove',-50)
    await touch('touchEnd')
    assert.ok(await surface.evaluate((el,before)=>el.scrollLeft>before,left))
    await page.touchscreen.tap(cx,cy)
    await page.touchscreen.tap(cx,cy)
    assert.ok(Math.abs((await content.boundingBox()).width-initial)<2)
  }
  assert.equal(await pictures.count(),2)
  await pictures.last().tap()
  await page.locator('.picture-preview[open] img').waitFor()
  await page.waitForFunction(()=>document.querySelector('.picture-preview[open] img')?.naturalWidth===180)
  await gestures(page.locator('.picture-preview[open] .picture-scroll'))
  await page.getByRole('button',{name:'查看原尺寸'}).tap()
  await page.locator('.picture-scroll.original').waitFor()
  await page.getByRole('button',{name:'关闭图片'}).tap()
  for (const width of [320,390,740]) {
    await page.setViewportSize({width,height:760})
    const chart=diagrams.nth(1).locator('.mermaid-preview')
    await chart.scrollIntoViewIfNeeded()
    assert.ok(await chart.evaluate(el=>{
      const svg=el.querySelector('svg'), rect=svg.getBoundingClientRect()
      const box=svg.viewBox.baseVal
      return el.scrollWidth<=el.clientWidth+1 && rect.right<=innerWidth && rect.left>=0 &&
        box.width>0 && Math.abs(rect.height-rect.width*box.height/box.width)<2
    }))
    await chart.tap()
    const viewer=page.getByRole('dialog',{name:'图表预览'})
    await viewer.waitFor()
    assert.ok(await viewer.locator('.diagram-scroll').evaluate(el=>el.scrollWidth>el.clientWidth))
    await viewer.getByLabel('适合屏幕').tap()
    if(width===390) await gestures(viewer.locator('.diagram-scroll'))
    assert.ok(await viewer.locator('.diagram-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth))
    await viewer.getByLabel('放大图表').tap()
    await viewer.getByLabel('关闭图表').tap()
    await viewer.waitFor({state:'hidden'})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('.timeline').scrollWidth<=innerWidth))
    if(width===390)await page.screenshot({path:'.tmp/media-smoke.png'})
  }
  assert.deepEqual(issues,[])
  console.log('media smoke passed')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
