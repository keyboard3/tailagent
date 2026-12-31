import assert from 'node:assert/strict'
import {chromium,devices} from 'playwright'
import {createHash,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createWebAssets} from '../src/web-assets.mjs'
import {artifacts} from '../src/dsh-artifacts.mjs'

const browser=await chromium.launch({channel:'chrome'})
const asset=createWebAssets({dist:resolve(process.argv[2]||'dist')})
const origin='https://fixture.invalid',scope='s'.repeat(43),epoch=randomUUID(),generation=randomUUID()
const row={id:'a'.repeat(43),project:'workspace',title:'喝水打卡',running:false}
const bytes=Buffer.from('sample file, not an installable package')
const digest=createHash('sha256').update(bytes).digest('hex')
const text='[下载 app-v1.apk](/root/workspace/dsh-apps/water-checkin/dist/v1/app-v1.apk)\n\nSHA-256: '+digest
const [file]=artifacts(text,row.id)
try{
  for(const native of [false,true]){
    const page=await browser.newPage({serviceWorkers:'block',...native?{...devices['Pixel 7'],userAgent:'Android TailAgentArtifacts/1'}:{}})
    page.setDefaultTimeout(6000)
    let calls=0
    await page.addInitScript(scope=>localStorage.setItem('tailagent:active:'+scope,'dshphone'),scope)
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      assert.equal(url.origin,origin)
      if(!path.startsWith('/api/'))return route.fulfill(await asset(path))
      const reply=json=>route.fulfill({json})
      if(path.endsWith('/status'))return reply({mode:'phone',generation,platforms:true,paired:true,trusted:true,workspace:true,scope,host:'Windows'})
      if(path.endsWith('/platforms'))return reply({scope,installed:['dshphone']})
      if(path.endsWith('/dshphone')||path.endsWith('/activity'))return reply({rows:[row],epoch})
      if(!path.includes('/dshphone/'))return reply({threads:[],models:[],limits:[]})
      const data=req.postDataJSON()
      if(data?.action==='open')return reply({...row,revision:1,messages:[{role:'answer',text,artifacts:[file]}]})
      if(data?.action!=='download')return reply({unchanged:true})
      assert.equal(req.headers()['x-owner-generation'],generation)
      assert.deepEqual(data,{action:'download',epoch,artifact:file.id})
      return route.fulfill({headers:{'Content-Length':String(bytes.length),'X-Artifact-Name':file.name,
        'X-Artifact-SHA256':++calls===1?'0'.repeat(64):digest},body:bytes})
    })
    await page.goto(origin)
    await page.locator('.ext-row').first().click()
    const card=page.locator('.artifact')
    await card.waitFor()
    if(native){
      for(const mode of ['install','save']){
        const url=new URL(await card.getByRole('link',{name:mode==='install'?'下载安装':'保存文件'}).getAttribute('href'))
        assert.equal(url.protocol,'tailagent-artifact:')
        assert.equal(url.host,'download')
        assert.deepEqual(Object.fromEntries(url.searchParams),{session:row.id,artifact:file.id,epoch,generation,mode,name:file.name})
      }
    }else{
      await card.getByText('下载 APK').click()
      await card.getByText(/文件校验失败/).waitFor()
      const download=page.waitForEvent('download')
      await card.getByText('重试下载').click()
      const result=await download
      assert.equal(result.suggestedFilename(),file.name)
      assert.deepEqual(await readFile(await result.path()),bytes)
    }
    await page.close()
    console.log(native?'Android action links OK':'browser integrity, retry and save OK')
  }
}finally{await browser.close()}
