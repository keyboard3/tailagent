import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, realpath, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, join} from 'node:path'
import {createPlatforms as relay} from '../src/platforms.mjs'
import {createPlatforms as companion} from '../platform-companion/src/platforms.mjs'

const access = {authorize: async () => {}}
const modelOption = currentValue => ({category: 'model', type: 'select', currentValue})

async function fixture(t, createPlatforms, platform, early, setConfigOption, desktop = platform === 'hermes') {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'platform-projects-'))
  const root = join(home, 'work')
  const existing = join(root, 'existing')
  const workspace = join(home, 'workspaces')
  // Hermes may also be connected directly over ACP.
  const creations = []
  let emit
  const platforms = createPlatforms({
    home, workspace, projectRoots: [root],
    discover: async () => ({[platform]: desktop ? {desktop: {}} : {}}),
    makeClient({onEvent}) {
      emit = (sessionId, update) => onEvent('session/update', {sessionId, update})
      return {
        start: async () => ({protocolVersion: 1}),
        close: async () => {},
        async request(method, params) {
          if (desktop && method === 'catalog') return {rows: []}
          if (desktop && (method === 'model' || method === 'read')) return setConfigOption(params, method)
          if (method === 'session/set_config_option' && setConfigOption) return setConfigOption(params, emit)
          assert.equal(method, desktop ? 'new' : 'session/new')
          creations.push(params)
          const sessionId = 'native-' + creations.length
          if (!desktop) early?.(emit,sessionId)
          if (!desktop) return {
            sessionId, models: {currentModelId: 'vendor/model-' + creations.length},
            provider: 'private', credential: 'private'
          }
          const cwd = params.cwd ?? join(home, 'default')
          return {
            sessionId, revision: 1, messages: [], running: false,
            project: basename(cwd), projectKey: createHash('sha256').update(cwd).digest('hex'),
            info: {model: 'vendor/model', provider: 'provider', totalTokens: 42},
            ...early?.(cwd)
          }
        }
      }
    }
  })
  t.after(async () => {
    try { await platforms.close() }
    finally { await rm(home, {recursive: true, force: true}) }
  })
  await mkdir(existing, {recursive: true})
  const base = '/platforms/' + platform
  const call = (path, data, grant = access) =>
    platforms.request(base + path, data, 'owner', undefined, grant)
  const {epoch, capabilities} = await call('', {action: 'connect'})
  assert.equal(capabilities.projects, true)
  assert.equal(capabilities.transport, desktop ? 'gateway' : 'acp')
  const act = (data, grant) => call('', {epoch, ...data}, grant)
  const read = (id, revision) => call('/' + id + (revision === undefined ? '' : '/' + revision))
  const operate = (id, data) => call('/' + id, {epoch, ...data})
  const {folders: [folder]} = await act({action: 'browse'})
  assert.equal(folder.name, 'work')
  const {folders: [child]} = await act({action: 'browse', key: folder.key})
  assert.equal(child.name, 'existing')
  const {project} = await act({action: 'add', key: child.key})
  assert.equal(project.name, 'existing')
  assert.ok(!JSON.stringify([folder, child, project]).includes(home))
  return {home, root, existing, workspace, creations, emit, act, read, operate, folder, child, project}
}

