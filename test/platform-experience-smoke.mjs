// Build both clients first. Every request is fulfilled locally, including sends.
// AGENT_MANAGEMENT_SMOKE=1 runs only management cases. AGENT_MANAGEMENT_SCREENSHOTS=1 saves the main desktop themes.
// HERMES_P0_SMOKE=1 runs the Hermes connection and pending-request cases.
// HERMES_P2_SMOKE=1 runs Hermes search, paged history and recovery in isolated browser contexts.
// HERMES_P2B_SMOKE=1 runs Hermes directory selection and model changes on both clients and themes.
// HERMES_P2C_SMOKE=1 runs confirmed Hermes gateway supplements on both clients and themes.
// HERMES_INSPECTION_SMOKE=1 tests Hermes usage, children and mocked browser notifications.
// HERMES_PROVIDER_SMOKE=1 runs synthetic Hermes provider management on both clients.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium,devices} from 'playwright'
import {createWebAssets} from '../src/web-assets.mjs'


const scope='s'.repeat(43)
const epoch='fixture-epoch'
const root={key:'r'.repeat(43),name:'work',root:true}
const secondRoot={...root,key:'t'.repeat(43)}
const folder={key:'f'.repeat(43),name:'已有目录',root:false}
const added={key:'a'.repeat(43),name:folder.name}
const info={model:'demo-model',provider:'demo-provider',totalTokens:12345,contextUsed:0,contextSize:64000}
const modelOptions=[
  {value:'["provider","flash"]',label:'DeepSeek Flash'},
  {value:'["provider","pro"]',label:'DeepSeek Pro'},
]
const hermesModels=[
  {value:'demo/flash',group:'demo',label:'flash'},
  {value:'demo/pro',group:'demo',label:'pro'}
]
const draft='第一行\n第二行\n第三行'
const code='const value = "<demo>"'
const answer=['模拟回复完成','','~~~js',code,'~~~','','- **D1（推荐）**：保留图片。','- **D2**：到期删除。'].join('\n')

async function closeSettings(page,mobile){
  const close=page.locator('dialog.ws-settings[open]').getByRole('button',{name:mobile?'返回':'关闭设置',exact:true})
  await close.click()
  if(mobile)await close.click()
}

async function checkComposer(page,mobile){
  const input=page.getByLabel('平台消息',{exact:true})
  const send=page.getByRole('button',{name:'发送',exact:true})
  const attach=page.getByRole('button',{name:'添加附件',exact:true})
  await input.waitFor()
  await page.locator('.attachment-toggle:enabled').waitFor()
  assert.ok(await attach.isEnabled())
  assert.ok(await send.isDisabled())
  const composer=page.locator('.external-main footer form')
  const quick=page.locator('.phone-header').getByRole('button',{name:'快速切换会话',exact:true})
  await quick.waitFor()
  assert.ok(await quick.isEnabled())
  assert.equal(await page.locator('.external-side').getByRole('button',{name:'快速切换会话',exact:true}).count(),0)
  const frame=await composer.evaluate(form=>{
    const style=getComputedStyle(form)
    return {border:style.borderTopStyle,width:parseFloat(style.borderTopWidth),
      radius:parseFloat(style.borderTopLeftRadius),color:style.borderTopColor}
  })
  assert.equal(frame.border,'solid')
  assert.ok(frame.width>0&&frame.radius>0&&frame.color!=='rgba(0, 0, 0, 0)',JSON.stringify(frame))
  const size=()=>composer.evaluate(form=>{
    const rect=selector=>{
      const {left,right,top,bottom,height}=form.querySelector(selector).getBoundingClientRect()
      return {left,right,top,bottom,height,center:(top+bottom)/2}
    }
    return {form:form.getBoundingClientRect().height,input:rect('textarea'),
      plus:rect('.attachment-toggle'),send:rect('button[type=submit]')}
  })
  await input.fill('单行消息')
  assert.ok(await send.isEnabled())
  const one=await size()
  assert.ok(one.input.height>=38&&one.input.height<=58,JSON.stringify(one))
  assert.ok(one.form<=115,JSON.stringify(one))
  const checkToolbar=({input,plus,send})=>{
    assert.ok(send.top>=input.bottom)
    assert.ok(Math.abs(send.right-input.right)<=4)
    if (page.viewportSize().width <= 700) {
      assert.ok(plus.right <= input.left && Math.abs(plus.center-input.center)<=5, JSON.stringify({input,plus,send}))
    } else {
      assert.ok(plus.top>=input.bottom && Math.abs(plus.center-send.center)<=5)
    }
  }
  checkToolbar(one)
  await input.fill(draft)
  const multi=await size()
  assert.ok(multi.input.height>=one.input.height+30&&multi.form>one.form,JSON.stringify(multi))
  checkToolbar(multi)
  assert.ok(await send.isEnabled())
  await input.fill('单行消息')
  assert.ok(Math.abs((await size()).input.height-one.input.height)<=2)
  await input.fill(draft)
  await send.click()
  await page.getByText('模拟回复完成',{exact:true}).waitFor()
  await page.getByRole('button',{name:'复制回答',exact:true}).click()
  assert.equal(await page.evaluate(()=>window.copiedText),answer)
  await page.getByRole('button',{name:'复制代码',exact:true}).click()
  assert.equal(await page.evaluate(()=>window.copiedText.trimEnd()),code)
  assert.equal(await input.inputValue(),'')
  assert.ok(await send.isDisabled())
}

