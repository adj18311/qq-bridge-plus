import { isDeepStrictEqual } from 'node:util'
import { sha256 } from './archive.mjs'
import { continuesDisclosure, published } from './group-review.mjs'
import { outboundScreen } from './policy.mjs'

const lifetimeMs=60000
const failed=state=>['OFFLINE','INTERRUPTED','QUOTA_EXHAUSTED'].includes(state)
const disabled=()=>{throw Error('DISABLED')}

// An intent lives in the sender's outbox, which may be out of scope next
// time. Keep one opaque marker per sender at the actual destination, even
// when operator recovery is off. Never look up an unregistered store.
export function openDelegateMarkers(inboxes) {
  const targets=new Map(inboxes.map(inbox=>[inbox.store.key,inbox]))
  const sources=new Set(),pending=new Map(),repair=new Set()
  for(const inbox of inboxes){
    const id=sha256(inbox.store.key)
    sources.add(id)
    inbox.transaction(s=>{
      if(s.incomingDelegates||s.groupSettlement)repair.add(inbox)
      const d=s.work?.sending
      const target=d?.delegate&&targets.get(d.target)
      if(!target)return
      if(!pending.has(target))pending.set(target,{})
      pending.get(target)[id]=sha256(d.attempt)
      repair.add(target)
    })
  }
  // Backfill legacy attempts and repair a crash on either side of an
  // outbox commit. Only a bound source can disprove its own marker.
  for(const inbox of repair)inbox.transaction(s=>{
    const markers=s.incomingDelegates??{}
    for(const id of Object.keys(markers))if(sources.has(id))delete markers[id]
    Object.assign(markers,pending.get(inbox))
    if(s.groupSettlement&&!Object.values(markers).includes(s.groupSettlement.attempt))delete s.groupSettlement
    if(Object.keys(markers).length)s.incomingDelegates=markers
    else delete s.incomingDelegates
  })
  function update(d,begin){
    const target=targets.get(d.target)
    if(!target){
      if(begin)throw Error('UNKNOWN_TARGET')
      return
    }
    const id=sha256(d.source),attempt=sha256(d.attempt)
    target.transaction(s=>{
      if(begin)(s.incomingDelegates??={})[id]=attempt
      else if(s.incomingDelegates?.[id]===attempt){
        if(s.groupSettlement?.attempt===attempt)delete s.groupSettlement
        delete s.incomingDelegates[id]
        if(!Object.keys(s.incomingDelegates).length)delete s.incomingDelegates
      }
    })
  }
  // The existing outgoing intent or incoming marker serializes all routes
  // into this group, including during an offline receipt investigation.
  function review(d,remaining) {
    if(!d.target.includes(':group:'))return
    return targets.get(d.target).transaction(s=>{
      if(s.incomingDelegates||s.work?.sending&&!s.work.sending.delegate)return 'busy'
      if(continuesDisclosure(s.groupReview,d.text,remaining,outboundScreen(d)))return 'unsafe'
    })
  }
  function settle(s,d,step) {
    if(!d.target.includes(':group:'))return
    if(!d.delegate){
      if(step.status==='sent')published(s,d.text)
      return
    }
    const attempt=sha256(d.attempt)
    // Publish before the sender commits its terminal result. The marker
    // remains until both writes are durable. A crash in between requires
    // the same authoritative receipt and cannot count the fragment twice.
    targets.get(d.target).transaction(target=>{
      if(target.incomingDelegates?.[sha256(d.source)]!==attempt)throw Error('RECEIPT_MISMATCH')
      if(target.groupSettlement){
        if(target.groupSettlement.attempt!==attempt||step.status!=='sent'||
           target.groupSettlement.receipt!==step.receipt)throw Error('RECEIPT_MISMATCH')
      }else if(step.status==='sent'){
        published(target,d.text)
        target.groupSettlement={attempt,receipt:step.receipt}
      }
    })
  }
  function rebind(old,inbox){
    if(!targets.delete(old))throw Error('STALE_BINDING')
    targets.set(inbox.store.key,inbox)
  }
  return {begin:d=>update(d,true),end:d=>update(d,false),review,settle,rebind}
}

