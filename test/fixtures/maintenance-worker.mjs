import {mobileServer} from '../../src/http.mjs'
import {managementClient} from '../../src/maintenance.mjs'
import {createOwnerMode} from '../../src/owner-mode.mjs'

let busy=process.argv[2]==='busy'
const owner=createOwnerMode({gateway:{checkHandoff(){if(busy)throw Error('busy')}}})
const maintenance=managementClient(process,{})
const server=mobileServer({},{owner,maintenance,windows:true})
server.listen(0,'127.0.0.1',()=>process.send({type:'listening',port:server.address().port}))
process.on('message',async p=>{
  if(p.type==='finish-task')busy=false
  if(p.type!=='drain')return
  if(!await maintenance.authorized(p.approval))return process.send({type:'denied'})
  try{await owner.close({maintenance:true})}catch{return process.send({type:'busy'})}
  process.send({type:'draining'})
  server.close(()=>process.disconnect())
  server.closeIdleConnections()
})
process.on('disconnect',()=>server.close())
