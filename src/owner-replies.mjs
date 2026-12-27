import {finalReplyId} from './gateway.mjs'

// Both send paths and turn/started update this map, in either order.
export class OwnerTurns extends Map {
  revision=0
  ended=new Set()
  #pending=new Map()
  #unread=new Map()
  #disposed=false

  set(id,turnId){
    if(this.#disposed||typeof turnId!=='string'||!turnId||this.ended.has(turnId)||this.has(id))return this
    this.revision++
    return super.set(id,turnId)
  }

  delete(id){
    if(!this.has(id))return false
    this.ended.add(this.get(id))
    this.#pending.delete(id)
    this.revision++
    return super.delete(id)
  }

  item(id,item){
    if(item?.type!=='agentMessage'||item.phase!=='final_answer')return
    const itemId=finalReplyId([item])
    if(itemId)this.#pending.set(id,itemId)
    else if(this.#pending.get(id)===item.id)this.#pending.delete(id)
  }

  complete(id,turn){
    if(this.get(id)!==turn.id){
      this.ended.add(turn.id)
      return
    }
    const pending=this.#pending.get(id)
    this.delete(id)
    if(turn.status!=='completed'||turn.error!=null||turn.hidden||turn.restricted)return
    // Some servers send the final message only in item/completed.
    const items=turn.items??[]
    const itemId=Array.isArray(items)&&(items.length?finalReplyId(items):pending)
    if(itemId)this.#unread.set(id,{turnId:turn.id,itemId})
  }

  unread(id){
    const reply=this.#unread.get(id)
    if(reply)return {...reply}
  }

  markRead(id,reply){
    const current=this.#unread.get(id)
    if(!current||current.turnId!==reply?.turnId||current.itemId!==reply.itemId)return {cleared:false}
    this.#unread.delete(id)
    this.revision++
    return {cleared:true}
  }

  dispose(){
    this.#disposed=true
    this.clear()
    this.ended.clear()
    this.#pending.clear()
    this.#unread.clear()
  }
}
