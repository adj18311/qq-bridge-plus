import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {sha256} from '../archive.mjs'
import {identity} from '../config.mjs'
import {cell} from '../state.mjs'
import {openStore,stageArchives} from '../store.mjs'
import {openSpecial} from '../edit.mjs'
import {openInbox,sourceIndex,indexKey,contentHash,publish} from '../adapter.mjs'
import {disconnect} from '../inbound.mjs'
import {suggestionsFor,publishSuggestion} from '../advice.mjs'
import {checkDirectory,ensureDirectory,verifyFolder} from './super-files.mjs'
import {appendHistory} from './super-history.mjs'

const digest=value=>sha256(JSON.stringify(value))
const ensure=(ok,reason='INVALID')=>{if(!ok)throw Error('SUPER_'+reason)}
const occupied=value=>value!=null&&(typeof value!=='object'||Object.keys(value).length!==0)
const retained=s=>[...s.files.flat(),...s.pending]
export const createStage=root=>ensureDirectory(join(checkDirectory(root),'.stage-'+randomUUID()))

// No inference or asynchronous work under either store lock. Compare the seal
// after the DSH read and again at cutover. No old authority enters the stage.
function inspect(store){
  return store.withLock(()=>{
    const ordinary=store.snapshot(),read=name=>cell(store,name,null).read()
    const control=read('HANDOFF.json'),sync=read('SYNC.json')
    ensure(!read('JOBS.json')&&!sync?.lease&&(!control||
      control.actor===store.key.split(':')[0]&&['restart','release'].includes(control.mode)),'BUSY')
    ensure(ordinary.index.special&&store.readText('Special.md')!==null&&
      JSON.parse(store.readText('SPECIAL_TX.json')??'null')?.committed,'BOOK_MISSING')
    const special=openSpecial(store).read()
    const host=read('HOST_STATE.json'),anchor=read('HOST_TX.json')
    if(host||anchor){
      ensure(host?.schema===1&&anchor?.committed===digest(host)&&host.completed===ordinary.total&&
        (host.readThroughSeq===ordinary.seq||host.readThroughSeq>ordinary.seq&&
          host.basicHandoffThrough===host.readThroughSeq)&&host.work===null&&host.pending===null&&host.freeze===false&&
        !host.gap&&host.pendingId==null&&host.pendingSince==null&&
        ![host.control,host.incomingDelegates,host.groupSettlement].some(occupied),'BUSY')
      ensure(Array.isArray(host.recent)&&Array.isArray(host.unread)&&
        host.unread.every((m,i,a)=>m.seq>(a[i-1]?.seq??host.readThroughSeq))&&
        host.last===(host.unread.at(-1)?.seq??host.readThroughSeq),'BAD_QUEUE')
    }
    const advice=suggestionsFor(store,retained(ordinary).map(record=>({record}))).filter(r=>r.suggestion)
    const seal=digest([store.key,ordinary,control,sync,special.hash,anchor,advice])
    return {store,ordinary,special,host,advice,seal}
  })
}

export function readDonor(root,binding,bot,settings){
  verifyFolder(root,binding,bot)
  return inspect(openStore(root,binding,{superBot:bot,settings,existingOnly:true}))
}

function lineage(prior,total){
  const {ordinary,special,store}=prior
  const old=ordinary.index.inheritance
  function ranges(name,through){
    const entries=structuredClone(old?.[name]??[])
    ensure(Array.isArray(entries),'LINEAGE')
    let last=0
    for(const item of entries){
      const [sid,kind,qq]=item.source.split(':')
      ensure(identity({sid,kind,qq})===item.source&&store.key.endsWith(':'+kind+':'+qq)&&
        Number.isSafeInteger(item.through)&&item.through>last&&item.through<=through,'LINEAGE')
      last=item.through
    }
    if(through>last)entries.push({source:store.key,through})
    return entries
  }
  return {rounds:ranges('rounds',total),events:ranges('events',special.maxId)}
}

// Use the original QQ ID rather than the old inbox's local delivery sequence.
// A message completed by DSH while an older queue still contains it is not
// delivered twice. A conflict leaves both the old inbox and the stage intact.
export function mergeBacklog(store,states=[],initial=false){
  const inbox=openInbox(store)
  const chat=inbox.key
  return inbox.transaction(state=>{
    const snapshot=store.snapshot()
    const known=sourceIndex(state),incoming=[]
    if(initial){
      ensure(!state.unread.length&&state.last===snapshot.seq,'BAD_QUEUE')
      for(const old of states.filter(Boolean)){
        const unread=new Set(old.unread.map(indexKey))
        for(const [id,hash] of old.recent){
          if(!unread.has(id))known.set(id,hash)
        }
      }
      for(const input of retained(snapshot).flatMap(w=>w.input)){
        const id=indexKey(input),hash=contentHash(input)
        ensure(!known.has(id)||known.get(id)===hash,'QUEUE_CONFLICT')
        known.delete(id)
        known.set(id,hash)
        state.anchorId=input.id
      }
      state.recent=[...known].slice(-2048)
    }
    for(const old of states.filter(Boolean)){
      const directed=new Set(old.wakeDirected)
      let found=false
      for(const m of old.unread){
        ensure(m.id.startsWith(chat+':')&&Number.isSafeInteger(m.seq)&&m.seq>0&&
          (!chat.startsWith('private:')||m.uid===chat.slice(8)),'BAD_QUEUE')
        const id=indexKey(m),hash=contentHash(m)
        if(known.has(id)){
          ensure(known.get(id)===hash&&!found,'QUEUE_CONFLICT')
          continue
        }
        found=true
        incoming.push({message:structuredClone(m),autoSeq:true,directed:directed.has(m.seq)})
        known.set(id,hash)
      }
    }
    // Carry an empty parking interval with the queue in the same commit.
    // The new channel owns its ticket. A saved marker cannot prove liveness.
    if(!initial&&states.some(old=>old?.gap)&&!state.gap)disconnect(state)
    ensure(!incoming.length||!state.gap?.held.length,'BUSY')
    publish(state,incoming)
    return incoming.length
  })
}

export function buildStage({stage,prior,history,binding,bot,settings,point=()=>{}}){
  checkDirectory(stage)
  if(prior)ensure(inspect(prior.store).seal===prior.seal,'STALE')
  const store=openStore(stage,binding,{superBot:bot,settings})
  ensure(!store.manifest().version&&!store.position().total,'STAGE_NOT_EMPTY')
  if(prior){
    stageArchives(prior.store,store)
    for(const {record,suggestion} of prior.advice)
      publishSuggestion(store,{...record,target:store.key},record.no,suggestion)
  }
  point('writing')
  appendHistory(store,history)
  if(prior)store.updateIndex({inheritance:lineage(prior,store.position().total)})
  const book=openSpecial(store)
  if(prior)book.inherit(prior.store)
  else book.read()
  mergeBacklog(store,[prior?.host],true)
  if(prior?.host?.basicTransfers)openInbox(store).transaction(s=>{s.basicTransfers={...prior.host.basicTransfers}})
  // One startup cycle, even for an empty chat. The ordinary six-round
  // schedule continues to use the actual completed-round watermark.
  cell(store,'SYNC.json',null).write({first:1,last:1,retry:[],lease:null,initial:true})
  if(prior)ensure(inspect(prior.store).seal===prior.seal,'STALE')
  inspect(store)
  return store
}
