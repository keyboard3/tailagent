// Opt-in, read-only Mac diagnostic. No handoff, no quit, no message RPCs.
import {homedir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createOwnerHost} from '../src/owner-host.mjs';
import {createOwnerClient} from '../src/owner-client.mjs';
import {identity} from '../src/windows-browser.mjs';
import {checkDesktopIdle,recheckMacIdle} from '../src/owner-idle.mjs';

if (process.platform !== 'darwin' || !['--once','--observe'].includes(process.argv[2])) {
  throw Error('Use --once or --observe on a Mac.');
}
const host=createOwnerHost();
const until=Date.now()+120000;
const repeat=process.argv[2]==='--observe';
const output=entry=>console.log(JSON.stringify({time:new Date().toISOString(),...entry}));

async function run(){
  const {instance,executable}=await host.inspect();
  if(!instance)throw Error('unverified');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(HOME|PATH|TMPDIR|LANG|LC_ALL|USER|SHELL)$/.test(k)));
  const client=createOwnerClient({executable,cwd:homedir(),env});
  try{
    await client.start();
    const account=await identity(client);
    for(let n=0;n<9;n++){
      const status=await host.inspect();
      if(status.instance!==instance || !status.running)throw Error('changed');
      const samples=[];
      const result=await checkDesktopIdle({host,client,account,instance,
        observe({counts}){if(counts)samples.push(counts)}});
      const report={samples,idle:result.idle,reason:result.reason};
      if(result.idle){
        await client.close();
        const now=await host.inspect();
        let stable=now.instance===instance && now.running;
        stable &&= await recheckMacIdle({home:homedir(),instance,host,...result});
        output({...report,stable});
        return;
      }
      output(report);
      if(!repeat||Date.now()+13000>=until||n===8)break;
      await delay(9000);
    }
  }finally{await client.close()}
}
run().catch(()=>{output({idle:false,error:'probe unavailable'});process.exitCode=1});
