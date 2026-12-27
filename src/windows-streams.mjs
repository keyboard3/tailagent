// Windows reads run on a single serialized official client. Share one poll per
// scope and resource. Never replay a frame to a newly connected browser.
export function createWindowsStreams(interval=4500) {
  const groups=new Map();
  let count=0;
  function subscribe(gateway,scope,id,res,{afterRead=false,forPoll}={}) {
    if (count>=16) return false;
    const key=scope+':'+(id??'list');
    let group=groups.get(key);
    if (!group) {
      group={clients:new Set(),controller:new AbortController()};
      groups.set(key,group);
    }
    const {clients}=group;
    const delay=id?interval:interval*4;
    async function poll() {
      if (!clients.size) return;
      group.timer=undefined;
      const listeners=[...clients];
      try {
        const api=forPoll ? forPoll(group.controller.signal) : gateway;
        const page=await (id?api.history(id):api.list());
        if (group.waiting && (performance.now()>=group.until ||
            page.turns?.some(turn=>turn.items?.some(item=>item.kind==='user' && item.clientId===group.waiting)))) {
          group.waiting=undefined;
        }
        const frame='data: '+JSON.stringify(page)+'\n\n';
        for (const client of listeners) {
          if (!clients.has(client)) continue;
          if (client.writableLength>2**20) client.destroy();
          else client.write(frame);
        }
      } catch (error) {
        const reset=error.scopeChanged || [403,404].includes(error.statusCode);
        for (const client of clients) client.end(reset?'event: scope-changed\ndata: {}\n\n':'');
        return;
      }
      if (clients.size) group.timer=setTimeout(poll,group.waiting ? Math.min(delay,1000) : delay);
    }
    res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
    res.write('retry: 5000\n\n');
    clients.add(res);
    group.poll??=poll;
    count++;
    res.on('close',()=>{
      clients.delete(res);
      count--;
      if (clients.size===0) {
        clearTimeout(group.timer);
        group.controller.abort();
        groups.delete(key);
      }
    });
    // A successful GET already supplied this browser's first frame.
    if (clients.size===1 && afterRead) group.timer=setTimeout(poll,delay);
    else if (clients.size===1 || (!afterRead && group.timer)) {
      clearTimeout(group.timer);
      void poll();
    }
    return true;
  };
  // Expedite only active readers for a bounded period after a confirmed
  // receipt. Re-read through the same authorization path. Never retry a POST.
  subscribe.accepted=(scope,id,clientId)=>{
    const group=groups.get(scope+':'+id);
    if (!group) return;
    group.waiting=clientId;
    group.until=performance.now()+15000;
    if (group.timer) {
      clearTimeout(group.timer);
      group.timer=setTimeout(group.poll,Math.min(interval,1000));
    }
  };
  return subscribe;
}