async function checkManagement(page,{companion,mobile,home,onlyCodex,requests,discovery,ensured}){
  const button=name=>page.getByRole('button',{name,exact:true})
  const heading=page.getByRole('heading',{name:'智能体管理',exact:true,level:1})
  const entry=button('智能体管理')
  const dialog=page.getByRole('dialog',{name:'智能体管理',exact:true})
  const back=dialog.getByRole('button',{name:'返回会话',exact:true}).first()
  const agent=name=>page.locator('[data-agent="'+name+'"]')
  const mutations=()=>requests.filter(request=>request.method!=='GET')
  const checkDialog=async()=>{
    await heading.waitFor()
    const bounds=await dialog.boundingBox()
    const {width,height}=page.viewportSize()
    assert.deepEqual(bounds,{x:0,y:0,width,height})
    if(mobile){
      await page.setViewportSize({width:320,height})
      const overflow=await dialog.evaluate(el=>[el,document.documentElement].map(node=>node.scrollWidth-node.clientWidth))
      assert.deepEqual(overflow,[0,0])
      await page.setViewportSize({width,height})
    }
  }
  const rescan=async()=>{
    const response=page.waitForResponse(res=>res.url().endsWith('/platforms'))
    await button('重新检测').click()
    assert.equal((await response).request().method(),'GET')
    await button('重新检测').waitFor()
  }
  const missing=async name=>{
    const row=agent(name)
    const disclosure=page.locator('.agent-management details.missing')
    const summary=disclosure.locator('summary')
    await summary.waitFor()
    assert.equal(await row.isVisible(),false)
    assert.equal(await disclosure.evaluate(el=>el.open),false)
    assert.equal(Number(await summary.locator('span').innerText()),await disclosure.locator('[data-agent]').count())
    await summary.focus()
    await page.keyboard.press('Enter')
    await row.getByText('未检测到',{exact:true}).waitFor()
    assert.equal(await row.getByRole('button',{name:/打开/}).count(),0)
    await summary.click()
    await row.waitFor({state:'hidden'})
    await page.locator('.agent-management').evaluate(el=>{el.scrollTop=0})
  }
  if(home){
    if(mobile&&page.url().endsWith('/')){
      const chooser=page.getByRole('heading',{name:'选择平台'})
      await chooser.waitFor()
      await button('Hermes').waitFor()
      assert.equal(await heading.count(),0)
      await entry.click()
      await checkDialog()
      await missing('antigravity')
      await rescan()
      await button('返回列表').click()
      await heading.waitFor({state:'hidden'})
      await chooser.waitFor()
      await entry.click()
      await checkDialog()
      await page.goBack()
      await heading.waitFor({state:'hidden'})
      await chooser.waitFor()
      // The original mobile chooser auto-connects once. Management never repeats it.
      assert.deepEqual(ensured.slice().sort(),discovery.installed.slice().sort())
      assert.deepEqual(mutations().map(request=>request.action),['ensure','ensure'])
      return
    }
    await heading.waitFor()
    await missing('antigravity')
    assert.equal(await button('返回会话').count(),0)
    assert.deepEqual(mutations(),[])
    assert.deepEqual(ensured,[])
    discovery.failed=true
    await rescan()
    await page.getByRole('alert').filter({hasText:'本机检测失败'}).waitFor()
    assert.ok(await agent('codex').getByRole('button',{name:'打开',exact:true}).isEnabled())
    discovery.failed=false
    await rescan()
    const row=agent('deepseek')
    discovery.connectError=503
    await row.getByRole('button',{name:'打开',exact:true}).click()
    await row.getByText('连接失败',{exact:true}).waitFor()
    discovery.connectError=0
    await row.getByRole('button',{name:'打开重试',exact:true}).click()
    await button('切换平台').waitFor()
    assert.deepEqual(mutations().map(request=>request.action),['connect','connect'])
    return
  }
  const trigger=button('切换平台')
  const open=async()=>{
    if(mobile&&await button('会话列表').isVisible())await button('会话列表').click()
    await trigger.click()
    if(!discovery.installed.includes('antigravity'))assert.equal(await button('Antigravity CLI').count(),0)
    if(mobile&&onlyCodex&&process.env.AGENT_MANAGEMENT_SCREENSHOTS==='1'){
      await entry.waitFor()
      await page.screenshot({path:'.tmp/p1-mobile-entry.png',scale:'css',animations:'disabled'})
    }
    await entry.click()
    await checkDialog()
  }
  if(onlyCodex){
    await open()
    await missing('hermes')
    await missing('deepseek')
    await back.click()
    await trigger.waitFor()
    assert.deepEqual(mutations(),[])
    return
  }
  const input=page.getByLabel('平台消息',{exact:true})
  const attachment=button('移除 draft.txt')
  const conversation=page.getByRole('complementary',{name:'会话导航'}).getByRole('button',{name:'返回会话',exact:true})
  const resumeConversation=async()=>{
    await input.or(conversation).first().waitFor()
    if(await conversation.isVisible())await conversation.click()
  }
  if(mobile)await resumeConversation()
  await input.fill(draft)
  await page.getByLabel('附件文件',{exact:true}).setInputFiles({
    name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('待发送附件')
  })
  await attachment.waitFor()
  const expected=mutations()
  const returned=async()=>{
    await heading.waitFor({state:'hidden'})
    if(mobile)await resumeConversation()
    await input.waitFor()
    if(!mobile)assert.ok(await trigger.evaluate(el=>document.activeElement===el))
    assert.equal(await input.inputValue(),draft)
    assert.ok(await attachment.isVisible())
    assert.deepEqual(mutations(),expected)
  }
  await open()
  await agent('hermes').waitFor()
  await missing('antigravity')
  if(!companion&&process.env.AGENT_MANAGEMENT_SCREENSHOTS==='1'){
    const original=await page.evaluate(()=>document.documentElement.getAttribute('data-theme'))
    try{
      for(const theme of ['light','dark']){
        await page.evaluate(value=>{document.documentElement.dataset.theme=value},theme)
        const filename=mobile?'mobile-'+theme:theme==='light'?'real':'dark'
        await page.screenshot({path:'.tmp/p1-'+filename+'.png',scale:'css'})
      }
    }finally{
      await page.evaluate(value=>{
        if(value===null)delete document.documentElement.dataset.theme
        else document.documentElement.dataset.theme=value
      },original)
    }
  }
  discovery.failed=true
  await rescan()
  await page.getByRole('alert').filter({hasText:/检测|读取/}).waitFor()
  assert.equal(await page.locator('.agent-management details.missing').count(),0)
  assert.equal(await page.getByText('未检测到',{exact:true}).count(),0)
  await back.click()
  await returned()
  discovery.failed=false
  await open()
  await missing('antigravity')
  discovery.installed.push('antigravity')
  await rescan()
  await agent('antigravity').getByRole('button',{name:/打开/}).waitFor()
  await page.keyboard.press('Escape')
  await returned()
  await open()
  await page.goBack()
  await returned()

  await open()
  const restricted=agent('antigravity')
  discovery.connectError=403
  await restricted.getByRole('button',{name:'打开',exact:true}).click()
  expected.push({method:'POST',action:'connect',platform:'antigravity'})
  await restricted.getByText('访问受限',{exact:true}).waitFor()
  await rescan()
  await restricted.getByText('访问受限',{exact:true}).waitFor()
  assert.equal(await restricted.getByRole('button',{name:/打开/}).count(),0)

  const hermes=agent('hermes')
  discovery.connectError=503
  await hermes.getByRole('button',{name:'打开',exact:true}).click()
  expected.push({method:'POST',action:'connect',platform:'hermes'})
  await hermes.getByText('连接失败',{exact:true}).waitFor()
  await back.click()
  await returned()
  discovery.connectError=0
  await open()
  await hermes.getByRole('button',{name:'打开重试',exact:true}).click()
  expected.push({method:'POST',action:'connect',platform:'hermes'})
  await heading.waitFor({state:'hidden'})
  if(mobile){
    await trigger.or(button('会话列表')).first().waitFor()
    if(await button('会话列表').isVisible())await button('会话列表').click()
  }
  await trigger.filter({hasText:'Hermes'}).waitFor()
  if(mobile)await button('新建会话').waitFor()
  else await page.getByText(/请选择或新建会话|请选择会话/).waitFor()
  assert.deepEqual(mutations(),expected)
}

async function checkHermes(page,row,view,changePath,mobile,workspace){
  const button=name=>page.getByRole('button',{name,exact:true})
  const input=page.getByLabel('平台消息',{exact:true})
  const source=page.locator('dialog.ws-settings[open]')
  const status=page.locator('.phone-composer-wrap')
  const refresh=()=>button('刷新正文').click()
  const checkWidth=async()=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.ok(await status.evaluate(el=>el.scrollWidth<=el.clientWidth))
  }
  const draft='保留这段草稿'
  const form=page.locator('form.hermes-question')
  const shortcut=status.getByRole('button',{name:/Hermes|远程工作区/})
  const panel=page.locator('dialog.remote-workspace[open]')
  const openAdvanced=async()=>{
    if(mobile)await button('会话列表').click()
    await button('设置与账号').click()
    await button('高级设置').click()
  }
  const closeAdvanced=async()=>{
    await closeSettings(page,mobile)
    if(mobile)await button('返回会话').click()
  }
  await openAdvanced()
  await source.getByText('Hermes · 桌面网关',{exact:true}).first().waitFor()
  await closeAdvanced()
  await input.fill(draft)
  await page.locator('.phone-send:enabled').waitFor()
  assert.equal(await shortcut.count(),0)
  const notices={
    clarify:'请在 Hermes 中回答问题。',
    mixed:'请在 Hermes 中回答问题并处理审批。',
    approval:'请在 Hermes 中处理审批。',
    unknown:'请在 Hermes 中核对待处理事项。'
  }
  for(const [waitKind,notice] of Object.entries(notices)){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,
      waitKind==='approval'||waitKind==='unknown'?'dark':'light')
    Object.assign(view,{waitKind,notice,revision:view.revision+1,
      hermesTicket:"pending",hermesTarget:waitKind==='approval'?'session':waitKind==='mixed'?'app':undefined,
      permission:{id:'old',title:'private-command',allowLabel:'仅允许本次'}})
    await refresh()
    await status.getByText(notice,{exact:true}).waitFor()
    assert.ok(await button('发送').isDisabled())
    assert.ok(await page.getByRole('button',{name:/^模型/}).isDisabled())
    assert.equal(await input.inputValue(),draft)
    assert.equal(await page.locator('.tool-permission').count(),0)
    assert.doesNotMatch(await page.locator('body').innerText(),/private-command/)
    await input.press('Enter')
    if(workspace){
      const label=view.hermesTarget==='session'?'前往 Hermes 处理':view.hermesTarget==='app'?'打开 Hermes':'打开远程工作区'
      if(waitKind==='approval'){
        await status.getByRole('button',{name:label,exact:true}).click()
        await panel.getByText('暂时没有手机连接地址。',{exact:true}).waitFor()
        await button('关闭工作区').click()
      }
      await status.getByRole('button',{name:label,exact:true}).click()
      if(waitKind==='approval'){
        await page.waitForURL('**/display/virtual')
        await page.goBack()
        await status.getByText(notice,{exact:true}).waitFor()
        assert.equal(await panel.count(),0)
        assert.equal(await input.inputValue(),draft)
      }else{
        if(waitKind==='mixed')await panel.getByText('请手动打开 Hermes。',{exact:true}).waitFor()
        await panel.getByRole('link',{name:'打开 TailRemote'}).waitFor()
        await button('关闭工作区').click()
      }
    }else assert.equal(await shortcut.count(),0)
    await checkWidth()
  }
  delete view.permission
  for(const [index,result] of ['resolved','already_resolved','unknown','stale'].entries()){
    const text='你想使用哪个方案？'+index
    const choices=index===0?['方案 A','方案 B']:[]
    Object.assign(view,{waitKind:'clarify',waiting:true,notice:notices.clarify,revision:view.revision+1,
      question:{id:result,text,choices}})
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,index%2?'dark':'light')
    await refresh()
    await form.getByText(text,{exact:true}).waitFor()
    await checkWidth()
    const submit=form.getByRole('button',{name:'提交回答'})
    assert.ok(await submit.isDisabled())
    const custom=form.getByLabel('自填回答')
    await custom.fill('  ')
    assert.ok(await submit.isDisabled())
    if(index===0){
      await form.getByRole('button',{name:'方案 B'}).click()
      assert.equal(await form.getByRole('button',{name:'方案 B'}).getAttribute('aria-pressed'),'true')
    }else await custom.fill('仅本轮自填内容')
    assert.equal(await input.inputValue(),draft)
    assert.ok(await button('发送').isDisabled())
    await submit.evaluate(el=>{el.click();el.click()})
    if(index===0){
      await form.getByText(/回答尚未发送/).waitFor()
      assert.ok(await submit.isEnabled())
      await submit.click()
    }
    await form.getByRole('status').filter({hasText:[/已提交/,/已处理/,/待核对/,/变更|过期/][index]}).waitFor()
    assert.ok(await submit.isDisabled())
    assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('仅本轮自填内容')),false)
  }
  delete view.question
  delete view.waiting
  delete view.waitKind
  delete view.permission
  Object.assign(view,{notice:'',revision:view.revision+1})
  await refresh()
  await page.locator('.phone-send:enabled').waitFor()
  assert.equal(await shortcut.count(),0)
  assert.equal(await input.inputValue(),draft)
  assert.doesNotMatch(await status.innerText(),/待处理事项/)

  const hint=source
  for(const [reason,expected] of [
    ['gateway','桌面网关连接失败，已切换到 ACP。部分历史和待办可能不可见。'],
    ['catalog','桌面网关会话列表读取失败，已切换到 ACP。部分历史和待办可能不可见。'],
    [undefined,'Hermes · ACP。历史和待办取决于当前连接。']
  ]){
    changePath(reason)
    await refresh()
    await openAdvanced()
    await source.getByText('Hermes · ACP',{exact:true}).waitFor()
    await hint.getByText(expected,{exact:true}).waitFor()
    await closeAdvanced()
    await input.waitFor()
    await checkWidth()
  }
  row.running=true
  Object.assign(view,{running:true,runId:'run',revision:view.revision+1,
    waiting:true,notice:'Hermes 发来了提问，请在原端查看并处理。',
    permission:{id:'acp',title:'当前工具',allowLabel:'仅允许本次'}})
  await refresh()
  await status.getByText(view.notice,{exact:true}).waitFor()
  assert.equal(await page.locator('.tool-permission').count(),0)
  assert.equal(await button('仅允许本次').count(),0)
  assert.equal(await shortcut.count(),workspace?1:0)
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false})
    window.dispatchEvent(new Event('offline'))
  })
  await page.locator('.tool-permission').waitFor({state:'detached'})
  assert.doesNotMatch(await status.innerText(),/Hermes 发来了提问/)
  delete view.permission
  row.running=false
  Object.assign(view,{running:false,waiting:false,runId:undefined,notice:'',revision:view.revision+1})
  await page.evaluate(()=>{
    delete navigator.onLine
    window.dispatchEvent(new Event('online'))
  })
  await page.locator('.phone-send:enabled').waitFor()
  assert.equal(await input.inputValue(),draft)
  assert.equal(await page.locator('.tool-permission').count(),0)
}

