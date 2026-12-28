import {randomUUID} from 'node:crypto';
import {get} from 'node:https';
import {inspectEnvironment} from './connect-environment.mjs';
import {inspectTailnet} from './connect-tailnet.mjs';

// No cookies, redirects or caller-supplied destinations. The response marker
// identifies this listener for one check only and grants no access.
export function probeEntrance(url,proof,request=get){
  return new Promise(resolve=>{
    const req=request(url,{agent:false,rejectUnauthorized:true,signal:AbortSignal.timeout(6500),
      headers:{'X-TailAgent-Connect':'1','Cache-Control':'no-store'}},res=>{
      const valid=res.statusCode===200 && /^text\/html(?:;|$)/i.test(res.headers['content-type']??'') &&
        res.headers['x-tailagent-connection']===proof;
      res.destroy();
      resolve(valid?'ready':'wrong-service');
    });
    req.once('error',error=>{
      const code=error.code??'';
      resolve(/CERT|TLS|SSL|ISSUER|SELF_SIGNED|VERIFY_LEAF/.test(code)?'tls':
        ['ENOTFOUND','EAI_AGAIN'].includes(code)?'dns':'unreachable');
    });
  });
}

export function createFirstConnection({gateway,owner,tailnetHost,environment=inspectEnvironment,
  network=inspectTailnet,probe=probeEntrance}={}){
  let proof,pending;
  async function run(){
    const [{runtime,assistant},route]=await Promise.all([environment({gateway,owner}),network({tailnetHost})]);
    const state={runtime,assistant,network:route.code,https:'unchecked'};
    if(route.code!=='ready')return state;
    if(!tailnetHost || route.host!==tailnetHost)return {...state,network:'mismatch'};
    const url='https://'+tailnetHost+'/';
    proof=randomUUID();
    try{
      state.https=await probe(url,proof);
      if(state.https==='ready')state.url=url;
    }catch{
      state.https='unreachable';
    }finally{
      proof=undefined;
    }
    return state;
  }
  return {
    get proof(){return proof},
    check(){return pending??=run().finally(()=>{pending=undefined})}
  };
}
