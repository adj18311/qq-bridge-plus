import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {openStore} from '../store.mjs'
import {openInbox} from '../adapter.mjs'
import {openSpecial} from '../edit.mjs'
import {exists,folderName} from './super-files.mjs'
import {mergeBacklog} from './super-inherit.mjs'

// A transport boundary can be recorded while Desktop is still starting.
// Only an empty interval may move. A buffered frame needs its own recovery.
function emptyInterval(gap){
  return gap===undefined||typeof gap?.id==='string'&&gap.id.length>0&&
    Array.isArray(gap.held)&&gap.held.length===0&&
    (gap.phase==='DISCONNECTED'&&gap.firstLive===undefined||
     gap.phase==='UNVERIFIED'&&gap.firstLive===0)
}

// A conflict has no chosen predecessor. Park incoming messages under the
// new binding in the hidden control area, never in a candidate's directory.
export function openHolding({dir,binding,bot,settings}){
  function open(required=false){
    const store=openStore(dir,binding,{superBot:bot,settings,existingOnly:required})
    if(required&&(!store.readText('HOST_STATE.json')||!store.readText('HOST_TX.json')))
      throw Error('SUPER_MISSING_QUEUE')
    openSpecial(store).read()
    const inbox=openInbox(store)
    return {store,inbox}
  }
  function deliver(store,activate){
    const {inbox}=open(true)
    const before=inbox.takeSnapshot()
    if(before.work||before.pending||before.freeze||!emptyInterval(before.gap)||before.control||before.pendingId)throw Error('SUPER_BUSY')
    mergeBacklog(store,[before])
    activate?.()
    inbox.transaction(s=>{
      if(s.origin!==before.origin||s.last!==before.last||s.unread.length!==before.unread.length||
         !isDeepStrictEqual(s.gap,before.gap))
        throw Error('SUPER_QUEUE_CHANGED')
      delete s.gap
      s.unread=[]
      s.wakeDirected=[]
      s.recent=[]
      s.readThroughSeq=0
      s.last=0
      s.origin=randomUUID()
      delete s.anchorId
    })
  }
  return {present:()=>!!exists(join(dir,folderName(binding))),open,deliver}
}

export function incidentMessage(binding,admin){
  return Object.freeze({key:'private:'+admin,
    text:binding.kind+'+'+binding.qq+'，记忆合并出错，暂不合并记忆，请核查。'})
}