async function checkHermesRecovery(page,mobile,session){
  const button=name=>page.getByRole('button',{name,exact:true})
  const search=page.getByLabel('搜索会话',{exact:true})
  const rows=page.locator('.external-side .ext-row')
  const active=rows.filter({hasText:session.title})
  const other=rows.filter({hasText:'部署记录'})
  const timeline=page.locator('.ext-timeline')
  const earlier=button('加载更早消息')
  await earlier.waitFor()
  await page.evaluate(()=>{document.documentElement.dataset.theme='light'})
  if(mobile)await button('会话列表').click()
  await active.waitFor()
  assert.equal(await active.getAttribute('aria-current'),'true')
  await button('搜索会话').click()
  await search.fill('部署')
  await active.waitFor({state:'hidden'})
  await other.waitFor()
  await search.fill('样例项目')
  await other.waitFor({state:'hidden'})
  await active.waitFor()
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark'})
  await search.fill('无匹配会话')
  await rows.first().waitFor({state:'hidden'})
  await button('清空搜索').click()
  assert.equal(await search.inputValue(),'')
  await other.waitFor()
  await active.waitFor()
  assert.equal(await active.getAttribute('aria-current'),'true')
  if(mobile){
    const opened=page.waitForResponse(res=>res.request().postDataJSON()?.action==='open')
    await active.click()
    await opened
    await button('会话列表').waitFor()
  }

  // Measure a message against the visible reading area, including the phone header inset.
  const offset=message=>{
    const el=message.closest('.ext-timeline')
    const inset=parseFloat(el.style.getPropertyValue('--conversation-top-inset'))||0
    return message.getBoundingClientRect().top-el.getBoundingClientRect().top-inset
  }
  const message=index=>timeline.locator('[data-index="'+index+'"]')
  await timeline.evaluate(el=>{el.scrollTop=0})
  await earlier.waitFor()
  const before=await message(0).evaluate(offset)
  await earlier.click()
  await message(-1).waitFor()
  const after=await message(0).evaluate(offset)
  assert.ok(Math.abs(after-before)<=2,JSON.stringify({before,after,mobile}))
  await timeline.evaluate(el=>{el.scrollTop=0})
  await earlier.click()
  await message(-24).waitFor()
  await earlier.waitFor({state:'detached'})
  assert.equal(await timeline.locator('[data-index]').count(),48)

  const reconnect=async()=>{
    const connected=page.waitForResponse(res=>res.request().postDataJSON()?.action==='connect')
    const reopened=page.waitForResponse(res=>res.url().endsWith('/'+session.id)&&res.request().postDataJSON()?.action==='open')
    await page.evaluate(()=>{
      window.dispatchEvent(new Event('offline'))
      window.dispatchEvent(new Event('online'))
    })
    const response=await connected
    assert.equal(response.request().postDataJSON().target,session.id)
    await reopened
    const last=await page.evaluate(key=>localStorage.getItem(key),'tailagent:external:'+scope+':hermes:last')
    assert.equal(last,session.id)
  }
  const readAt=async index=>{
    const anchor=message(index)
    await anchor.evaluate(node=>{
      const el=node.closest('.ext-timeline')
      const inset=parseFloat(el.style.getPropertyValue('--conversation-top-inset'))||0
      el.scrollTop+=node.getBoundingClientRect().top-el.getBoundingClientRect().top-inset+8
    })
    const position=await anchor.evaluate(offset)
    assert.ok(Math.abs(position+8)<=2)
    return position
  }
  const restored=async(index,position)=>{
    if(index<0)await message(-24).waitFor()
    else await earlier.waitFor()
    await page.waitForFunction(({index,position})=>{
      const el=document.querySelector('.ext-timeline')
      const node=el?.querySelector('[data-index="'+index+'"]')
      if(!node)return false
      const inset=parseFloat(el.style.getPropertyValue('--conversation-top-inset'))||0
      return Math.abs(node.getBoundingClientRect().top-el.getBoundingClientRect().top-inset-position)<=2
    },{index,position})
  }
  const oldPosition=await readAt(-18)
  await reconnect()
  await restored(-18,oldPosition)
  const bookmark='tailagent:external:'+scope+':hermes:pos:'+session.id
  await page.waitForFunction(key=>{
    const saved=localStorage.getItem(key)
    if(!saved?.startsWith('{'))return false
    const mark=JSON.parse(saved)
    return mark.depth===18&&mark.head?.length===64&&mark.tail?.length===64
  },bookmark)
  await page.reload()
  await restored(-18,oldPosition)
  const recentPosition=await readAt(6)
  await reconnect()
  await restored(6,recentPosition)

  // A different head page invalidates the older bookmark, even with the same cursor.
  await timeline.evaluate(el=>{el.scrollTop=0})
  await earlier.click()
  await message(-1).waitFor()
  await readAt(-6)
  await reconnect()
  const notice=page.locator('.ext-history [role=status]')
  await notice.filter({hasText:'历史记录已变化，无法恢复上次阅读位置。'}).waitFor()
  await page.waitForFunction(()=>{
    const el=document.querySelector('.ext-timeline')
    return el.scrollHeight-el.scrollTop-el.clientHeight<6
  })
  assert.equal(await message(-6).count(),0)
  await earlier.click()
  await message(-6).waitFor()
  await notice.waitFor({state:'detached'})
}

