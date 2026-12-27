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

export function acpInfo(source,previous={}){
  const info={...previous}
  const options=source?.configOptions
  const selected=Array.isArray(options)?options.find(o=>o?.category==='model'&&o.type==='select'):undefined
  if(selected||source?.models||source?.sessionUpdate==='config_option_update'){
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
