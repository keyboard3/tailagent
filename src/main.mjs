import {fileURLToPath} from 'node:url';
import {createPush} from './push.mjs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createGuard,wake} from './guard.mjs';
import {createGateway} from './gateway.mjs';
import {mobileServer} from './http.mjs';

const socket=join(homedir(),'.codex','app-server-control','app-server-control.sock');
const gateway=createGateway({socket,guard:createGuard(socket),wake});
let push;
try {
  push=await createPush({
    gateway,root:fileURLToPath(new URL('../.local/push/',import.meta.url)),
    subject:process.env.MOBILE_PUSH_SUBJECT || 'https://github.com/keyboard3/mobidesk-relay/issues'
  });
} catch {
  console.warn('通知服务启动失败，请检查本地通知配置和存储权限。会话服务继续运行。');
}
const server=mobileServer(gateway,{tailnetHost:process.env.MOBILE_TAILNET_HOST,push});
server.listen(4327,'127.0.0.1',()=>console.log('MobiDesk Relay · http://127.0.0.1:4327'));
for (const event of ['SIGINT','SIGTERM']) process.once(event,()=>{
  push?.close();
  server.close();
  server.closeAllConnections();
  gateway.close();
});