async function checkHermesSettings(page,mobile,fixture){
  const button=name=>page.getByRole('button',{name,exact:true})
  const panel=page.locator('dialog.platform-panel[open]')
  const input=page.getByLabel('平台消息',{exact:true})
  const footer=page.locator('.phone-composer-wrap')
  const send=button('发送')
  const checkWidth=async()=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.ok(await footer.evaluate(el=>el.scrollWidth<=el.clientWidth))
  }
  await input.waitFor()
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,fixture.theme)
  await button('查看模型设置说明').click()
  await page.locator('dialog.ws-settings[open]').getByText(fixture.desktop
    ? fixture.theme==='dark' ? /需要重新登录/ : /未能读取模型列表/
    : /当前 ACP 连接未提供可切换的模型/).waitFor()
  await closeSettings(page,mobile)
  assert.equal(await page.locator('.model-trigger').count(),0)
  await checkWidth()
  if(mobile)await button('会话列表').click()
  await button('选择工作目录').click()
  await panel.getByText(/仅用于新会话/).waitFor()
  if(!fixture.desktop)await panel.getByText(/实际工作目录需在 Hermes 中核对/).waitFor()
  await button('添加已有项目').click()
  await panel.getByRole('button',{name:/work\s*同名根目录 1/}).waitFor()
  await panel.getByRole('button',{name:/work\s*同名根目录 2/}).click()
  await panel.getByRole('button',{name:folder.name,exact:true}).click()
  await button('将此文件夹添加为项目').click()
  await panel.getByText('work（同名根目录 2）',{exact:true}).waitFor()
  await button('在所选项目中新建会话').click()
  await page.getByText(fixture.desktop?/工作目录已确认.*已有目录/:/已请求工作目录，ACP 未确认/).waitFor()
  await page.locator('.workspace-heading').getByText('新会话',{exact:true}).waitFor()
  const {row,view}=fixture
  await checkWidth()
  await input.fill(draft)
  const choose=async(from,to)=>{
    await button('模型，'+from).click()
    await page.getByRole('dialog',{name:'选择模型'}).getByRole('button',{name:to,exact:true}).click()
  }
  const checkDraft=async()=>{
    assert.equal(await input.inputValue(),draft)
    assert.equal(fixture.sends,0)
    await checkWidth()
  }
  await choose('flash','pro')
  await page.getByText(/已切换模型.*pro/).waitFor()
  await button('模型，pro').waitFor()
  assert.equal(view.modelValue,'demo/pro')
  await checkDraft()
  await choose('pro','flash')
  await footer.getByRole('alert').filter({hasText:'草稿已保留'}).waitFor()
  assert.ok(await send.isDisabled())
  await checkDraft()
  await footer.getByRole('button',{name:'重新核对',exact:true}).click()
  await page.locator('.phone-send:enabled').waitFor()
  const running=async value=>{
    row.running=view.running=value
    view.revision++
    await button('刷新正文').click()
    if(value)await page.getByText('仅跟踪',{exact:true}).waitFor()
    else await page.locator('.phone-send:enabled').waitFor()
  }
  await running(true)
  await choose('pro','flash')
  await page.getByText(/下轮预选.*flash/).waitFor()
  assert.deepEqual(fixture.changes,['demo/pro','demo/flash'])
  await running(false)
  await send.click()
  await footer.getByRole('alert').filter({hasText:'平台返回的设置与选择不一致'}).waitFor()
  assert.deepEqual(fixture.changes,['demo/pro','demo/flash','demo/flash'])
  assert.ok(await send.isDisabled())
  await checkDraft()
}

async function checkHermesSteer(page,fixture){
  const button=name=>page.getByRole('button',{name,exact:true})
  const input=page.getByLabel('平台消息',{exact:true})
  const footer=page.locator('.external-main footer')
  const steer=button('补充当前任务')
  const stop=button('停止当前轮次')
  const {view,requests}=fixture
  const refresh=async changes=>{
    Object.assign(view,changes)
    view.revision++
    await button('刷新正文').click()
  }
  const blocked=async()=>{
    assert.ok(!await steer.isVisible()||await steer.isDisabled())
    assert.ok(!await button('发送').isVisible()||await button('发送').isDisabled())
  }
  const confirm=async accepted=>{
    const dialog=page.waitForEvent('dialog')
    const click=steer.click()
    const prompt=await dialog
    const message=prompt.message()
    if(accepted)await prompt.accept()
    else await prompt.dismiss()
    await click
    assert.equal(prompt.type(),'confirm')
    assert.match(message,/暂停/)
    assert.match(message,/后续/)
    assert.ok(message.includes(draft))
  }
  await stop.waitFor()
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,fixture.theme)
  await input.fill(draft)
  await blocked()
  await refresh({steerId:'a'.repeat(43)})
  await steer.waitFor()
  await button('模型，flash').click()
  await page.getByRole('dialog',{name:'选择模型'}).getByRole('button',{name:'pro',exact:true}).click()
  const selected=footer.getByText(/下轮预选.*pro/)
  await selected.waitFor()
  await page.getByLabel('附件文件',{exact:true}).setInputFiles({
    name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('draft')
  })
  await button('移除 draft.txt').waitFor()
  await blocked()
  await button('移除 draft.txt').click()
  await refresh({waitKind:'approval',notice:'请在 Hermes 中处理审批。'})
  await footer.getByText(view.notice,{exact:true}).waitFor()
  await blocked()
  await refresh({waitKind:undefined,notice:''})
  await footer.getByText('请在 Hermes 中处理审批。',{exact:true}).waitFor({state:'hidden'})
  await input.press('Control+Enter')
  assert.equal(await input.inputValue(),draft)
  await confirm(false)
  assert.equal(await input.inputValue(),draft)
  assert.deepEqual(requests,[])
  assert.ok(await stop.isEnabled())
  assert.equal(await button('发送').count(),0)
  assert.ok(await footer.evaluate(el=>el.scrollWidth<=el.clientWidth&&document.documentElement.scrollWidth<=innerWidth))

  for(const [status,feedback] of Object.entries({
    accepted:/Hermes 已接收/,busy:/连接正忙/,rejected:/Hermes 未接收/,stale:/任务状态已变化/,voice_stopped:/Hermes 已结束语音聊天/,unknown:/补充结果待核对/
  })){
    if(status!=='accepted'){
      const text='任务 '+status
      await refresh({runId:'run-'+status,steerId:status[0].repeat(43),messages:[{role:'user',text}]})
      await page.getByText(text,{exact:true}).waitFor()
      await input.fill(draft)
    }
    fixture.status=status
    const count=requests.length
    if(status==='accepted'){
      // Hold the first reply until the second click has reached the composer.
      let release
      fixture.pending=new Promise(resolve=>{release=resolve})
      const posted=page.waitForRequest(req=>req.method()==='POST'&&req.postDataJSON()?.action==='steer')
      await confirm(true)
      await posted
      try{
        await blocked()
        await steer.evaluateAll(items=>items.forEach(item=>item.click()))
        await page.evaluate(id=>{
          const key=Object.keys(localStorage).find(k=>k.endsWith(':hermes:draft:'+id))
          if(!key)throw Error('missing draft')
          localStorage.setItem(key,'另一标签页的新草稿')
        },view.id)
      }finally{
        release()
      }
    }else{
      await confirm(true)
    }
    await footer.getByText(feedback).waitFor()
    if(status!=='accepted')await footer.getByText(/草稿已保留/).waitFor()
    else assert.ok(await page.evaluate(()=>Object.values(localStorage).includes('另一标签页的新草稿')))
    assert.equal(await input.inputValue(),status==='accepted'?'':draft)
    assert.equal(requests.length,count+1)
    assert.ok(await selected.isVisible())
  }
  await blocked()
  await stop.click()
  await button('发送').waitFor()
  await page.reload()
  await button('已核对').waitFor()
  await blocked()
  assert.equal(await input.inputValue(),draft)
  await button('已核对').click()
  await footer.locator('.phone-send:enabled').waitFor()
  assert.equal(await input.inputValue(),draft)
  assert.deepEqual(requests,['accepted','busy','rejected','stale','voice_stopped','unknown','cancel'])
}

const fixtureSubscription={endpoint:'https://push.invalid/hermes',keys:{p256dh:'fixture',auth:'fixture'}}
async function mockHermesPush(page){
  await page.addInitScript(subscription=>{
    const calls=window.fixturePushCalls=[]
    class PushManager {
      async getSubscription(){
        calls.push('get')
        if(innerWidth===360)return null
        return {toJSON:()=>subscription,unsubscribe:async()=>{calls.push('unsubscribe')}}
      }
      async subscribe(options){
        calls.push('subscribe')
        if(innerWidth!==360||!options.userVisibleOnly||options.applicationServerKey.length!==65)throw Error('invalid subscription')
        return {toJSON:()=>subscription}
      }
    }
    const workers=new EventTarget()
    workers.getRegistration=async()=>undefined
    workers.register=async(script,options)=>{
      calls.push([script,options?.scope])
      return {active:true,scope:new URL(options.scope,location.href).href,pushManager:new PushManager()}
    }
    Object.defineProperty(navigator,'serviceWorker',{value:workers})
    Object.defineProperty(window,'Notification',{value:{permission:'granted'}})
    Object.defineProperty(window,'PushManager',{value:PushManager})
  },fixtureSubscription)
}