for (const [label, createPlatforms] of Object.entries({relay, companion})) {
  for (const platform of ['deepseek', 'hermes']) {
    test(label + ' ' + platform + ' creates sessions in selected and default directories', async t => {
      const {home, root, existing, workspace, creations, act, folder, project} =
        await fixture(t, createPlatforms, platform)
      const {project: created} = await act({action: 'create', key: folder.key, name: '新项目'})
      const newPath = join(root, '新项目')
      assert.equal((await stat(newPath)).isDirectory(), true)
      assert.equal(created.name, '新项目')
      const added = await act({action: 'new', projectKey: project.key})
      const fresh = await act({action: 'new', projectKey: created.key})
      const fallback = await act({action: 'new'})
      assert.equal(creations.length, 3)
      assert.equal(creations[0].cwd, existing)
      assert.equal(creations[1].cwd, newPath)
      assert.equal(added.project, 'existing')
      assert.equal(fresh.project, '新项目')
      assert.notEqual(added.projectKey, fresh.projectKey)
      assert.equal(fallback.projectSelection, undefined)
      assert.ok(!JSON.stringify([created, added, fresh, fallback]).includes(home))
      if (platform === 'hermes') {
        assert.equal(added.projectSelection, 'confirmed')
        assert.equal(fresh.projectSelection, 'confirmed')
        assert.ok(!Object.hasOwn(creations[2], 'cwd'))
        assert.equal(fallback.project, 'default')
        for (const [result, cwd] of [[added, existing], [fresh, newPath], [fallback, join(home, 'default')]]) {
          assert.equal(result.projectKey, createHash('sha256').update(cwd).digest('hex'))
          assert.deepEqual(result.info, {model: 'vendor/model', provider: 'provider', totalTokens: 42})
        }
        const {rows} = await act({action: 'connect', reuse: true})
        assert.ok(rows.every(row=>!Object.hasOwn(row,'projectSelection')))
        assert.deepEqual(rows.map(row => [row.project, row.projectKey]),
          [added, fresh, fallback].map(row => [row.project, row.projectKey]))
      } else {
        assert.equal(added.projectSelection, undefined)
        assert.equal(fresh.projectSelection, undefined)
        assert.deepEqual(creations[2], {cwd: join(workspace, platform), mcpServers: []})
        assert.equal(fallback.project, platform)
      }
    })

    test(label + ' ' + platform + ' rejects invalid project selection and unauthorized operations', async t => {
      const {act, project, child, folder, root, creations} = await fixture(t, createPlatforms, platform)
      for (const projectKey of ['', null, {}, child.key, 'x'.repeat(43), root]) {
        await assert.rejects(act({action: 'new', projectKey}))
      }
      for (const grant of [{proxy: true, ...access}, {}, {authorize: async () => false}]) {
        for (const data of [
          {action: 'browse'}, {action: 'add', key: child.key},
          {action: 'create', key: folder.key, name: 'denied'},
          {action: 'new', projectKey: project.key}
        ]) {
          await assert.rejects(act(data, grant), {statusCode: 403})
        }
      }
      await assert.rejects(stat(join(root, 'denied')), {code: 'ENOENT'})
      assert.deepEqual(creations, [])
    })
  }

  test(label + ' Hermes ACP records a directory request only on explicit creation', async t => {
    const {act, project, existing, creations, read, home} =
      await fixture(t, createPlatforms, 'hermes', undefined, undefined, false)
    const selected=await act({action:'new', projectKey:project.key})
    assert.deepEqual(creations,[{cwd:existing,mcpServers:[]}])
    assert.equal(selected.projectSelection,'requested')
    assert.ok(!JSON.stringify(selected).includes(home))
    assert.equal((await read(selected.id)).projectSelection,undefined)
    assert.equal((await act({action:'new'})).projectSelection,undefined)
  })

  test(label + ' Hermes refuses mismatched or absent workspace evidence without retrying creation', async t => {
    const responses=[
      {projectKey:undefined,projectSelection:'confirmed'},
      {projectKey:'0'.repeat(64)},
      {project:'/private/work/existing'}
    ]
    const {act, project, creations} = await fixture(t, createPlatforms, 'hermes', ()=>responses.shift())
    for(let n=1;n<=3;n++){
      await assert.rejects(act({action:'new',projectKey:project.key}),
        {publicMessage:'未能确认 Hermes 工作目录，请检查会话列表。'})
      assert.equal(creations.length,n)
    }
    assert.deepEqual((await act({action:'connect',reuse:true})).rows,[])
  })

  test(label + ' ACP correlates metadata before the create response to the exact new session', async t => {
    const {act}=await fixture(t,createPlatforms,'deepseek',(emit,id)=>{
      emit(id,{sessionUpdate:'usage_update',used:7,size:64})
      emit('unrelated',{sessionUpdate:'usage_update',used:55,size:128})
    })
    assert.deepEqual((await act({action:'new'})).info,{model:'vendor/model-1',contextUsed:7,contextSize:64})
  })

  test(label + ' ACP publishes only validated per-session model and context usage', async t => {
    const {act, read, emit} = await fixture(t, createPlatforms, 'deepseek')
    const first = await act({action: 'new'})
    const second = await act({action: 'new'})
    assert.deepEqual(first.info, {model: 'vendor/model-1'})
    assert.deepEqual(second.info, {model: 'vendor/model-2'})
    const update = (sessionId, currentValue) => emit(sessionId, {
      sessionUpdate: 'config_option_update', configOptions: [modelOption(currentValue)], secret: 'private'
    })
    const usage = (sessionId, used, size) => emit(sessionId, {
      sessionUpdate: 'usage_update', used, size, cost: {amount: 3}, totalTokens: 100, provider: 'private'
    })
    update('native-1', 'vendor/new:v2')
    usage('native-1', 0, 1024)
    usage('native-2', 52, 100)
    update('unknown', 'unrelated')
    const changed = await read(first.id, first.revision)
    assert.deepEqual(changed.info, {model: 'vendor/new:v2', contextUsed: 0, contextSize: 1024})
    assert.deepEqual((await read(second.id)).info, {model: 'vendor/model-2', contextUsed: 52, contextSize: 100})
    assert.deepEqual(await read(first.id, changed.revision), {unchanged: true})
    for (const model of ['../private', 'vendor/../private', 'https://private', 'x'.repeat(161), 'x\ny', {}]) {
      update('native-1', model)
      assert.deepEqual((await read(first.id)).info, {contextUsed: 0, contextSize: 1024})
    }
    for (const [used, size] of [[true, 1], [-1, 10], [1.5, 20], [0, 0], [2, 1], [0, 2 ** 53]]) {
      usage('native-2', used, size)
      assert.deepEqual((await read(second.id)).info, {model: 'vendor/model-2'})
    }
    assert.deepEqual((await read(first.id)).info, {contextUsed: 0, contextSize: 1024})
  })

  test(label + ' DeepSeek switches only among the current session model options', async t => {
    const flash = JSON.stringify(['deepseek-official', 'deepseek-v4-flash'])
    const pro = JSON.stringify(['deepseek-official', 'deepseek-v4-pro'])
    const option = (currentValue, options) => ({
      ...modelOption(currentValue), id: 'model', options: [{group: 'official', name: 'DeepSeek', options}]
    })
    const flashOption = {value: flash, name: 'DeepSeek V4 Flash'}
    const proOption = {value: pro, name: 'DeepSeek V4 Pro'}
    const calls = []
    const {act, emit, operate, read} = await fixture(t,createPlatforms,'deepseek',(notify,id)=>{
      notify(id,{sessionUpdate:'config_option_update',configOptions:[option(flash,[flashOption,proOption])]})
    },params=>{
      calls.push(params)
      return {configOptions:[option(pro,[proOption])]}
    })
    const first = await act({action:'new'})
    const second = await act({action:'new'})
    assert.deepEqual(first.modelOptions,[{value:flash,label:flashOption.name,group:'DeepSeek'},{value:pro,label:proOption.name,group:'DeepSeek'}])
    assert.equal(first.modelValue,flash)
    assert.deepEqual(first.info,{model:flashOption.name})
    const model = {action:'model',revision:first.revision,value:pro}
    await assert.rejects(operate(first.id,{...model,epoch:'stale'}))
    await assert.rejects(operate(first.id,{...model,value:'invented'}),{statusCode:400})
    await assert.rejects(operate(first.id,{...model,revision:0}))
    assert.equal(calls.length,0)
    const result = await operate(first.id,model)
    assert.deepEqual(calls,[{sessionId:'native-1',configId:'model',value:pro}])
    assert.deepEqual(result.modelOptions,[{value:pro,label:proOption.name,group:'DeepSeek'}])
    assert.equal(result.modelValue,pro)
    assert.deepEqual(result.info,{model:proOption.name})
    assert.equal((await read(second.id)).modelValue,flash)
    await assert.rejects(operate(first.id,{...model,revision:result.revision,value:flash}),{statusCode:400})
    assert.equal(calls.length,1)

    emit('native-1',{sessionUpdate:'config_option_update',configOptions:[]})
    const cleared=await read(first.id)
    assert.equal(cleared.info,undefined)
    assert.equal(cleared.modelOptions,undefined)
    await assert.rejects(operate(first.id,{...model,revision:cleared.revision}),{statusCode:400})
  })

  for(const platform of ['hermes','deepseek'])test(label+' '+platform+' ACP selects advertised effort and refreshes dependent options',async t=>{
    const configuration=currentValue=>[{...modelOption('m'),id:'model',options:[{value:'m'},{value:'other'}]},
      {id:'reasoning_effort',type:'select',category:'thought_level',currentValue,options:[{value:'low'},{value:'high'}]}]
    const {act,operate}=await fixture(t,createPlatforms,platform,(notify,id)=>{
      notify(id,{sessionUpdate:'config_option_update',configOptions:configuration('low')})
    },params=>{
      if(params.configId==='model')return {configOptions:[{...configuration('high')[0],currentValue:'other'}]}
      assert.deepEqual(params,{sessionId:'native-1',configId:'reasoning_effort',value:'high'})
      return {configOptions:configuration('high')}
    },false)
    const first=await act({action:'new'})
    assert.equal(first.effortValue,'low')
    assert.deepEqual(first.effortOptions,[{value:'low',label:'low'},{value:'high',label:'high'}])
    await assert.rejects(operate(first.id,{action:'effort',revision:first.revision,value:'unknown'}),{statusCode:400})
    const next=await operate(first.id,{action:'effort',revision:first.revision,value:'high'})
    assert.equal(next.effortValue,'high')
    const switched=await operate(first.id,{action:'model',revision:next.revision,value:'other'})
    assert.equal(switched.effortOptions,undefined)
  })

  test(label+' Hermes refreshes the full model state after a conflicting switch without repeating it',async t=>{
    const calls=[]
    const {act,operate,read}=await fixture(t,createPlatforms,'hermes',()=>({modelOptions:[{value:'demo/pro',label:'Pro'}]}),(params,method)=>{
      calls.push(method)
      if(method==='model')return {conflict:true}
      assert.equal(params.revision,undefined)
      return {sessionId:params.sid,revision:2,running:false,messages:[],modelValue:'demo/other'}
    })
    const first=await act({action:'new'})
    await assert.rejects(operate(first.id,{action:'model',revision:first.revision,value:'demo/pro'}),{statusCode:409})
    assert.equal((await read(first.id,first.revision)).modelValue,'demo/other')
    assert.deepEqual(calls,['model','read'])
  })

  test(label+' Hermes desktop forwards only current choices and explicit confirmation',async t=>{
    const calls=[]
    const {act,operate}=await fixture(t,createPlatforms,'hermes',()=>({modelOptions:[{value:'vendor/m',label:'M'}]}),params=>{
      calls.push(params)
      if(!params.confirm)return {confirmationRequired:'确认切换？'}
      return {sessionId:params.sid,revision:2,running:false,messages:[],modelValue:params.value}
    })
    const first=await act({action:'new'})
    const request={action:'model',revision:first.revision,value:'vendor/m'}
    await assert.rejects(operate(first.id,{...request,value:'invalid'}),{statusCode:400})
    assert.deepEqual(await operate(first.id,request),{confirmationRequired:'确认切换？'})
    assert.equal((await operate(first.id,{...request,confirm:true})).modelValue,request.value)
    assert.deepEqual(calls.map(c=>c.confirm),[false,true])
    await assert.rejects(operate(first.id,request),{statusCode:409})
  })

  test(label + ' DeepSeek retains session notifications and does not retry uncertain model switches', async t => {
    const options = ['flash','pro'].map(value=>({value,name:value}))
    const configuration = currentValue=>[{...modelOption(currentValue),id:'model',options}]
    let calls=0
    const {act, operate, read} = await fixture(t,createPlatforms,'deepseek',(notify,id)=>{
      notify(id,{sessionUpdate:'config_option_update',configOptions:configuration('flash')})
    },({sessionId},notify)=>{
      calls++
      if(calls===1){
        notify(sessionId,{sessionUpdate:'config_option_update',configOptions:configuration('pro')})
        return {configOptions:configuration('flash')}
      }
      throw Object.assign(new Error('timeout'),{code:'timeout',dispatched:true})
    })
    const view=await act({action:'new'})
    const changed=await operate(view.id,{action:'model',revision:view.revision,value:'pro'})
    assert.equal(changed.modelValue,'pro')
    await assert.rejects(operate(view.id,{action:'model',revision:changed.revision,value:'flash'}),{statusCode:503})
    const unknown=await read(view.id)
    assert.equal(unknown.info.model,'pro')
    assert.equal(unknown.modelOptions,undefined)
    await assert.rejects(operate(view.id,{action:'model',revision:unknown.revision,value:'flash'}),{statusCode:400})
    assert.equal(calls,2)
  })
}

test('independent installers implement the same capability and project contracts',async()=>{
  const {readFile}=await import('node:fs/promises')
  for(const name of ['platform-capabilities.mjs','project-folders.mjs']){
    const source=dir=>readFile(new URL('../'+dir+'src/'+name,import.meta.url),'utf8')
    assert.equal(await source(''),await source('platform-companion/'))
  }
})
