// Only publish explicit provider fields. A transport handshake conveys no billing identity.
export function capabilities(connection,access){
  return {
    transport:connection.desktop?'gateway':'acp',
    projects:!access.proxy&&typeof access.authorize==='function',
    account:false
  }
}

function modelId(value){
  return typeof value==='string'&&/^[a-zA-Z0-9_][a-zA-Z0-9_./:-]{0,159}$/.test(value)&&
    !value.split('/').some(part=>!part||part==='.'||part==='..')?value:undefined
}
const count=value=>Number.isSafeInteger(value)&&value>=0

function modelSelect(source){
  return Array.isArray(source?.configOptions)?source.configOptions.find(o=>o?.category==='model'&&o.type==='select'):undefined
}

const optionText=value=>typeof value==='string'&&value.length>0&&value.length<=1024&&!/[\x00-\x1f\x7f]/.test(value)
const optionLabel=value=>typeof value==='string'&&!/[\x00-\x1f\x7f]/.test(value)?value.trim().slice(0,160):''

function selectConfig(selected){
  if(!selected||!optionText(selected.id)||!optionText(selected.currentValue)||!Array.isArray(selected.options))return
  const choices=new Map()
  for(const group of selected.options){
    const options=Array.isArray(group?.options)?group.options:[group]
    for(const option of options){
      if(!optionText(option?.value)||choices.has(option.value))continue
      const label=optionLabel(option.name)||modelId(option.value)
      const provider=Array.isArray(group?.options)&&(optionLabel(group.name)||optionLabel(group.group))
      if(label)choices.set(option.value,{value:option.value,label,...(provider&&{group:provider})})
    }
  }
  if(choices.size)return {id:selected.id,value:selected.currentValue,choices}
}

export function updateAcpInfo(session,source){
  session.info=acpInfo(source,session.info)
  if(!Array.isArray(source?.configOptions)&&source?.sessionUpdate!=='config_option_update')return
  const model=modelSelect(source)
  session.modelConfig=selectConfig(model?.id==='model'?model:undefined)
  session.effortConfig=selectConfig(Array.isArray(source.configOptions)?source.configOptions.find(
    o=>o?.type==='select'&&o.category==='thought_level'&&o.id==='reasoning_effort'):undefined)
  session.configRevision=(session.configRevision??0)+1
  const config=session.modelConfig
  const label=config?.choices.get(config.value)?.label
  if(label&&!session.info?.model)session.info={...session.info,model:label}
}

export function acpInfo(source,previous={}){
  const info={...previous}
  const selected=modelSelect(source)
  if(selected||source?.models||source?.sessionUpdate==='config_option_update'||
     Array.isArray(source?.configOptions)){
    const model=modelId(selected?selected.currentValue:source?.models?.currentModelId)
    if(model)info.model=model
    else delete info.model
  }
  if(source?.sessionUpdate==='usage_update'){
    delete info.contextUsed
    delete info.contextSize
    if(count(source.used)&&count(source.size)&&source.size>0&&source.used<=source.size){
      info.contextUsed=source.used
      info.contextSize=source.size
    }
  }
  return Object.keys(info).length?info:undefined
}