async function checkInspection(page,mobile,desktop,companion,state){
  const button=name=>page.getByRole('button',{name,exact:true})
  const header=page.locator('.external-main .phone-header')
  const settings=page.locator('dialog.ws-settings[open]')
  const panel=page.locator('dialog.platform-panel[open]')
  await page.getByLabel('平台消息',{exact:true}).fill(draft)
  await header.getByRole('button',{name:'快速切换会话'}).waitFor()
  if(desktop)await button('查看子任务').waitFor()
  const layout=await header.evaluate(el=>{
    const visible=[el,...el.querySelectorAll('button')].map(item=>item.getBoundingClientRect()).filter(r=>r.width)
    return {viewport:innerWidth,width:el.clientWidth,scroll:el.scrollWidth,
      clipped:visible.some(r=>r.left<-.5||r.right>innerWidth+.5)}
  })
  if(mobile)assert.equal(layout.viewport,360)
  assert.ok(!layout.clipped&&layout.scroll<=layout.width,JSON.stringify(layout))
  assert.deepEqual(state,{usage:0,children:0,modes:[]})
  if(desktop){
    await button('查看子任务').click()
    const dialog=page.getByRole('dialog',{name:'Hermes 子任务',exact:true})
    const row=dialog.getByRole('listitem').filter({hasText:'合成子任务'})
    await row.getByText('执行中',{exact:true}).waitFor()
    assert.equal(state.children,1)
    await button('刷新子任务').click()
    await row.getByText('已完成',{exact:true}).waitFor()
    assert.equal(state.children,2)
    await button('关闭子任务').click()
  }else assert.equal(await button('查看子任务').count(),0)
  if(mobile)await button('会话列表').click()
  await button('设置与账号').click()
  await settings.waitFor()
  const notifications=settings.getByRole('button',{name:'通知',exact:true})
  if(desktop&&!companion){
    await notifications.click()
    const section=settings.locator('.notice-setting')
    await section.getByText('已关闭',{exact:true}).waitFor()
    assert.deepEqual(state.modes,mobile?[]:['status'])
    await section.getByRole('button',{name:'开启通知'}).click()
    await section.getByText('已开启',{exact:true}).waitFor()
    await section.getByRole('button',{name:'关闭通知'}).click()
    await section.getByText('已关闭',{exact:true}).waitFor()
    assert.deepEqual(state.modes,mobile?['enable','disable']:['status','enable','disable'])
    if(mobile)await settings.getByRole('button',{name:'返回',exact:true}).click()
  }else assert.equal(await notifications.count(),0)
  assert.deepEqual(await page.evaluate(()=>window.fixturePushCalls),
    desktop&&!companion?[['/sw.js','/hermes-notifications/'],'get',...(mobile?['subscribe']:[])]:[])
  await button('账号与用量').click()
  await panel.waitFor()
  if(desktop){
    const query=panel.getByRole('button',{name:'查询额度',exact:true})
    await query.waitFor()
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    assert.equal(state.usage,0)
    await query.click()
    await panel.getByText('账户余额：$12.34',{exact:true}).waitFor()
    assert.equal(state.usage,1)
  }else{
    await panel.getByText(/当前连接未提供账号身份和剩余额度/).waitFor()
    assert.equal(await button('查询额度').count(),0)
    assert.deepEqual(state,{usage:0,children:0,modes:[]})
  }
  await button('关闭账号与用量').click()
  assert.equal(await page.getByLabel('平台消息',{exact:true}).inputValue(),draft)
}

async function checkProvider(page,mobile,state,desktop,companion){
  const button=name=>page.getByRole('button',{name,exact:true})
  const settings=page.locator('dialog.ws-settings[open]')
  const input=page.getByLabel('平台消息',{exact:true})
  const key=settings.locator('input[type=password]')
  const save=button('保存到 Hermes')
  await input.fill(draft)
  if(mobile)await button('会话列表').click()
  await button('设置与账号').click()
  if(mobile)await button('模型与供应商').click()
  if(!desktop){
    await settings.getByText(/请通过安全地址同账号直连/).waitFor()
    assert.equal(state.lists,0)
    assert.equal(state.saves,0)
    assert.equal(await key.count(),0)
    await closeSettings(page,mobile)
    return
  }
  await settings.getByText(/默认配置/).waitFor()
  if(mobile)await settings.getByRole('button',{name:'返回',exact:true}).click()
  await settings.getByRole('button',{name:'外观',exact:true}).click()
  const theme=mobile?'dark':'light'
  await settings.getByRole('button',{name:mobile?'深色':'浅色',exact:true}).click()
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),theme)
  if(mobile)await settings.getByRole('button',{name:'返回',exact:true}).click()
  await settings.getByRole('button',{name:'模型与供应商',exact:true}).click()
  await settings.getByText(/默认配置/).waitFor()
  await button('查看步骤').click()
  await settings.getByText(/这是 Hermes 原生操作/).waitFor()
  await settings.locator('section h2').getByRole('button',{name:'返回',exact:true}).click()
  await settings.getByText(/默认配置/).waitFor()
  assert.ok(await settings.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await settings.getByRole('button',{name:'切换模型',exact:true}).click()
  await input.waitFor()
  await button('管理模型与供应商').click()
  await settings.getByText(/默认配置/).waitFor()
  const providerButton=(name,action)=>settings.locator('.line').filter({hasText:name}).getByRole('button',{name:action,exact:true})
  const add=providerButton('DeepSeek','添加密钥')
  await add.waitFor()
  if(process.env.HERMES_PROVIDER_SCREENSHOTS&&!companion&&!mobile)await page.screenshot({path:'.tmp/a123-desktop.png',scale:'css',animations:'disabled'})
  await add.click()
  assert.equal(await key.inputValue(),'')
  if(process.env.HERMES_PROVIDER_SCREENSHOTS&&!companion&&mobile)await page.screenshot({path:'.tmp/a123-phone.png',scale:'css',animations:'disabled'})
  await key.fill('bad key')
  await save.click()
  await settings.getByRole('alert').filter({hasText:/格式无效/}).waitFor()
  assert.equal(state.saves,0)
  await key.fill('fixture-only-key')
  await button(mobile?'返回':'取消').click()
  await add.click()
  assert.equal(await key.inputValue(),'')
  assert.equal(state.saves,0)
  await key.fill('fixture-only-key')
  await save.click()
  await settings.getByText(/已保存到 Hermes，尚未验证/).waitFor()
  assert.equal(await key.count(),0)
  assert.equal(state.saves,1)
  assert.equal(await button('刷新后管理').count(),2)
  const firstLists=state.lists
  await providerButton('OpenAI','刷新后管理').click()
  await settings.getByText(/默认配置/).waitFor()
  assert.equal(state.lists,firstLists+1)
  assert.equal(state.saves,1)
  await page.evaluate(()=>{const now=Date.now();window.__providerNow=Date.now;Date.now=()=>now+300001})
  const beforeExpired=state.lists
  await settings.getByRole('button',{name:'添加密钥',exact:true}).click()
  await page.evaluate(()=>{Date.now=window.__providerNow;delete window.__providerNow})
  await settings.getByText(/默认配置/).waitFor()
  assert.equal(state.lists,beforeExpired+1)
  assert.equal(await key.count(),0)
  await settings.getByRole('button',{name:'添加密钥',exact:true}).waitFor()
  await providerButton('OpenAI','添加密钥').click()
  await key.fill('fixture-only-key')
  await page.evaluate(()=>{const now=Date.now();window.__providerNow=Date.now;Date.now=()=>now+700000})
  await save.click()
  await page.evaluate(()=>{Date.now=window.__providerNow;delete window.__providerNow})
  await settings.getByText(/配置清单已过期/).waitFor()
  assert.equal(await key.count(),0)
  assert.equal(state.saves,1)
  await providerButton('DeepSeek','刷新后管理').click()
  await providerButton('DeepSeek','管理').click()
  await key.fill('fixture-only-key')
  assert.ok(await save.isDisabled())
  await settings.getByRole('checkbox').check()
  await save.click()
  await settings.getByText(/保存结果未知/).waitFor()
  assert.equal(await key.count(),0)
  assert.equal(state.saves,2)
  assert.equal(await page.evaluate(()=>[localStorage,sessionStorage].some(store=>JSON.stringify(store).includes('fixture-only-key'))),false)
  state.unavailable=true
  await settings.getByRole('button',{name:'刷新',exact:true}).click()
  await settings.getByText(/管理员管理/).waitFor()
  assert.equal(await button('添加密钥').count(),0)
  await closeSettings(page,mobile)
  if(mobile)await button('会话列表').click()
  await page.locator('.platform-current').click()
  await button('智能体管理').click()
  await page.locator('.agent-management').getByRole('button',{name:'模型与供应商',exact:true}).click()
  await settings.getByText(/管理员管理/).waitFor()
  await closeSettings(page,mobile)
  assert.equal(state.saves,2)
  assert.equal(await page.locator('.ws-settings input[type=password]').count(),0)
  if(mobile&&await button('返回会话').isVisible())await button('返回会话').click()
  assert.equal(await input.inputValue(),draft)
}

