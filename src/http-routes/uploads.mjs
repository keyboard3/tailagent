import {validateFiles} from '../uploads.mjs';
import {parsePlatformUpload} from '../platform-upload.mjs';

export async function parseUpload(body, contentType, ownerPath, shared=false) {
  if(ownerPath?.startsWith('/api/owner/platforms/'))return parsePlatformUpload(body,contentType);
  let form;
  try { form=await new Response(body,{headers:{'Content-Type':contentType}}).formData(); }
  catch { return; }
  if(ownerPath){
    const payload=form.getAll('payload'),files=form.getAll('files');
    if([...form.keys()].some(key=>key!=='payload'&&key!=='files')||
        payload.length!==1||typeof payload[0]!=='string'||Buffer.byteLength(payload[0])>420000||
        !files.length||!files.every(file=>file instanceof File))return;
    let data;
    try{data=JSON.parse(payload[0])}catch{return;}
    if(!data||typeof data!=='object'||Array.isArray(data))return;
    const creating=ownerPath==='/api/owner/threads';
    const allowed=creating?['clientId','text','projectKey','model','effort','accessMode','review']:
      ['clientId','text','action','turnId','expectedTurnId','review'];
    if (shared && creating) allowed.push('access','approval','confirmFull');
    if(Object.keys(data).some(key=>!allowed.includes(key))||
        (data.review!==undefined&&(data.review!==true||(!creating&&data.action!=='send')))||
        (!creating&&!['send','steer'].includes(data.action)))return;
    validateFiles(files);
    return {...data,files};
  }
  for (const key of form.keys()) {
    if (key!=='text' && key!=='clientId' && key!=='files') return;
  }
  const texts=form.getAll('text'), ids=form.getAll('clientId'), files=form.getAll('files');
  if (texts.length!==1 || ids.length!==1 || !files.length || !files.every(file=>file instanceof File)) return;
  return {text:texts[0],clientId:ids[0],files};
}
