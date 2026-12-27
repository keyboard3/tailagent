import {createWebAssets} from './web-assets.mjs';

const serveAsset=createWebAssets({dist:process.argv[2],windows:process.argv[3]==='windows'});
process.on('disconnect',()=>process.exit(0));
process.on('message',async ({id,path,acceptEncoding})=>{
  let result;
  try {result=await serveAsset(path,acceptEncoding);}
  catch(error){result={status:error.code==='ENOENT'?404:503};}
  if(process.connected)process.send({id,result},()=>{});
});
process.send({ready:true});