async function scene(browser,companion,mobile,name,preview=false,management='',p2b,p2c,providerDesktop=true){
  const inspection=process.env.HERMES_INSPECTION_SMOKE==='1'
  const details={usage:0,children:0,modes:[]}
  const provider=process.env.HERMES_PROVIDER_SMOKE==='1'
  const hermesP0=process.env.HERMES_P0_SMOKE==='1'
  const hermesP2=process.env.HERMES_P2_SMOKE==='1'
  const home=management==='home'||management==='platforms'
  const onlyCodex=management==='codex'
  const origin=companion?'https://fixture.invalid':mobile?'https://relay.example.ts.net:10443':'http://127.0.0.1:4327'
  const page=await browser.newPage({...mobile?devices['Pixel 7']:{viewport:{width:1260,height:850}},serviceWorkers:'block'})
  if(inspection){
    if(mobile)await page.setViewportSize({width:360,height:800})
    await mockHermesPush(page)
  }
  page.setDefaultTimeout(8500)
  const errors=[]
  page.on('pageerror',error=>errors.push(error))
  const dist=companion?fileURLToPath(new URL('../platform-companion/dist/',import.meta.url)):
    process.env.PLATFORM_EXPERIENCE_SMOKE_DIST||fileURLToPath(new URL('../dist/',import.meta.url))
  const asset=createWebAssets({dist})
  const api=companion?'/api/platforms':'/api/owner/platforms'
  const other=name==='hermes'?'deepseek':'hermes'
  const discovery={installed:onlyCodex?[]:[name,other],failed:false,connectError:0}
  const requests=[]
  const workspaceRequests=[]
  const answers=[]
  const remoteWorkspace=hermesP0&&!companion
  let desktop=provider||inspection?providerDesktop:p2b?.desktop??name==='hermes'
  const providers={lists:0,saves:0,configured:false,unavailable:false}
  let connection=inspection?'ed334f7b-78f4-44d4-9798-42c8f33bd1cf':epoch
  let notificationOpens=0
  let fallbackReason
  const rows=[]
  const views=new Map()
  const selected=[]
  const ensured=[]
  let sends=0
  let switches=0
  let loads=0,release
  const gate=new Promise(resolve=>{release=resolve})
  const historyMessages=start=>Array.from({length:12},(_,index)=>({
    role:'user',text:'历史消息 '+(start+index)
  }))
  let recoveries=0
  if(inspection||provider||hermesP0||hermesP2||p2b||p2c){
    const row={id:'h'.repeat(43),title:'Hermes 会话',running:false}
    if(hermesP2){
      row.project='样例项目'
      rows.push({id:'d'.repeat(43),title:'部署记录',project:'另一个项目',running:false})
    }
    rows.push(row)
    views.set(row.id,{...row,revision:1,desktop,messages:[],modelOptions,modelValue:modelOptions[0].value})
    if(provider||inspection)Object.assign(views.get(row.id),{info:{provider:'DeepSeek',model:modelOptions[0].label}})
    if(p2b)Object.assign(views.get(row.id),{modelOptions:[],modelValue:'',info:{provider:'demo',model:'flash'},
      modelOptionsState:desktop?(p2b.theme==='dark'?'reauth_required':'failed'):undefined})
    if(p2c){
      row.running=true
      p2c.view=views.get(row.id)
      Object.assign(p2c.view,{running:true,runId:'run-accepted',attachments:true,
        modelOptions:hermesModels,modelValue:hermesModels[0].value,info:{provider:'demo',model:'flash'}})
    }
    if(hermesP2)Object.assign(views.get(row.id),{
      historyCursor:'page-1',messages:[...historyMessages(0),...historyMessages(12)]
    })
    await page.addInitScript(({scope,id})=>{
      const key='tailagent:external:'+scope+':hermes:last'
      if(!localStorage.getItem(key))localStorage.setItem(key,id)
    },{scope,id:row.id})
  }else if(preview||management==='workspace'){
    const row={id:'p'.repeat(43),title:'历史预览',running:false}
    rows.push(row)
    views.set(row.id,{...row,revision:1,...(preview?{canLoadSettings:true}:{attachments:true}),
      messages:[{role:'answer',text:'历史内容'}]})
    await page.addInitScript(({scope,id})=>localStorage.setItem('tailagent:external:'+scope+':deepseek:last',id),{scope,id:row.id})
  }
  const button=name=>page.getByRole('button',{name,exact:true})
  const panel=page.locator('dialog.platform-panel[open]')
  const panelButton=name=>panel.getByRole('button',{name,exact:true})
  const list=async()=>{if(mobile)await button('会话列表').click()}
  const catalog=()=>({epoch:connection,rows,desktop,more:false,
    ...(inspection&&desktop&&!companion&&{hermesNotifications:Buffer.alloc(65,4).toString('base64url')}),
    ...(fallbackReason&&{fallback:true,fallbackReason}),
    capabilities:{projects:true,transport:desktop?'gateway':'acp',account:false}})
  const fields=async expected=>{
    const data=await panel.locator('dl div').evaluateAll(items=>Object.fromEntries(items.map(item=>[
      item.querySelector('dt').textContent.trim(),item.querySelector('dd').textContent.trim()
    ])))
    assert.deepEqual(data,expected)
  }
  const account=async expected=>{
    await button('设置与账号').click()
    await button('账号与用量').click()
    await panel.waitFor()
    await fields({
      来源:desktop?'Hermes · 桌面网关':name==='antigravity'?(companion?'Antigravity · ACP':'Antigravity CLI · ACP'):'DeepSeek Harness · ACP',
      ...expected
    })
    await panel.getByText(/当前连接未提供账号身份和剩余额度/).waitFor()
    await panelButton('关闭账号与用量').click()
    await panel.waitFor({state:'detached'})
  }
  if((!home||management==='platforms')&&!onlyCodex)await page.addInitScript(({scope,name})=>localStorage.setItem('tailagent:active:'+scope,name),{scope,name})
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){window.copiedText=text}}})
  })
  await page.route('**/*',async route=>{
    try{
      const req=route.request()
      const url=new URL(req.url())
      assert.equal(url.origin,origin)
      const path=url.pathname
      const reply=json=>route.fulfill({json})
      if(remoteWorkspace&&path==='/display/virtual')return await route.fulfill({contentType:'text/html',body:'TailRemote'})
      if(remoteWorkspace&&path==='/api/remote-workspace'){
        const data=req.postDataJSON()
        workspaceRequests.push(data?.action||'status')
        if(data?.action==='prepare'&&workspaceRequests.filter(x=>x==='prepare').length===2)
          return await reply({installed:true,running:true,display:{width:400,height:800},message:'暂时没有手机连接地址。'})
        if(data?.action==='hermes'){
          assert.deepEqual(data,{action:'hermes',id:rows[0].id,epoch:connection,ticket:'pending'})
          if(views.get(data.id).hermesTarget==='app')return await route.fulfill({status:409,json:{message:'请手动打开 Hermes。'}})
        }
        return await reply({installed:true,running:true,display:{width:400,height:800},url:origin+'/display/virtual'})
      }
      if(!path.startsWith('/api/'))return await route.fulfill(await asset(path))
      if(path===api){
        assert.equal(req.method(),'GET')
        if(discovery.failed)return await route.fulfill({status:503,json:{message:'本机检测失败'}})
        return await reply({scope,installed:discovery.installed,autoConnect:true})
      }
      if(!path.startsWith(api+'/')){
        assert.equal(req.method(),'GET')
        return await reply(path.endsWith('/status')?
          {mode:'phone',local:!mobile,trusted:mobile,paired:true,platforms:true,platformOverview:true,workspace:true,remoteWorkspace,generation:'a',scope,host:'Mac'}:
          {threads:[],models:[],limits:[]})
      }
      const [platform,id,revision]=path.slice(api.length+1).split('/')
      const data=req.postDataJSON()
      if(management)requests.push({method:req.method(),action:data?.action,platform})
      if(management&&data?.action==='connect'){
        assert.equal(id,undefined)
        if(discovery.connectError)return await route.fulfill({
          status:discovery.connectError,json:{message:discovery.connectError===403?'访问受限':'连接失败，请重试。'}
        })
        if(platform===other)return await reply({epoch,rows:[],desktop:true,more:false,
          capabilities:{projects:true,transport:'gateway',account:false}})
      }
      if((management||!companion)&&platform!==name&&platform!==other&&['dshphone','antigravity','antigravitydesktop','deepseek'].includes(platform)&&req.method()==='GET')return await reply({scope,connected:false,rows:[]})
      if(platform===other){
        if(req.method()==='GET')return await reply({scope,connected:true,rows:ensured.length?[{
          id:'z'.repeat(43),title:'另一平台的历史会话',project:'模拟项目',running:false
        }]:[]})
        assert.equal(id,undefined)
        assert.deepEqual(data,{action:'ensure'})
        ensured.push(platform)
        return await reply({epoch,rows:[]})
      }
      assert.equal(platform,name)
      if(req.method()==='GET'){
        if(id==='activity')return await reply(catalog())
        if(!id)return await reply({scope,connected:true,rows})
        assert.ok(views.has(id))
        return await reply(Number(revision)===views.get(id).revision?{unchanged:true}:views.get(id))
      }
      assert.equal(req.method(),'POST')
      if(home && mobile && data.action==='ensure'){
        ensured.push(platform)
        return await reply(catalog())
      }
      if(data.action==='connect'){
        assert.equal(id,undefined)
        if(hermesP2&&data.recover){
          connection='reconnected-'+(++recoveries)
          if(recoveries===3){
            const view=views.get(rows[1].id)
            view.revision++
            view.messages[0].text='更改过的历史消息'
          }
          // The selected session is outside the first page after reconnect.
          if(data.target!==rows[1].id)return await reply({...catalog(),rows:rows.slice(0,1),more:true})
        }
        return await reply(catalog())
      }
      assert.equal(data.epoch,connection)
      if(inspection&&data.action==='notifications'){
        assert.ok(desktop&&!companion)
        assert.equal(id,undefined)
        assert.deepEqual(data,{action:'notifications',epoch:connection,mode:data.mode,subscription:fixtureSubscription})
        details.modes.push(data.mode)
        return await reply({enabled:data.mode==='enable'})
      }
      if(inspection&&['accountUsage','subagents'].includes(data.action)){
        assert.ok(desktop)
        assert.equal(id,rows[0].id)
        assert.equal(revision,undefined)
        assert.deepEqual(data,{action:data.action,epoch:connection})
        if(data.action==='accountUsage'){
          details.usage++
          return await reply({available:true,lines:['账户余额：$12.34']})
        }
        details.children++
        return await reply({available:true,rows:[{id:'child',title:'合成子任务',status:details.children===1?'running':'completed'}]})
      }
      if(data.action==='providerList'){
        assert.equal(id,undefined)
        assert.equal(name,'hermes')
        if(!provider)return await reply({providers:[]})
        assert.deepEqual(data,{action:'providerList',epoch:connection})
        providers.lists++
        if(providers.unavailable)return await reply({providers:[],reason:'managed'})
        return await reply({profile:'default',ticket:'ticket',providers:[
          {id:'deepseek',name:'DeepSeek',kind:'key',configured:providers.configured,writable:true},
          {id:'openai',name:'OpenAI',kind:'key',configured:false,writable:true},
          {id:'external',name:'外部登录',kind:'external',configured:null,writable:false}
        ]})
      }
      if(data.action==='providerSave'){
        assert.ok(provider)
        assert.equal(id,undefined)
        assert.deepEqual(data,{action:'providerSave',epoch:connection,id:'deepseek',ticket:'ticket',secret:'fixture-only-key'})
        providers.saves++
        providers.configured=true
        return await reply({status:providers.saves===1?'saved':'unknown'})
      }
      if(p2c){
        const {view,requests}=p2c
        assert.equal(id,view.id)
        if(data.action==='open')return await reply(view)
        if(data.action==='cancel'){
          assert.deepEqual(data,{action:'cancel',epoch,revision:view.revision,runId:view.runId})
          requests.push('cancel')
          rows[0].running=view.running=false
          Object.assign(view,{runId:undefined,steerId:undefined,revision:view.revision+1})
          return await reply(view)
        }
        assert.deepEqual(data,{action:'steer',epoch,runId:view.runId,steerId:view.steerId,text:draft})
        requests.push(p2c.status)
        await p2c.pending
        return await reply({steerStatus:p2c.status})
      }
      if(hermesP2){
        assert.equal(id,rows[1].id)
        if(data.action==='older'){
          assert.ok(['page-1','page-2'].includes(data.cursor))
          return await reply(data.cursor==='page-1'
            ?{id,messages:historyMessages(-12),partial:false,historyCursor:'page-2'}
            :{id,messages:historyMessages(-24),partial:false})
        }
        assert.equal(data.action,'open')
        return await reply(views.get(id))
      }
      if(hermesP0){
        if(data.action==='answer'){
          const question=views.get(id).question
          assert.deepEqual(data,{action:'answer',epoch:connection,questionId:question.id,
            answer:question.choices[1]||'仅本轮自填内容'})
          if(!answers.length){answers.push('busy');return await reply({answerStatus:'busy'})}
          answers.push(question.id)
          return await reply({answerStatus:question.id})
        }
        assert.equal(data.action,'open')
        return await reply(views.get(id))
      }
      if(inspection&&data.action==='open')notificationOpens++
      if((management||provider||inspection)&&data.action==='open')return await reply(views.get(id))
      if(p2b&&data.action==='open')return await reply(views.get(id))
      if(p2b&&data.action==='send'){
        p2b.sends++
        assert.fail('Hermes submitted the draft after a failed model switch')
      }
      if(p2b&&data.action==='model'){
        const view=views.get(id)
        assert.equal(id,rows.at(-1).id)
        assert.equal(view.running,false)
        const value=hermesModels[p2b.changes.length?0:1].value
        assert.deepEqual(data,{action:'model',epoch,revision:view.revision,value})
        p2b.changes.push(value)
        if(p2b.changes.length===2)return await route.fulfill({status:409,json:{message:'Hermes 状态已变化，请刷新后再操作。'}})
        view.revision++
        // The final readback still reports the previous model despite HTTP success.
        if(p2b.changes.length===1)Object.assign(view,{modelValue:value,info:{provider:'demo',model:'pro'}})
        return await reply(view)
      }
      if(preview&&data.action==='open'){
        const view=views.get(id)
        if(!data.loadSettings)return await reply(view)
        assert.equal(data.revision,1)
        loads++
        if(mobile&&loads===1)return await reply({state:'rejected'})
        await gate
        delete view.canLoadSettings
        Object.assign(view,{modelOptions,modelValue:modelOptions[0].value})
        return await reply(view)
      }
      if(data.action==='model'){
        const view=views.get(id)
        if(desktop&&!data.confirm)return await reply({confirmationRequired:'确认切换模型？'})
        if(desktop)assert.equal(data.confirm,true)
        delete data.confirm
        assert.deepEqual(data,{epoch,action:'model',revision:view.revision,value:modelOptions[1].value})
        switches++
        view.revision++
        view.modelValue=modelOptions[1].value
        view.info={model:modelOptions[1].label}
        return await reply(view)
      }
      if(data.action==='effort'){
        const view=views.get(id)
        assert.equal(view.running,false)
        assert.deepEqual(data,{epoch,action:'effort',revision:view.revision,value:sends?'low':'high'})
        view.revision++
        view.effortValue=data.value
        return await reply(view)
      }
      if(data.action==='send'){
        const view=views.get(id)
        assert.deepEqual(data,{epoch,action:'send',revision:view.revision,text:[draft,'D1 保留图片。','保留这段草稿'][sends]})
        sends++
        view.revision++
        if(sends===1){
          view.messages=[{role:'user',text:draft},{role:'tool',text:'查看文件成功'},
            {role:'tool',text:'运行命令失败'},{role:'answer',text:answer}]
        }else if(sends===2){
          view.running=true
          rows.find(row=>row.id===id).running=true
          view.messages.push({role:'user',text:data.text},{role:'answer',text:'已收到快捷回复'})
        }else{
          assert.equal(view.effortValue,'low')
          view.messages.push({role:'answer',text:'已使用预选设置'})
        }
        return await reply(view)
      }
      assert.equal(id,undefined)
      if(data.action==='browse'){
        assert.deepEqual(data,{action:'browse',epoch,...(data.key?{key:data.key}:{})})
        if(!data.key)return await reply({folders:p2b?[root,secondRoot]:[root]})
        if(data.key===(p2b?secondRoot:root).key)return await reply({folders:[folder]})
        assert.equal(data.key,folder.key)
        return await reply({folders:[]})
      }
      if(data.action==='add'){
        assert.deepEqual(data,{action:'add',epoch,key:folder.key})
        return await reply({project:added})
      }
      assert.equal(data.action,'new')
      const project=[added,added,undefined][selected.length]
      assert.deepEqual(data,{action:'new',epoch,...(project?{projectKey:project.key}:{})})
      selected.push(project?.key)
      const row={id:String(selected.length).repeat(43),title:'会话 '+selected.length,project:project?.name,running:false}
      rows.push(row)
      const view={...row,revision:1,desktop,attachments:true,messages:[],...(selected.length===1?{info}:{})}
      if(p2b){
        row.title=view.title='新会话'
        Object.assign(view,{projectSelection:desktop?'confirmed':'requested',
          modelOptions:hermesModels,modelValue:hermesModels[0].value,info:{provider:'demo',model:'flash'}})
        Object.assign(p2b,{row,view})
      }
      if(!project)Object.assign(view,{modelOptions:[...modelOptions,...Array.from({length:10},(_,i)=>({
        group:'demo',label:'demo '+i,value:'demo-'+i}))],modelValue:modelOptions[0].value,
        effortOptions:[{value:'low',label:'低思考'},{value:'high',label:'高思考'}],effortValue:'low'})
      views.set(row.id,view)
      return await reply(view)
    }catch(error){
      errors.push(error)
      await route.abort().catch(()=>{})
    }
  })
  try{
    const auto=home||onlyCodex?null:page.waitForResponse(response=>response.url()===origin+api+'/'+other&&response.request().method()==='POST')
    await page.goto(origin+(management==='platforms'?'/#platforms':''))
    await auto
    if(auto)assert.ok(ensured.includes(other))
    if(inspection){
      await checkInspection(page,mobile,desktop,companion,details)
      if(!companion&&desktop){
        const sendNotice=epoch=>page.evaluate(destination=>navigator.serviceWorker.dispatchEvent(
          new MessageEvent('message',{origin:location.origin,data:{type:'open-notice',destination}})
        ),'hermes/'+epoch+'/'+rows[0].id)
        const before=notificationOpens
        const opened=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/hermes/'+rows[0].id)&&r.postDataJSON().action==='open')
        await sendNotice(connection)
        await opened
        await page.getByLabel('平台消息',{exact:true}).waitFor()
        assert.equal(notificationOpens,before+1)
        await sendNotice('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
        await page.getByText(/通知对应的连接已失效/).waitFor()
        assert.equal(notificationOpens,before+1)
      }
      assert.deepEqual(errors,[])
      console.log('PASS inspection',companion?'companion':'main',mobile?'mobile':'desktop',desktop?'gateway':'acp')
      return
    }
    if(provider){
      await checkProvider(page,mobile,providers,desktop,companion)
      assert.deepEqual(errors,[])
      console.log('PASS provider',companion?'companion':'main',mobile?'mobile':'desktop',desktop?'gateway':'acp')
      return
    }
    if(p2c){
      await checkHermesSteer(page,p2c)
      assert.deepEqual(errors,[])
      console.log('PASS Hermes P2c',companion?'companion':'main',mobile?'mobile':'desktop',p2c.theme)
      return
    }
    if(p2b){
      await checkHermesSettings(page,mobile,p2b)
      assert.deepEqual(selected,[added.key])
      assert.deepEqual(errors,[])
      console.log('PASS Hermes P2b',companion?'companion':'main',mobile?'mobile':'desktop',p2b.theme,desktop?'gateway':'acp')
      return
    }
    if(hermesP2){
      await checkHermesRecovery(page,mobile,rows[1])
      assert.deepEqual(errors,[])
      console.log('PASS Hermes P2',companion?'companion':'main',mobile?'mobile':'desktop')
      return
    }
    if(hermesP0){
      const view=views.get(rows[0].id)
      await checkHermes(page,rows[0],view,reason=>{
        desktop=view.desktop=false
        fallbackReason=reason
        connection='acp-'+reason
      },mobile,remoteWorkspace)
      assert.deepEqual(answers,['busy','resolved','already_resolved','unknown','stale'])
      assert.deepEqual(workspaceRequests,remoteWorkspace?['status','prepare','hermes','prepare','prepare','hermes','status']:[])
      assert.deepEqual(errors,[])
      console.log('PASS Hermes P0',companion?'companion':'main',mobile?'mobile':'desktop')
      return
    }
    if(management){
      await checkManagement(page,{companion,mobile,home,onlyCodex,requests,discovery,ensured})
      assert.deepEqual(errors,[])
      console.log('PASS management',companion?'companion':'main',mobile?'mobile':'desktop',management)
      return
    }
    if(preview){
      await page.getByText('历史内容',{exact:true}).waitFor()
      if(mobile)await button('重新加载').click()
      await page.getByRole('status').filter({hasText:'加载模型中'}).waitFor()
      const input=page.getByLabel('平台消息',{exact:true})
      await input.fill(draft)
      if(!mobile)await button('发送').click()
      assert.equal(sends,0)
      release()
      await button('模型，DeepSeek Flash').waitFor()
      if(mobile)assert.equal(await input.inputValue(),draft)
      else await page.getByText('模拟回复完成',{exact:true}).waitFor()
      assert.equal(sends,mobile?0:1)
      assert.equal(loads,mobile?2:1)
      assert.deepEqual(errors,[])
      console.log('PASS preview',companion,mobile)
      return
    }
    const projectButton=button(name==='hermes'?'选择工作目录':'选择项目')
    await projectButton.waitFor()
    assert.equal(await page.locator('.external-side .quick-trigger').count(),0)
    await account({})
    await projectButton.click()
    await panelButton('添加已有项目').click()
    await panelButton(root.name).click()
    await panelButton(folder.name).waitFor()
    assert.equal(await panel.getByText('创建新项目').count(),0)
    const query=panel.getByLabel('搜索当前目录')
    await query.fill('不存在')
    await query.press('Enter')
    await panel.getByText('没有匹配的文件夹').waitFor()
    assert.equal(await panelButton(folder.name).count(),0)
    await query.fill('已有')
    await panelButton(folder.name).click()
    await panelButton('将此文件夹添加为项目').waitFor()
    await query.fill('不存在')
    assert.equal(await panelButton('将此文件夹添加为项目').count(),0)
    await panel.getByLabel('清空搜索').click()
    await panelButton('将此文件夹添加为项目').click()
    await panelButton('在所选项目中新建会话').click()
    await page.getByLabel('平台消息').waitFor()
    await list()
    await account({模型:info.model,供应商:info.provider,会话总用量:'12,345 tokens',
      上下文已用:'0 tokens',上下文容量:'64,000 tokens'})
    await projectButton.click()
    const search=panel.getByLabel('搜索项目')
    await search.fill('无此项目')
    await panel.getByText('没有匹配的项目').waitFor()
    await search.fill('已有')
    await panel.getByRole('button',{name:/已有目录/}).click()
    await panelButton('在所选项目中新建会话').click()
    await page.getByLabel('平台消息').waitFor()
    await list()
    await account({})
    await button('新建会话').click()
    {
      const input=page.getByLabel('平台消息',{exact:true})
      await input.fill('保留这段草稿')
      await button('模型，DeepSeek Flash').click()
      const picker=page.getByRole('dialog',{name:'选择模型'})
      await picker.getByLabel('搜索模型或供应商').fill('Pro')
      if(desktop)page.once('dialog',dialog=>dialog.accept())
      await picker.getByRole('button',{name:'DeepSeek Pro',exact:true}).click()
      await button('模型，DeepSeek Pro').waitFor()
      assert.equal(await input.inputValue(),'保留这段草稿')
      await button('思考强度，低思考').click()
      await button('高思考').click()
      await button('思考强度，高思考').waitFor()
      assert.equal(await input.inputValue(),'保留这段草稿')
      await input.fill('')
    }
    await checkComposer(page,mobile)
    const tools=page.locator('.phone-message--tool')
    const toggle=tools.locator('summary,button').first()
    const detail=tools.getByText('运行命令失败',{exact:true})
    assert.equal(await detail.isVisible(),false)
    await toggle.click()
    await detail.waitFor()
    await toggle.click()
    await detail.waitFor({state:'hidden'})
    const input=page.getByLabel('平台消息',{exact:true})
    await input.fill('保留这段草稿')
    await button('采用').evaluate(el=>{el.click();el.click()})
    await page.getByText('已收到快捷回复',{exact:true}).waitFor()
    assert.equal(await input.inputValue(),'保留这段草稿')
    assert.equal(await button('采用').count(),0)
    await button('思考强度，高思考').click()
    await button('低思考').click()
    await button('取消预选').click()
    await button('思考强度，高思考').click()
    await button('低思考').click()
    await button('取消预选').waitFor()
    const active=views.get(rows.at(-1).id)
    assert.equal(active.effortValue,'high')
    active.running=rows.at(-1).running=false
    active.revision++
    await button('发送').click()
    await page.getByText('已使用预选设置',{exact:true}).waitFor()
    if(!companion){
      await button('快速切换会话').click()
      await button('全部会话').click()
      await page.locator('.quick-row').filter({hasText:'另一平台的历史会话'}).waitFor()
      await button('关闭常用会话').click()
    }
    assert.deepEqual(selected,[added.key,added.key,undefined])
    assert.equal(switches,1)
    assert.equal(sends,3)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.deepEqual(errors,[])
    console.log('PASS',companion?'companion':'main',mobile?'mobile':'desktop',name,'projects, account, auto-connect and composer')
  }finally{
    if(errors.length)console.error(errors)
    await page.close()
  }
}

