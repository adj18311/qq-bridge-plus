import { openTakeoverReview } from './takeover-review.mjs'

// Private operator diagnostics. Reports carry fixed codes and identifiers,
// never a draft, an error string, a credential or a model transcript.
const states=new Set(['AVAILABLE','OFFLINE','QUOTA_EXHAUSTED','INTERRUPTED'])

// RESUME advances work.epoch, while the transport still knows the original
// epoch and possibly a different delegated destination. Preserve both facts.
function pendingDelivery({attempt,workId,actor,epoch,target,index,delegate}) {
  return {attempt,workId,actor,epoch,target,index,delegate}
}

// Strongly connected components of the current and prospective assignments.
// An owner in a cycle can still serve its other chats. This is a warning only.
function cyclesOf(rows) {
  const ids=new Set(rows.map(r=>r.owner))
  const edges=new Map(),reverse=new Map([...ids].map(id=>[id,[]]))
  for(const {owner,actor,pending} of rows){
    const targets=[actor,pending].filter(v=>v!==owner&&ids.has(v))
    edges.set(owner,targets)
    for(const id of targets)reverse.get(id).push(owner)
  }
  function visit(graph,order,collect){
    const seen=new Set()
    for(const root of order){
      if(seen.has(root))continue
      const list=[],stack=[[root,false]]
      while(stack.length){
        const [node,exit]=stack.pop()
        if(exit){list.push(node);continue}
        if(seen.has(node))continue
        seen.add(node)
        stack.push([node,true])
        for(const next of graph.get(node))if(!seen.has(next))stack.push([next,false])
      }
      collect(list)
    }
  }
  const finish=[],cycles=[]
  visit(edges,ids,group=>{for(const id of group)finish.push(id)})
  visit(reverse,finish.reverse(),group=>{if(group.length>1)cycles.push(group.sort())})
  return cycles.sort((x,y)=>x[0].localeCompare(y[0]))
}

export function openRecovery({keys,lookup,clock,admin,takeoverRecovery}) {
  const incidents=new Map()
  function reportActor(key,code,{onlyAvailable=false}={}) {
    if(!states.has(code))throw Error('BAD_ACTOR_STATE')
    const {inbox,channel}=lookup(key)
    channel.status()
    const changed=inbox.transaction(s=>{
      if(onlyAvailable&&s.processor||(s.processor??'AVAILABLE')===code)return false
      if(code==='AVAILABLE')delete s.processor
      else s.processor=code
      return true
    })
    if(changed&&takeoverRecovery)incidents.set(key,(incidents.get(key)??0)+1)
  }
  function read(key,now) {
    const {channel,inbox}=lookup(key)
    const {actor,epoch,pending,ready,busy,frozen,queued,completed}=channel.status()
    return inbox.transaction(s=>{
      const w=s.work,dispatching=channel.inFlight()
      return {key,owner:channel.owner,actor,epoch,pending,ready,queued,completed,
        processor:s.processor??'AVAILABLE',frozen,
        ...(takeoverRecovery?{incomingDelegates:Object.keys(s.incomingDelegates??{}).length,
          controlMs:actor!==channel.owner&&s.control?.actor===actor&&
          Number.isSafeInteger(s.control.since)?Math.max(0,now-s.control.since):null}:{}),
        pendingMs:pending&&Number.isSafeInteger(s.pendingSince)?Math.max(0,now-s.pendingSince):null,
        phase:frozen?'FROZEN':!ready?'RESTORING':dispatching?'SENDING':w?.sending?'AWAITING_RECEIPT':busy?'PROCESSING':'IDLE',
        work:w?{id:w.work_id,epoch:w.epoch,confirmed:w.receipts.length,pendingAttempt:w.sending?.attempt??null,
          ...(w.sending&&!dispatching?{pendingDelivery:pendingDelivery(w.sending)}:{}),
          attempts:w.attempts.map(({id,status})=>({id,status}))}:null}
    })
  }
  function audit({pendingLimitMs,controlLimitMs}={}) {
    if(pendingLimitMs!==undefined&&(!Number.isSafeInteger(pendingLimitMs)||pendingLimitMs<1))
      throw Error('BAD_PENDING_LIMIT')
    if(takeoverRecovery&&controlLimitMs!==undefined&&(!Number.isSafeInteger(controlLimitMs)||controlLimitMs<1))
      throw Error('BAD_CONTROL_LIMIT')
    const now=clock()
    const sessions=keys.map(key=>read(key,now))
    const cycles=cyclesOf(sessions)
    const cyclic=new Set(cycles.flat()),notices=[]
    const processors=new Map(sessions.map(r=>[r.owner,r.processor]))
    for(const row of sessions) {
      const {key,actor,owner,pending,pendingMs,work}=row
      const issues=[]
      const controller=processors.get(actor)
      if(controller!=='AVAILABLE')issues.push(controller??'UNBOUND_ACTOR')
      if(!row.ready&&controller!=='AVAILABLE')issues.push('RESTORE_INTERRUPTED')
      // A frozen or restoring session may still have a live transport.
      if(work?.pendingDelivery)issues.push('SEND_UNCERTAIN')
      if(pendingLimitMs!==undefined&&pendingMs!==null&&pendingMs>=pendingLimitMs)issues.push('LONG_PENDING')
      if(takeoverRecovery){
        row.controllerState=controller??'UNBOUND_ACTOR'
        row.pendingState=pending?processors.get(pending)??'UNBOUND_ACTOR':null
        if(pending&&row.pendingState!=='AVAILABLE')issues.push('PENDING_'+row.pendingState)
        if(row.incomingDelegates)issues.push('INCOMING_DELEGATE_PENDING')
        if(controlLimitMs!==undefined&&row.controlMs!==null&&row.controlMs>=controlLimitMs)issues.push('LONG_CONTROL')
      }
      if(cyclic.has(owner))issues.push('CONTROL_CYCLE')
      row.issues=issues
      // One local notification per continuing condition. An explicit scan
      // after resolution re-arms that condition, including after restart.
      lookup(key).inbox.transaction(s=>{
        const current=issues.map(code=>[code,actor,code==='LONG_PENDING'||code.startsWith('PENDING_')?pending:
          code==='SEND_UNCERTAIN'?work.pendingAttempt:null])
        const old=new Set((s.notices??[]).map(x=>JSON.stringify(x)))
        for(const entry of current)if(!old.has(JSON.stringify(entry)))notices.push({key,code:entry[0]})
        if(current.length)s.notices=current
        else delete s.notices
      })
    }
    return {sessions,cycles,notices}
  }
  const review=openTakeoverReview({keys,lookup,clock,admin,read,incidents,access:takeoverRecovery})
  return Object.freeze({audit,reportActor,...review})
}
