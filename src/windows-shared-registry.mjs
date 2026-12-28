import { readFile, rename, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { localPath } from './install-root.mjs';
import { protectPushState, unprotectPushState } from './windows-push-state.mjs';

const file = kind => localPath('windows-shared/'+kind);
export async function publish(kind, data) {
  await mkdir(localPath('windows-shared'),{recursive:true});
  const path=file(kind);
  const temporary=path+'.'+randomUUID();
  const text=JSON.stringify({kind,data});
  await writeFile(temporary,kind==='status'?text:await protectPushState(text),{flag:'wx',mode:0o600});
  await rename(temporary,path);
}

// Only the non-sensitive liveness signal changes frequently. Neither the
// bridge route nor the process grants are published in plaintext.
export function registryReader(kind) {
  let previous, cached;
  return async () => {
    const text=await readFile(file(kind),'utf8');
    if(text.length>32768)throw Error('Invalid shared registry');
    if(text!==previous){
      previous=text;
      cached=(async()=>{
        const record=JSON.parse(kind==='status'?text:await unprotectPushState(text));
        if(record.kind!==kind)throw Error('Invalid shared record');
        return record.data;
      })();
    }
    return cached;
  };
}