// A review is local to this running host. The public object has no bearer
// token, draft, work contents or credential. A fresh review replaces the old
// one for this target only, and every matching resolution consumes it.
export function openTakeoverReview({keys,lookup,clock,admin,read,incidents,access}) {
  if(!access)return {reviewTakeover:disabled,resolveTakeover:disabled}
  const reviews=new Map()
  const byActor=new Map(keys.map(key=>[lookup(key).channel.owner,key]))
  function health(actor) {
    const key=byActor.get(actor)
    if(!key)throw Error('STALE_BINDING')
    const stopped=access.stopped(actor)
    const state=lookup(key).control.processor()
    return {state,incident:incidents.get(key)??0,stopped}
  }
  function incoming(key) {
    return lookup(key).control.incoming()
  }
  function inspect(key,now) {
    const {channel,control}=lookup(key)
    const {actor,epoch,pending,phase,work,queued,frozen,completed,incomingDelegates}=read(key,now)
    const controller=health(actor)
    const requester=pending?health(pending):null
    let action=null
    if(!frozen&&pending){
      if(requester.stopped&&failed(requester.state))action='CANCEL_PENDING'
    }else if(!frozen&&actor!==channel.owner&&controller.stopped&&failed(controller.state)&&
             !work&&!incomingDelegates&&['IDLE','RESTORING'].includes(phase)&&
             access.canRestore(channel.owner)&&channel.canRestoreOwner()){
      action='RETURN_OWNER'
    }
    const summary={key,actor,epoch,pending,phase,queued,action,incomingDelegates,
      controllerState:controller.state,pendingState:requester?.state??null}
    return {summary,controller,requester,work,completed,revision:control.revision,
      adminIncident:incidents.get(byActor.get(admin))}
  }
  function authorize(auth,key) {
    if(access.authorize(auth,key)!==true||health(admin).state!=='AVAILABLE')
      throw Error('FORBIDDEN')
  }
  function reviewTakeover(auth,key) {
    authorize(auth,key)
    const at=clock()
    const snapshot=inspect(key,at)
    const ticket=Object.freeze(snapshot.summary)
    reviews.set(key,{ticket,at,snapshot})
    return ticket
  }
  function resolveTakeover(auth,key,ticket) {
    const review=reviews.get(key)
    if(review&&review.ticket===ticket)reviews.delete(key)
    authorize(auth,key)
    if(!review||review.ticket!==ticket)throw Error('STALE_TAKEOVER')
    const now=clock()
    if(now<review.at||now-review.at>=lifetimeMs||!isDeepStrictEqual(inspect(key,now),review.snapshot))
      throw Error('STALE_TAKEOVER')
    if(!ticket.action)throw Error('UNSAFE_TAKEOVER')
    const {controller,requester,revision,adminIncident}=review.snapshot
    function current() {
      const returning=ticket.action==='RETURN_OWNER'
      const {channel}=lookup(key)
      if(returning&&(!access.canRestore(channel.owner)||!channel.canRestoreOwner()))return false
      if(!access.stopped(returning?ticket.actor:ticket.pending))return false
      // Recheck authority and expiry after the handoff's restore permission
      // callback. The final credential and clock providers must be pure
      // synchronous reads. Only local comparisons and storage reads follow.
      authorize(auth,key)
      const at=clock()
      return at>=review.at&&at-review.at<lifetimeMs&&!reviews.has(key)&&
        incidents.get(byActor.get(admin))===adminIncident&&
        (incidents.get(byActor.get(ticket.actor))??0)===controller.incident&&
        (returning?!incoming(key):(incidents.get(byActor.get(ticket.pending))??0)===requester.incident)
    }
    return lookup(key).control.apply(ticket,revision,current)
  }
  function rebind(key,previous,next){
    if(byActor.get(previous)!==key)throw Error('STALE_BINDING')
    reviews.clear()
    byActor.delete(previous)
    byActor.set(next,key)
    if(admin===previous)admin=next
    incidents.delete(key)
  }
  return {reviewTakeover,resolveTakeover,rebind}
}
