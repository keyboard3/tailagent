import {homedir} from 'node:os';
import {join} from 'node:path';
import {createGuard,wake} from './guard.mjs';
import {createGateway} from './gateway.mjs';
import {mobileServer} from './http.mjs';

const socket=join(homedir(),'.codex','app-server-control','app-server-control.sock');
const gateway=createGateway({socket,guard:createGuard(socket),wake});
const server=mobileServer(gateway,{tailnetHost:process.env.MOBILE_TAILNET_HOST});
server.listen(4327,'127.0.0.1',()=>console.log('MobiDesk Relay · http://127.0.0.1:4327'));
for (const event of ['SIGINT','SIGTERM']) process.once(event,()=>{
  server.close();
  server.closeAllConnections();
  gateway.close();
});
