// Run after npm run build. All history and submissions stay in this fixture.
import {chromium,devices} from 'playwright';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {mobileServer} from '../src/http.mjs';

await mkdir('.tmp',{recursive:true});
const records=await mkdtemp('.tmp/smoke-');
const key='x'.repeat(22);
const id=randomUUID(), threads=[{id,canPin:false,pinned:false,projectKey:key,title:'测试跨端对话'.repeat(30),project:'Mobile'.repeat(15),updatedAt:Date.now()/1000}];
const turns=[{id:'a',status:'completed',items:[
  {id:'1',kind:'user',text:'这个项目目前的进展如何？'.repeat(90)},
  {id:'card',kind:'answer',text:'',questions:[
    {key:'first',title:'什么时候收起？',options:['滚动时','空闲时']},
    {key:'second',title:'什么时候收起？',options:['滚动时','空闲时']},
    {key:'free',title:'怎样显示？',options:[]},
    {key:'pending',title:'其他需求',options:['保留现状','<script>bad()</script>','长内容'.repeat(40)]}
  ]},
  {id:'qa',kind:'user',text:'fallback',replies:[
    {key:'first',question:'什么时候收起？',answer:'滚动时'},
    {key:'second',question:'什么时候收起？',answer:'空闲时'},
    {key:'free',question:'怎样显示？',answer:'点空白 <b>不解析 HTML</b>'}
  ]},
  {id:'2',kind:'progress',text:'已核对会话，正在验证移动端。'},
  ...Array.from({length:20},(_,i)=>({id:'tool-'+i,kind:'tool',text:'终端命令'})),
  {id:'4',kind:'answer',text:'**已完成**移动端设计。\n\n![图片](https://example.org/x) <script>bad()</script>'}
]}];
let count=0;
let modelReads=0;
const settings={model:'fixture-model',reasoningEffort:'high'};
const models=[{id:'fixture-model',displayName:'Fixture Model',efforts:['low','high']}];
const moves=[];
const projects=[{key,name:'移动工作台'}];
const server=mobileServer({
  projects:async()=>({projects}),
  projectThreads:async k=>{
    assert.equal(k,key);
    return {threads,nextCursor:null};
  },
  pin:async (target,pinned)=>{
    assert.equal(target,id);
    moves.push(pinned);
    threads[0].pinned=pinned;
    return {state:'confirmed',pinned};
  },
  replies:async()=>({now:Date.now(),replies:[]}),
  list:async()=>({threads,nextCursor:null}),
  history:async target=>target===id
    ? {turns,writable:true,reason:'',nextCursor:null,settings}
    : {turns:[],writable:false,reason:'',nextCursor:null},
  models:async()=>{
    modelReads++;
    return {models};
  },
  send:async(target,{text,clientId})=>{
    assert.equal(target,id);
    count++;
    turns.push({id:'b',status:'completed',items:[
      {id:'5',kind:'user',text,clientId},{id:'6',kind:'answer',text:'收到。\n\n```\n'+'x'.repeat(512)+'\n```\n\n'+'y'.repeat(256)}]});
    return {state:'accepted'};
  }
},{records,interval:100});
server.listen(0,'127.0.0.1');
await once(server,'listening');
let browser;
try {
  browser=await chromium.launch({channel:'chrome'});
  const page=await browser.newPage({...devices['Pixel 7'],deviceScaleFactor:1});
  page.setDefaultTimeout(6000);
  const origin='http://127.0.0.1:'+server.address().port;
  const issues=[];
  page.on('pageerror',e=>issues.push(e.message));
  page.on('request',r=>{if(!r.url().startsWith(origin+'/')) issues.push('external request')});
  await page.goto(origin,{waitUntil:'domcontentloaded'});
  await page.locator('.thread-button').click();
  await page.locator('.markdown strong').waitFor();
  const modelSummary=page.locator('.model-summary');
  await modelSummary.getByText('fixture-model · 高思考',{exact:true}).waitFor();
  assert.equal(await modelSummary.evaluate(el=>el.matches('button,[role=button],[aria-expanded]')),false);
  await modelSummary.tap();
  assert.equal(await page.locator('#model-details').count(),0);
  assert.equal(await page.locator('.markdown img,.markdown script').count(),0);
  assert.equal(await page.locator('.tool-message, .tool-body, .timeline details').count(),0);
  assert.equal(await page.getByText(/终端命令|工具摘要/).count(),0);
  assert.equal(await page.locator('.progress-message').count(),1);
  assert.deepEqual(await page.locator('.question-replies dd').allTextContents(),['滚动时','空闲时','点空白 <b>不解析 HTML</b>']);
  assert.equal(await page.locator('.question-replies b').count(),0);
  const cards=page.locator('.question-card');
  assert.equal(await cards.count(),4);
  assert.equal(await cards.locator('.question-option').count(),7);
  assert.match(await cards.nth(0).locator('.is-selected').innerText(),/滚动时/);
  assert.match(await cards.nth(1).locator('.is-selected').innerText(),/空闲时/);
  assert.match(await cards.nth(2).innerText(),/点空白/);
  assert.equal(await cards.nth(3).locator('.is-selected').count(),0);
  assert.equal(await cards.locator('input,button,script,b,a,textarea').count(),0);
  const input=page.locator('textarea');
  await cards.nth(3).locator('.question-option').first().tap();
  assert.equal(await input.inputValue(),'');
  assert.equal(count,0);
  await cards.nth(0).evaluate(el=>el.scrollIntoView({block:'center'}));
  await page.screenshot({path:'.tmp/questions.png'});
  assert.equal(await page.locator('.conversation-header .mobile-back, [aria-label="返回会话列表"]').count(),0);
  assert.equal(await page.locator('.conversation-header .mobile-menu').count(),1);
  const timeline=page.locator('.timeline');
  const hidden=page.locator('.conversation.is-immersive');
  const cdp=await page.context().newCDPSession(page);
  async function swipe(start,end){
    const touch=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:100,y}]:[]});
    await touch('touchStart',start);
    for(let step=1;step<=8;step++){
      await touch('touchMove',start+(end-start)*step/8);
      await page.waitForTimeout(22);
    }
    await touch('touchEnd');
  }
  await timeline.evaluate(el=>{el.scrollTop=400});
  const top=()=>page.locator('.user-message').first().evaluate(el=>el.getBoundingClientRect().top);
  await page.waitForTimeout(2300);
  assert.equal(await hidden.count(),0,'idle does not hide the controls');
  await swipe(260,410);
  await hidden.waitFor({timeout:700});
  await page.waitForTimeout(750);
  assert.equal(await timeline.evaluate(el=>el.clientHeight),await page.evaluate(()=>innerHeight));
  const before=await top();
  assert.ok(await page.evaluate(()=>document.elementFromPoint(260,300)?.closest('.user-bubble')!=null));
  await page.touchscreen.tap(260,300);
  await hidden.waitFor({state:'detached',timeout:800});
  await page.waitForTimeout(2300);
  assert.equal(await hidden.count(),0,'keep bars open until next scroll');
  assert.ok(Math.abs(await top()-before)<2,'reading position preserved');
  await swipe(420,280);
  await hidden.waitFor({timeout:700});
  await page.waitForTimeout(700);
  await page.locator('.markdown strong').first().evaluate(el=>{
    for(const type of ['a','code','button']){
      const child=document.createElement(type);
      child.textContent='test';
      el.appendChild(child);
      child.click();
      child.remove();
    }
  });
  assert.equal(await hidden.count(),1,'interactive and code taps do not reveal bars');
  await page.locator('.markdown strong').first().evaluate(el=>{
    const selection=window.getSelection();
    selection.selectAllChildren(el);
    el.click();
    selection.removeAllRanges();
  });
  assert.equal(await hidden.count(),1,'selecting text must not reveal controls');
  await page.touchscreen.tap(5,400);
  await hidden.waitFor({state:'detached',timeout:800});
  await page.waitForTimeout(230);
  await input.fill('继续验证');
  await page.waitForTimeout(2300);
  assert.equal(await hidden.count(),0,'composer remains visible while typing');
  await page.locator('.conversation-header .pin-button').click();
  await page.locator('.conversation-header .is-pinned').waitFor();
  await page.locator('.conversation-header .mobile-menu').click();
  const dialog=page.getByRole('dialog');
  await dialog.locator('section[aria-label="已置顶"] .thread-row').waitFor();
  await dialog.locator('.project-button').click();
  await dialog.locator('.project-threads .thread-row').waitFor();
  await page.screenshot({path:'.tmp/drawer.png'});
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await input.inputValue(),'继续验证');
  await page.locator('.conversation-header .is-pinned').click();
  await page.locator('.conversation-header .pin-button:not(.is-pinned):enabled').waitFor();
  assert.deepEqual(moves,[true,false]);
  await page.locator('.conversation-header .mobile-menu').click();
  await dialog.locator('.drawer-close').click();
  assert.equal(await input.inputValue(),'继续验证');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.thread-button').click();
  assert.equal(await input.inputValue(),'继续验证');
  await input.fill('验证多行输入后自动跟随最新消息。'.repeat(12));
  await page.locator('.send-button').click();
  await page.getByText('收到。',{exact:true}).waitFor();
  await page.waitForFunction(()=>{const el=document.querySelector('.timeline');return el.scrollHeight-el.scrollTop-el.clientHeight<3});
  await page.locator('.timeline').evaluate(el=>{el.scrollTop=10});
  await page.locator('.jump-button').waitFor({state:'attached'});
  assert.equal(await page.locator('.jump-button').isVisible(),false);
  await timeline.dispatchEvent('wheel',{deltaY:-100});
  await page.locator('.jump-button').waitFor();
  turns.push({id:'c',status:'completed',items:[{id:'7',kind:'answer',text:'桌面更新'}]});
  await page.getByText('桌面更新',{exact:true}).waitFor();
  assert.equal(await page.locator('.timeline').evaluate(el=>el.scrollTop),10);
  await page.locator('.jump-button').click();
  assert.equal(count,1);
  assert.equal(await input.inputValue(),'');
  for (const width of [320,360,390,412,740,800,1200]) {
    await page.setViewportSize({width,height:800});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await page.evaluate(()=>innerWidth),width);
    assert.ok(await page.locator('.timeline').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.ok(await page.locator('.send-button').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
    await page.screenshot({path:'.tmp/smoke-'+width+'.png'});
  }
  turns.push({id:'running',status:'inProgress',items:[]});
  await page.locator('.turn-status.running').waitFor();
  assert.equal(await page.locator('.turn-status').count(),1);
  turns.at(-1).status='interrupted';
  await page.getByText('状态待确认',{exact:true}).waitFor();
  assert.equal(await page.locator('.turn-status.running').count(),0);
  settings.reasoningEffort='low';
  await modelSummary.getByText('fixture-model · 低思考',{exact:true}).waitFor();
  await page.setViewportSize({width:320,height:800});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  threads.push({id:randomUUID(),title:'旧会话',project:'Mobile',updatedAt:Date.now()/1000,canPin:false});
  await page.locator('.conversation-header .mobile-menu').tap();
  await dialog.locator('.thread-button').filter({hasText:'旧会话'}).tap();
  await modelSummary.getByText('模型未记录 · 思考强度未记录',{exact:true}).waitFor();
  assert.equal(modelReads,0,'read-only model summary never loads the catalog');
  assert.equal(count,1);
  assert.deepEqual(issues,[]);
  console.log('mobile smoke passed');
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await rm(records,{recursive:true,force:true});
}
