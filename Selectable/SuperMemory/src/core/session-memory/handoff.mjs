export function barrier() {
  let epoch=0, actor=null, pages=0
  const seen=new Set()
  return {
    begin(who,n) {
      if(!who||!Number.isSafeInteger(n)||n<1) throw Error('BAD_MANIFEST')
      actor=who
      pages=n
      seen.clear()
      return ++epoch
    },
    confirm(id,page) {
      if(id!==epoch||!Number.isInteger(page)||page<1||page>pages)
        throw Error('BAD_ACK')
      seen.add(page)
    },
    ready(who) { return who===actor && pages>0 && seen.size===pages }
  }
}

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { cell } from './state.mjs'
import { sha256 } from './archive.mjs'
import { assertSid } from './config.mjs'
import { fitsRestorePage,openRestoreReader } from './restore.mjs'

// One host process owns a channel. The durable generation fences out stale
// handles. A restart always begins a fresh challenge at the first page.
export function openHandoff(store,{authorize,limits={},includeTarget=false,personHandle}={}) {
  const control=cell(store,'HANDOFF.json',null)
  const owner=store.key.split(':')[0]
  const source=openRestoreReader(store)
  const gate=barrier()
  let current,manifest,position,generation,restoredThrough=0,restoredTail=0
  function permitted(actor,mode) {
    return authorize?.({target:store.key,actor,mode})===true
  }
  function same() {
    return isDeepStrictEqual(current,control.read())
  }
  function requireActive(actor) {
    const previous=current
    if(actor!==current.actor)throw Error('WRONG_ACTOR')
    if(!same())throw Error('STALE_HANDOFF')
    if(!permitted(actor,current.mode))throw Error('RESTORE_FORBIDDEN')
    if(previous!==current||!same())throw Error('STALE_HANDOFF')
  }
  function begin(actor,mode,initial=false,beforeCommit) {
    assertSid(actor)
    if(!['take','restart','release'].includes(mode)||(mode==='take')===(actor===owner)||
       !permitted(actor,mode))throw Error('RESTORE_FORBIDDEN')
    const old=control.read()
    if(!initial&&!isDeepStrictEqual(current,old))throw Error('STALE_HANDOFF')
    // The restore permission hook may itself have changed the reservation.
    // Check the caller's snapshot before publishing the new generation.
    // A veto keeps both the durable and in-memory generations untouched.
    if(beforeCommit?.()===false)return false
    const epoch=(old?.epoch??0)+1
    if(!Number.isSafeInteger(epoch)||epoch<=0)throw Error('BAD_EPOCH')
    const record={actor,mode,epoch,nonce:randomUUID()}
    control.write(record)
    current=record
    manifest=null
    position=0
    generation=gate.begin(actor,1)
    return epoch
  }
  function isCurrent() {
    const {version,seq,total}=source.position()
    return manifest.version===version&&manifest.total===total&&manifest.seq===seq
  }
  function pageAtCursor(actor,projected=false) {
    const expected=current,book=manifest,cursor=position
    const page=manifest.pages[position]
    const token=sha256(JSON.stringify([store.key,current,manifest.version,manifest.total,manifest.seq,page]))
    const delivery={action:'RESTORE',...structuredClone(page),token}
    if(!fitsRestorePage(delivery,limits))throw Error('RESTORE_LIMIT')
    // A custom token meter or person projection is synchronous but can
    // revoke access, replace the controller or edit a previously read page.
    if(limits.measure&&limits.measure!==Buffer.byteLength||projected&&personHandle){
      requireActive(actor)
      if(current!==expected||manifest!==book||position!==cursor||!isCurrent())throw Error('STALE_RESTORE')
    }
    return delivery
  }
  function check(actor,ack) {
    requireActive(actor)
    if(gate.ready(actor)) {
      if(ack!==undefined)throw Error('BAD_ACK')
      return {action:'READY'}
    }
    if(manifest&&!isCurrent()){
      begin(actor,current.mode)
      if(ack!==undefined)throw Error('STALE_RESTORE')
    }
    const fresh=!manifest
    if(fresh) {
      if(ack!==undefined)throw Error('BAD_ACK')
      const expected=current
      const next=source.manifest({...limits,actor,mode:current.mode,authorize,includeTarget,personHandle})
      if(current!==expected||!same()||manifest)throw Error('STALE_HANDOFF')
      manifest=next
      restoredThrough=next.total
      restoredTail=store.settings.tail
      generation=gate.begin(actor,manifest.pages.length)
    }
    const page=pageAtCursor(actor,fresh)
    if(ack===undefined)return page
    if(!isDeepStrictEqual(ack,{page:page.page,token:page.token,consumed:true}))
      throw Error('BAD_ACK')
    gate.confirm(generation,page.page)
    position++
    if(!gate.ready(actor))return pageAtCursor(actor)
    manifest=null
    return {action:'READY'}
  }
  store.withLock(()=>{
    const old=control.read()
    const actor=old?.actor??owner
    begin(actor,actor===owner?'restart':'take',true)
    // Even an empty first SuperMemory page must be acknowledged before
    // the initial cross-read can complete and the new actor can speak.
    if(!store.superBot && !old && !store.snapshot().total && !Object.keys(store.manifest().special.entries).length)
      gate.confirm(generation,1)
  })
  return Object.freeze({
    begin:(actor,mode,beforeCommit)=>store.withLock(()=>begin(actor,mode,false,beforeCommit)),
    check:(actor,ack)=>store.withLock(()=>check(actor,ack)),
    current:()=>store.withLock(same),
    ready:actor=>store.withLock(()=>gate.ready(actor)&&same()&&permitted(actor,current.mode)),
    // Never bypass the initial takeover window through the decision helper.
    // Later turns may read messages completed under the new controller.
    recentLimit:completed=>!store.superBot?store.settings.tail:
      current.mode==='take'?Math.min(Math.max(4,restoredTail),Math.max(0,completed-restoredThrough)+restoredTail):4,
    get actor(){return current.actor},
    get epoch(){return current.epoch}
  })
}
