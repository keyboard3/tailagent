import {fixture} from './test/platform-fixture.mjs'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {createOwnerHost} from './src/owner-host.mjs'
await mkdir(join(process.cwd(),'.tmp','screens'),{recursive:true})
const root=await mkdtemp(join(process.cwd(),'.tmp/phone-lab-')),home=join(root,'.codex'),cwd=join(root,'project')
await mkdir(home); await mkdir(cwd)
await mkdir(join(cwd,'移动端项目'))
const env={CODEX_HOME:home,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,TMPDIR:root,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.platform==='win32'?join(process.env.SystemRoot,'System32'):'/usr/bin:/bin:/usr/sbin',NO_PROXY:'127.0.0.1,localhost',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,name,ms=12000)=>{const end=Date.now()+ms;do{const val=fn();if(val)return val;await sleep(40)}while(Date.now()<end);throw Error('timeout '+name)}
const calls=[]
const mock=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url.endsWith('/responses')){res.writeHead(404);res.end();return}
  let raw='';for await(const b of req)raw+=b
  const body=JSON.parse(raw)
  const rid='r'+(calls.length+1)
  console.log('offline fixture',rid,body.model,'steer included?',raw.includes('blue-otter'))
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
  let seq=0
  const emit=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:seq++,...data})+'\n\n')
  const response={id:rid,object:'response',created_at:Math.floor(Date.now()/1000),model:body.model,output:[],status:'in_progress'}
  emit('response.created',{response})
  let text=''
  const item={type:'message',id:'msg_'+rid,role:'assistant',status:'completed',content:[]}
  const partial=delta=>{
    if(!text)emit('response.output_item.added',{output_index:0,item:{...item,status:'in_progress'}})
    text+=delta
    emit('response.output_text.delta',{output_index:0,content_index:0,item_id:item.id,delta})
  }
  const finish=()=>{
    if(!text)partial('fixture '+rid)
    item.content=[{type:'output_text',text,annotations:[]}]
    emit('response.output_item.done',{output_index:0,item})
    emit('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:20,output_tokens:3,total_tokens:23}}})
    res.end()
  }
  calls.push({finish,partial,model:body.model,steered:raw.includes('blue-otter')})
})
mock.listen(0,'127.0.0.1');await once(mock,'listening')
await writeFile(join(home,'config.toml'),[
 'model_provider = "fixture"','model = "gpt-5.4"','check_for_update_on_startup = false','thread_unload_delay_secs = 1',
 '[analytics]','enabled = false','[model_providers.fixture]','name = "Local offline fixture"',
 'base_url = "http://127.0.0.1:'+mock.address().port+'/v1"','wire_api = "responses"','request_max_retries = 0','stream_max_retries = 0','requires_openai_auth = false','supports_websockets = false'
].join('\n'))
import {createOwnerMode} from './src/owner-mode.mjs'
import {createOwnerClient} from './src/owner-client.mjs'
import {createOwnerSession} from './src/owner-session.mjs'
import {createWebProcess} from './src/web-process.mjs'
import {mobileServer} from './src/http.mjs'
import {randomUUID} from 'node:crypto'
const executable=process.argv[2]
const lab=process.argv.includes('--show')
const ui=process.argv.includes('--ui')
const computer=createOwnerClient({executable,cwd,env})
let server,owner,web,running=true,opened=false,createdId,firstReceipt
try{
await computer.start()
const start=await computer.request('thread/start',{cwd,ephemeral:false,sandbox:'read-only',approvalPolicy:'never',modelProvider:'fixture'})
assert.equal(start.modelProvider,'fixture')
const id=start.thread.id
await computer.request('turn/start',{threadId:id,input:[{type:'text',text:'看看手机上接管会话的效果。'}]})
await wait(()=>calls.length,'seed')
if(ui)calls[0].partial(':::question_for_user{}\n\n想先看哪一项？\n\n1. 查看实时输出\n2. 检查会话列表\n\n:::')
calls[0].finish();await sleep(550)
await computer.request('thread/name/set',{threadId:id,name:'优化移动端的会话体验'})
await computer.close()
const probe=createOwnerHost({getUser:()=>({homedir:root}),env:{USERPROFILE:root}})
const host={platform:'win32',owners:probe.owners,inspect:async()=>({running,executable,instance:running?'synthetic':null}),
  requestQuit:async info=>{assert.equal(info.instance,'synthetic');running=false;return {requested:true}},reopen:async()=>{opened=true;running=true}}
const acct={userId:'fake-user',accountId:'fake-workspace',sessionId:'isolated'}
const row={id,cwd,source:'vscode',ephemeral:false,parentThreadId:null,status:{type:'notLoaded'},section:null,name:'优化移动端的会话体验',updatedAt:Math.trunc(Date.now()/1000),project:'MobiDesk'}
const scope='m'.repeat(43)
const gateway={ownerDesktopReady:async matches=>{
  assert.ok(matches(acct));await sleep(300);return {ready:true,desktopScope:scope}
},scope:async()=>({scope}),ownerIdentity:async()=>acct,forScope:()=>({
  history:async target=>({turns:[{id:'t',status:'completed',items:[{kind:'user',id:'i',text:target===createdId?'手机新建的第一条消息':'看看手机上接管会话的效果。'},{kind:'answer',id:'a',text:'消息已经同步到电脑。'}]}],writable:true,scope}),
  list:async()=>({threads:[...(createdId?[{...row,id:createdId,title:"刚刚新建的会话"}]:[]),{...row,title:row.name}],projects:[],nextCursor:null,scope}),
  replies:async()=>({replies:[],scope}),projects:async()=>({projects:[],scope})
})}
let inspections=0,labSession
const cross=fixture(root)
owner=createOwnerMode({platforms:cross.platforms,host,gateway,env,cwd,verify:async()=>acct,receipts:async()=>true,
  handoff:{idle:async()=>({idle:++inspections>1,reason:'正在等电脑上的最后一项任务完成。'}),retry:lab||ui?5000:80},
  makeSession:opts=>{
    const session=createOwnerSession({...opts,projectOptions:{roots:[cwd],scratchBase:join(root,'scratch')},lookup:async(client,targetAccount,target)=>{
    assert.deepEqual(targetAccount,acct)
    const {data}=await client.request('thread/list',{sourceKinds:['vscode','cli','exec'],limit:100,modelProviders:[],archived:false,useStateDbOnly:true})
    return data.filter(t=>t.cwd===cwd&&(!target||t.id===target)).map(t=>({...t,name:t.id===id?row.name:'刚刚新建的会话'}))
  },directory:join(root,'receipts'),legacy:join(root,'legacy')})
    if(ui)session.accountInfo=async()=>({name:null,email:'relay+mobile@example.test',plan:'plus',workspace:'个人',limits:[{name:'Codex',windows:[
      {kind:'primary',durationMins:300,remainingPercent:82,resetsAt:Math.floor(Date.now()/1000)+7000},
      {kind:'secondary',durationMins:10080,remainingPercent:54,resetsAt:Math.floor(Date.now()/1000)+370000}]}]})
    labSession=session
    return session
  }})
const real=owner.request
owner.request=async(...args)=>{args[2].local=false;args[2].principal={key:'fixture',recheck:async()=>true}
  try{
    const result=await real(...args)
    if(args[0]==='/threads'&&args[1]&&result?.state==='accepted'){
      createdId=result.threadId
      firstReceipt=args[1].clientId
    }

    return result
  }catch(e){console.log('failure',args[0].split('/')[1],e.message,e.rpcCode||'');throw e}}
web=createWebProcess({windows:true})
assert.ok(await web.restart())
server=mobileServer(gateway,{owner,windows:true,web})
server.listen(lab?44872:0,'127.0.0.1');await once(server,'listening')
const origin='http://127.0.0.1:'+server.address().port
if(ui){
  const {chromium}=await import('playwright')
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try{
    const page=await browser.newPage({viewport:{width:390,height:820},isMobile:true,hasTouch:true,locale:'zh-CN'})
    const errors=[]
    page.on('pageerror',err=>errors.push(String(err)))
    page.setDefaultTimeout(18000)
    const shot=name=>page.screenshot({path:'.tmp/screens/v18-'+name+'.jpg',quality:90})
    await page.goto(origin)
    await page.locator('.owner-new').first().click()
    await page.getByRole('button',{name:'接管并打开新建草稿'}).waitFor()
    assert.equal(inspections,0)
    await page.getByRole('button',{name:'关闭设备控制'}).click()
    await page.locator('.owner-switch:not(.owner-new)').first().click()
    const button=name=>page.getByRole('button',{name,exact:true})
    await button('接管电脑').waitFor()
    await shot('45-claim')
    await button('接管电脑').click()
    await button('取消等待').waitFor()
    await page.getByText('正在等电脑上的最后一项任务完成。').waitFor()
    await shot('46-progress')
    await page.reload()
    await button('交还电脑').waitFor()
    assert.equal(inspections,2)
    if(!await page.locator('.phone-navigation').isVisible())await button('最近会话').click()
    await page.locator('.phone-thread').first().waitFor()
    await page.locator('.account-trigger').click()
    await page.locator('.usage-track').first().waitFor()
    await page.locator('.account-fields').getByText('relay+mobile@example.test',{exact:true}).waitFor()
    assert.ok(!(await page.locator('.account-fields').innerText()).includes('•••'))
    assert.equal(await page.locator('.account-summary strong').innerText(),'relay+mobile@example.test')
    assert.equal(await page.evaluate(()=>[localStorage,sessionStorage].some(store=>JSON.stringify(store).includes('relay+mobile@example.test'))),false)
    await shot('47-account')
    await button('关闭账号与用量').click()
    await page.locator('.pin-button').first().click()
    await page.locator('.phone-group h3').getByText('已置顶').waitFor({timeout:5000})
    await page.locator('.phone-folder-toggle').first().click()
    await page.locator('.phone-folder-thread').first().waitFor()
    await shot('48-pinned')
    await page.locator('.pin-button.is-pinned').click()
    await page.locator('.phone-group h3').getByText('最近会话').waitFor()
    await page.locator('.pin-button:not(.is-pinned)').click()
    await page.locator('.phone-group h3').getByText('已置顶').waitFor()
    await page.locator('.phone-folder-thread').first().click()
    await page.locator('.model-trigger').click()
    await page.locator('.picker-option').first().waitFor()
    await shot('49-picker')
    await page.locator('.picker-option').first().click()
    await page.locator('.effort-trigger').click()
    await page.locator('.picker-option').first().waitFor()
    await button('关闭选择面板').click()
    const draft=page.getByLabel('会话草稿')
    await draft.fill('已有草稿')
    const card=page.locator('.phone-questions')
    assert.equal(await card.getByRole('button',{name:'提交回答'}).count(),0)
    assert.equal(await draft.inputValue(),'已有草稿')
    assert.equal(calls.length,1)
    await shot('50-cards')
    await card.getByRole('button',{name:'检查会话列表'}).evaluate(el=>{el.click();el.click()})
    await page.locator('.phone-local').waitFor({timeout:1200})
    assert.equal(await draft.inputValue(),'已有草稿')
    await wait(()=>calls.length>1,'stream request')
    await button('停止当前轮次').waitFor()
    await page.getByText('实时连接',{exact:true}).waitFor()
    await page.locator('.question-replies dd').getByText('检查会话列表',{exact:true}).waitFor()
    await page.getByText('已回答 · 检查会话列表',{exact:true}).waitFor()
    assert.equal(await draft.inputValue(),'已有草稿')
    assert.equal(await page.locator('.phone-local').count(),0)
    await page.locator('.phone-activity').getByText('正在处理',{exact:true}).waitFor()
    await shot('50-processing')
    const event={threadId:id,turnId:labSession.active.get(id)}
    const item={id:'public-step',type:'agentMessage',phase:'commentary',text:''}
    labSession.event('item/started',{...event,item})
    labSession.event('item/agentMessage/delta',{...event,itemId:item.id,delta:'正在检查项目里的会话列表。'})
    await page.getByText('正在检查项目里的会话列表。',{exact:true}).last().waitFor({timeout:2500})
    await page.locator('.phone-activity').getByText('正在更新进度',{exact:true}).waitFor()
    await page.locator('.phone-activity').getByText('1 条进度',{exact:true}).waitFor()
    await shot('50-progress')
    const track=(type,id,status)=>labSession.event('item/'+(status?'completed':'started'),{...event,item:{type,id,status,command:'DO_NOT_DISPLAY'}})
    track('commandExecution','cmd1')
    track('webSearch','web1')
    await page.locator('.tool-activity summary').getByText('2 个执行中').waitFor()
    await page.locator('.tool-activity summary').click()
    await page.getByText('运行命令 × 1',{exact:true}).waitFor()
    await shot('50-tools')
    track('commandExecution','cmd1','completed')
    track('webSearch','web1','completed')
    assert.ok(!(await page.locator('.phone-main').innerText()).includes('DO_NOT_DISPLAY'))
    await button('最近会话').click()
    await page.locator('.account-trigger').click()
    await page.locator('.send-times summary').click()
    await page.locator('.send-times').getByText(/其中 Relay 处理 [0-9]+ 毫秒/).waitFor()
    await page.locator('.send-times').getByText(/从点击到页面显示首条进度/).waitFor()
    await shot('50-latency')
    await button('关闭账号与用量').click()
    await button('最近会话').click()
    labSession.event('item/completed',{...event,item:{...item,moderation:{display:{mode:'hide'}}}})
    await page.locator('.phone-progress-note').waitFor({state:'detached'})
    console.log('PASS public progress, count and stream removal')
    const received=labSession.onRequest('item/tool/requestUserInput',{
      threadId:id,turnId:labSession.active.get(id),
      questions:[{id:'scope',question:'需要查看哪些内容？',isOther:true,options:[
        {label:'只看回复',description:'专注阅读正文'},{label:'包含进度',description:'显示过程与回复'}]}]})
    await page.locator('.phone-answer-option').first().waitFor({timeout:2500})
    assert.equal(await button('提交回答').count(),0)
    await page.locator('.phone-activity').getByText('等待你处理',{exact:true}).waitFor()
    await shot('55-question')
    await page.locator('.phone-answer-option').first().click()
    assert.deepEqual((await received).answers.scope.answers,['只看回复'])
    await button('提交回答').waitFor({state:'hidden'})
    await sleep(300)
    const t0=Date.now()
    calls[1].partial('第一段已经到了')
    await page.getByText('第一段已经到了',{exact:true}).waitFor({timeout:2200})
    console.log('first visible before finish',Date.now()-t0,'ms')
    calls[1].partial('，继续输出。')
    const streamed=page.getByText('第一段已经到了，继续输出。',{exact:true})
    await streamed.waitFor({timeout:2200})
    await page.locator('.phone-activity').getByText('正在回答',{exact:true}).waitFor()
    await page.reload()
    await streamed.waitFor()
    assert.equal(await streamed.count(),1)
    await shot('51-live')
    calls[1].partial('\n\n'+Array.from({length:26},(_,i)=>'第 '+(i+1)+' 行，用来核对沉浸阅读和滚动位置。').join('\n\n'))
    await page.getByText('第 26 行',{exact:false}).waitFor()
    calls[1].finish()
    await button('停止当前轮次').waitFor({state:'hidden'})
    await page.locator('.phone-finished').waitFor()
    assert.equal(await page.locator('.phone-activity').count(),0)
    assert.equal(await streamed.count(),1)
    assert.equal(await page.locator('.phone-reading').count(),0)
    await draft.focus()
    await page.mouse.move(160,380)
    await page.mouse.wheel(0,-150)
    await sleep(300)
    assert.equal(await page.locator('.phone-reading').count(),0)
    await draft.blur()
    const cdp=await page.context().newCDPSession(page)
    const touch=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:155,y}]:[]})
    await touch('touchStart',320)
    await touch('touchMove',380)
    await touch('touchMove',465)
    await touch('touchEnd')
    await page.locator('.phone-reading').waitFor()
    await sleep(650)
    await shot('52-immersive')
    await page.touchscreen.tap(155,385)
    await page.locator('.phone-reading').waitFor({state:'detached'})
    await sleep(300)
    await shot('53-restored')
    await draft.fill('保留我的未发送草稿')
    await draft.blur()
    const position=()=>page.locator('.phone-timeline').evaluate(node=>node.scrollTop)
    const savedPosition=await position()
    await page.reload()
    await button('最新消息').waitFor()
    await sleep(350)
    assert.ok(Math.abs(await position()-savedPosition)<12,'restore reading position')
    assert.equal(await draft.inputValue(),'保留我的未发送草稿')
    await button('最近会话').click()
    const switchPlatform=async name=>{
      await button('切换平台').click()
      await button(name).waitFor()
      if(name==='Hermes')await shot('70-platforms')
      await button(name).click()
    }
    await switchPlatform('Hermes')
    await page.locator('.ext-row').first().click()
    await page.getByText('上一条问题',{exact:true}).waitFor()
    const field=page.getByLabel('平台消息')
    await field.fill('仅属于 Hermes 的草稿')
    await field.blur()
    await sleep(300)
    await page.locator('.ext-timeline').evaluate(el=>{el.scrollTop=500})
    await sleep(120)
    await shot('71-hermes')
    await button('会话列表').click()
    await switchPlatform('DeepSeek Harness')
    await page.locator('.ext-row').first().click()
    await field.waitFor()
    assert.equal(await field.inputValue(),'')
    assert.equal(await page.getByText('上一条问题',{exact:true}).count(),0)
    await field.fill('独立测试消息')
    await button('发送').click()
    await page.getByText('收到，正在处理。',{exact:true}).waitFor()
    await shot('72-dsh')
    await button('会话列表').click()
    await switchPlatform('Hermes')
    await field.waitFor()
    await sleep(250)
    assert.equal(await field.inputValue(),'仅属于 Hermes 的草稿')
    assert.ok(Math.abs(await page.locator('.ext-timeline').evaluate(el=>el.scrollTop)-500)<10,'restore Hermes scroll')
    await page.reload()
    await field.waitFor()
    assert.equal(await field.inputValue(),'仅属于 Hermes 的草稿')
    await button('会话列表').click()
    await switchPlatform('DeepSeek Harness')
    await button('停止当前轮次').click()
    await page.getByText('已停止',{exact:true}).waitFor()
    await button('会话列表').click()
    await switchPlatform('Codex')
    await button('最新消息').waitFor()
    assert.equal(await draft.inputValue(),'保留我的未发送草稿')
    assert.equal(cross.events.filter(e=>e.method==='session/prompt').length,1)
    assert.equal(calls.length,2)
    console.log('PASS cross-platform change, draft and bookmark isolation, reload, cancel, Codex retained')
    await button('最新消息').click()
    await button('最新消息').waitFor({state:'hidden'})
    await page.setViewportSize({width:320,height:650})
    await sleep(250)
    assert.equal(await page.locator('.phone-workspace').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
    await page.setViewportSize({width:390,height:820})
    console.log('PASS pinned, picker, draft, account fixture, before-finish stream, reload, typing guard, touch hide/reveal')
    await button('最近会话').click()
    await page.locator('.phone-folder-add').first().click()
    await button('选择项目').getByText('project',{exact:true}).waitFor()
    const first=page.getByLabel('新会话草稿')
    await first.fill('手机新建的第一条消息')
    await page.reload()
    await first.waitFor()
    assert.equal(await first.inputValue(),'手机新建的第一条消息')
    await button('选择项目').click()
    await shot('56-projects')
    assert.equal(await button('创建新项目').count(),0)
    await button('添加已有项目').click()
    await page.locator('.project-sheet .project-list button').first().click()
    const folderQuery=page.getByLabel('搜索当前目录')
    await folderQuery.fill('不存在')
    await page.getByText('没有匹配的文件夹').waitFor()
    await folderQuery.fill('移动')
    await page.locator('.project-sheet .project-list button').filter({hasText:'移动端项目'}).click()
    await button('将此文件夹添加为项目').click()
    await button('选择项目').getByText('移动端项目',{exact:true}).waitFor()
    assert.equal(await first.inputValue(),'手机新建的第一条消息')
    await button('选择项目').click()
    await page.locator('.actions button').filter({hasText:'临时会话'}).click()
    await page.getByText('不关联项目，聊天记录仍会保留。').waitFor()
    await button('选择项目').click()
    await page.locator('.project-list button[aria-pressed]').filter({hasText:'project'}).filter({hasNotText:'移动端项目'}).first().click()
    console.log('PASS mobile register real empty project, reuse, scratch and draft isolation')
    await shot('57-draft')
    await button('创建并发送').click()
    await page.locator('.new-sending').getByText('手机新建的第一条消息',{exact:true}).waitFor({timeout:1200})
    await wait(()=>calls.length>=3,'create first turn')
    await button('停止当前轮次').waitFor()
    assert.ok(createdId&&createdId!==id)
    const previousWeb=web.pid
    calls[2].partial('新会话正在执行')
    await page.getByText('新会话正在执行',{exact:true}).waitFor()
    assert.ok(await web.restart())
    assert.notEqual(web.pid,previousWeb)
    calls[2].partial('，网页服务已经重启。')
    await page.getByText('新会话正在执行，网页服务已经重启。',{exact:true}).waitFor()
    await page.reload()
    await page.getByText('新会话正在执行，网页服务已经重启。',{exact:true}).waitFor()
    assert.equal(calls.length,3)
    await shot('58-web-restarted')
    calls[2].partial('\n\n我建议下一步补充测试。')
    await page.getByText('我建议下一步补充测试。',{exact:true}).waitFor()
    assert.equal(await button('同意').count(),0)
    calls[2].finish()
    await button('停止当前轮次').waitFor({state:'hidden'})
    await draft.fill('保留我的草稿')
    await button('同意').waitFor()
    const quick = button('快速切换会话')
    await quick.click()
    const panel = page.getByRole('dialog',{name:'常用会话'})
    await panel.waitFor()
    await shot('58-quick')
    assert.equal(await panel.locator('.quick-row .codex').count(),1)
    assert.equal(await panel.locator('.quick-row .hermes').count(),1)
    assert.equal(await panel.locator('.quick-row .deepseek').count(),1)
    await panel.locator('.quick-row .codex').first().click()
    await page.locator('.phone-turn').first().waitFor()
    assert.notEqual(await draft.inputValue(),'保留我的草稿')
    await quick.click()
    await panel.locator('.previous').first().click()
    await button('同意').waitFor()
    assert.equal(await draft.inputValue(),'保留我的草稿')
    assert.equal(calls.length,3)
    console.log('PASS quick switch to earlier thread and back, draft retained')
    await shot('58-agree')
    assert.equal(await page.locator('.phone-header h1, .phone-message--answer .phone-byline, .phone-message--user .phone-byline:not([role="status"])').count(),0)
    const checkRails=async (user,answer)=> {
      for(const [selector,side] of [[user,'right'],[answer,'left']]){
        const rail=await page.locator(selector).first().evaluate((el,side)=>{
          const style=getComputedStyle(el,'::before')
          return [style[side],style.width,style.content]
        },side)
        assert.equal(rail[2],'none')
        if(side==='right')assert.notEqual(await page.locator(selector+' :is(.phone-user-bubble,.user-bubble)').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)')
      }
    }
    await checkRails('.phone-message--user','.phone-message--answer')
    for (const width of [320,360,390,430]){
      await page.setViewportSize({width,height:820})
      await sleep(120)
      await quick.click()
      await panel.waitFor()
      assert.ok(await panel.evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight}))
      await page.keyboard.press('Escape')
      await panel.waitFor({state:'hidden'})
      assert.ok(await page.locator('.phone-tools').evaluate(el=>el.scrollWidth<=el.clientWidth))
      const dims=await page.locator('.phone-header').evaluate(el=>[el.offsetHeight,el.scrollWidth,el.clientWidth])
      assert.ok(dims[0] <= 56 && dims[1] <= dims[2], JSON.stringify({width,dims}))
    }
    await page.setViewportSize({width:390,height:820})
    await page.evaluate(()=>document.documentElement.dataset.theme='dark')
    await shot('58-dark')
    await page.evaluate(()=>document.documentElement.dataset.theme='light')
    console.log('PASS compact header and message colors without rails, 320–430px')
    await button('同意').evaluate(el=>{el.click();el.click()})
    await wait(()=>calls.length===4,'quick agree')
    await page.locator('.phone-turn .phone-message--user').getByText('同意：我建议下一步补充测试。',{exact:true}).waitFor()
    assert.equal(await draft.inputValue(),'保留我的草稿')
    calls[3].finish()
    await button('停止当前轮次').waitFor({state:'hidden'})
    assert.equal(calls.length,4)
    assert.equal(await button('同意').count(),0)
    console.log('PASS quick agree preserves draft and prevents double clicks')
    await button('交还电脑').click()
    await button('确认交还电脑').click()
    await page.locator('.phone-workspace').waitFor({state:'detached'})
    await page.locator('.workspace').getByText('手机新建的第一条消息',{exact:true}).first().waitFor()
    await sleep(250)
    await shot('59-return')
    assert.equal(await page.locator('.conversation-heading h2, .answer-mark, .answer-body > .message-byline').count(),0)
    await checkRails('.user-message','.answer-message')
    await button('快速切换会话').click()
    await panel.waitFor()
    await page.mouse.click(302,100)
    await panel.waitFor({state:'hidden'})
    console.log('PASS desktop control conversation heading and speaker indicators')
    console.log('PASS create, first message, live web replacement and desktop restore')
    assert.equal(opened,true)
    await page.locator('.workspace .mobile-menu:visible').last().click()
    await page.locator('.owner-new:visible').first().click()
    await shot('60-confirm')
    assert.equal(running,true)
    await button('接管并打开新建草稿').click()
    await page.getByLabel('新会话草稿').waitFor()
    assert.equal(await page.getByLabel('新会话草稿').inputValue(),'')
    assert.equal(calls.length,4)
    assert.equal(running,false)
    console.log('PASS desktop new conversation after confirmed takeover, no auto-send')
    await button('交还电脑').click()
    await button('确认交还电脑').click()
    await page.locator('.phone-workspace').waitFor({state:'detached'})
    await page.locator('.workspace').waitFor()
    assert.equal(running,true)
    assert.deepEqual(errors,[])
    console.log('PASS mobile UI, no code, automatic takeover after reload and release')
  }catch(error){const p=browser.contexts()[0]?.pages()[0];if(p)await p.screenshot({path:".tmp/screens/v18-54-fail.jpg"});throw error}finally{await browser.close()}
}else if(lab){
  console.log('READY')
  await new Promise(resolve=>{let timer=setTimeout(resolve,1200000);process.on('SIGINT',()=>{clearTimeout(timer);resolve()})})
}else{
  let cookie='',generation
  async function call(path,body,status=200){
    const headers={'X-Mobile-Request':'1',Origin:origin,'Content-Type':'application/json',cookie,'X-Owner-Generation':generation||''}
    const r=await fetch(origin+'/api/owner'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify({...body,generation}):undefined})
    if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
    const data=await r.json()
    assert.equal(r.status,status,path+' '+data.message)
    if(path==='/status')generation=data.generation
    return data
  }
  assert.equal((await call('/status')).mode,'desktop')
  await call('/claim',{});assert.equal((await call('/status')).paired,true)
  await call('/take',{automatic:true});assert.equal((await call('/status')).mode,'waiting')
  for(let i=0;i<120;i++){const s=await call('/status');if(s.mode==='phone')break;assert.notEqual(s.phase,'failed',s.message);await sleep(100)}
  assert.equal(inspections,2)
  assert.equal((await call('/status')).mode,'phone')
  const path='/threads/'+id
  let d=await call(path);console.log('read detail',d.turns.length,d.turns.at(-1)?.status,d.blocked)
  const models=(await call('/models')).models
  const model=models.find(x=>x.efforts.includes('medium'))
  const expectedTurnId=d.turns.at(-1)?.id??null
  await call(path,{action:'settings',expectedTurnId,model:model.id,effort:'medium'})
  d=await call(path);assert.equal(d.settings.model,model.id);assert.equal(d.settings.reasoningEffort,'medium')
  const clientId=randomUUID()
  const sent=await call(path,{action:'send',expectedTurnId,text:'lab command',clientId})
  await wait(()=>calls.length>=2,'first model')
  d=await call(path);assert.equal(d.activeId,sent.turnId);console.log('active',!!d.activeId,'visible clientId',d.turns.some(t=>t.items.some(i=>i.clientId===clientId)))
  await call('/release',{},409)
  await call(path,{action:'steer',turnId:randomUUID(),text:'wrong turn',clientId:randomUUID()},409)
  await call(path,{action:'steer',turnId:d.activeId,text:'blue-otter',clientId:randomUUID()})
  calls[1].finish();await wait(()=>calls.length>=3,'after steering');assert.ok(calls[2].steered)
  await call(path,{action:'interrupt',turnId:d.activeId})
  for(let i=0;i<25;i++){d=await call(path);if(!d.activeId)break;await sleep(100)}
  console.log('after interrupt',d.activeId,d.turns.at(-1).status,d.blocked)
  assert.equal(d.activeId,null)
  assert.equal(d.turns.at(-1).status,'interrupted')
  const {projects}=await call('/projects')
  assert.equal(projects.length,1)
  const firstBody={clientId:randomUUID(),text:'新的首条消息',projectKey:projects[0].key,model:model.id,effort:'medium'}
  const fresh=await call('/threads',firstBody)
  assert.equal(fresh.state,'accepted',fresh.message)
  await wait(()=>calls.length>=4,'creation')
  assert.equal(calls[3].model,model.id)
  calls[3].finish()
  await sleep(750)
  const receipt=await call('/creations/'+firstBody.clientId)
  assert.equal(receipt.threadId,fresh.threadId)
  assert.equal((await call('/threads',firstBody)).threadId,fresh.threadId)
  assert.equal(calls.length,4)
  const after=await call('/threads/'+fresh.threadId)
  assert.ok(after.turns[0].items.some(x=>x.clientId===firstBody.clientId))
  const result=await call('/release',{reopen:true})
  assert.ok(result.ready&&result.sameAccount&&result.desktopScope===scope)
  assert.equal(opened,true);assert.equal((await call('/status')).mode,'desktop')
  assert.deepEqual(await probe.owners(id),[])
  console.log('PASS automatic handoff with actual Codex stdio + HTTP, synthetic identity/desktop/tasks and local model')
}
}finally{
  server?.closeAllConnections();server?.close();await web?.close()
  if(computer.alive)await computer.close()
  mock.closeAllConnections();mock.close()
  try{await owner?.close()}catch{}
  if(!lab)process.exitCode??=0
}