const browser=await chromium.launch({channel:'chrome'})
try{
  if(process.env.HERMES_PROVIDER_SMOKE==='1'||process.env.HERMES_INSPECTION_SMOKE==='1'){
    for(const companion of [false,true])for(const mobile of [false,true]){
      for(const desktop of [true,false])await scene(browser,companion,mobile,'hermes',false,'',undefined,undefined,desktop)
    }
  }else if(process.env.HERMES_P2C_SMOKE==='1'){
    for(const companion of [false,true])for(const mobile of [false,true]){
      for(const theme of ['light','dark']){
        await scene(browser,companion,mobile,'hermes',false,'',undefined,{theme,requests:[]})
      }
    }
  }else if(process.env.HERMES_P2B_SMOKE==='1'){
    for(const companion of [false,true])for(const mobile of [false,true]){
      for(const theme of ['light','dark'])for(const desktop of [true,false]){
        await scene(browser,companion,mobile,'hermes',false,'',{theme,desktop,changes:[],sends:0})
      }
    }
  }else if(process.env.HERMES_P0_SMOKE==='1'||process.env.HERMES_P2_SMOKE==='1'){
    for(const companion of [false,true])for(const mobile of [false,true])await scene(browser,companion,mobile,'hermes')
  }else if(process.env.AGENT_MANAGEMENT_SMOKE==='1'){
    for(const companion of [false,true])for(const mobile of [false,true]){
      await scene(browser,companion,mobile,'deepseek',false,'workspace')
      if(companion)await scene(browser,true,mobile,'deepseek',false,'home')
    }
    for(const mobile of [false,true])await scene(browser,false,mobile,'deepseek',false,'codex')
    for(const mobile of [false,true])await scene(browser,true,mobile,'deepseek',false,'platforms')
  }else for(const companion of [false,true])for(const mobile of [false,true]){
    await scene(browser,companion,mobile,'deepseek',true)
    for(const name of ['hermes','deepseek','antigravity'])await scene(browser,companion,mobile,name)
  }
}finally{await browser.close()}
