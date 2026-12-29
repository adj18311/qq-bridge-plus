import { openMaintenance } from './maintenance.mjs'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { openHandoff } from './handoff.mjs'
import { cycleDenial } from './takeover-graph.mjs'
import { recentPages } from './restore.mjs'
import { assertSid } from './config.mjs'
import { openCycle } from './cycle.mjs'
import { openOutbox } from './outbox.mjs'
import { finish } from './round.mjs'
import { capture,contentHash,indexKey,ingestFrames } from './adapter.mjs'
import { openSpecial } from './edit.mjs'
import { disconnect, inboundStatus, reconnect, resolveGap, restartInbound } from './inbound.mjs'

export function decide({busy,pending,ready,queued}) {
  if(busy) return 'FINISH'
  if(pending) return 'HANDOFF'
  if(!ready) return 'RESTORE'
  return queued>0?'CLAIM':'WAIT'
}

const reject=(message,reason)=>({success:false,message,...(reason?{reason}: {})})
const inactive=(actor,owner)=>({action:actor===owner?'SUSPEND':'STOP'})
function clearPending(s) {
  s.pending=null
  delete s.pendingSince
  delete s.pendingId
}
const underlying=m=>({at:m.at,name:m.name,seq:m.seq,text:m.text})
function show(work,action,people) {
  return {action,work_id:work.work_id,epoch:work.epoch,
    readThroughSeq:work.input.at(-1).seq,newMessages:work.input.map(m=>({...underlying(m),...people?.project(m,work.actor)})),
    ...(work.homeWakeSeqs?{directed_seqs:work.homeWakeSeqs}:{}),
    ...(work.homeWakeSeqs?.length===0?{can_reply:false}:{}),
    // A delegate is a real delivery but never a reply in the source chat.
    // Older work may have only its confirmed attempt, without delegated text.
    ...(action==='RESUME'&&work.attempts.some(step=>step.status==='sent')?{hasConfirmedDelivery:true}:{}),
    successfulReplies:work.receipts.length,needsReconciliation:!!work.sending}
}

// An inbox and its handoff generation have a single host. A replacement host
// revokes the previous handle. No await occurs between deciding and persisting
// a claim. Notifications carry no message bodies or read position.
export function openChannel(inbox,{admin,actors,allow,onClaim=()=>{},batchSize=30,limits,multiWait=false,clock=Date.now,requireResumeEpoch=false,people,supervising=()=>false,crossReadEnabled=()=>true,roundPolicy,onWriteFailure,nativeBacklog,
    policy,send,timeoutMs,replyQuietMs=3000,canUseContext=()=>true,afterComplete=()=>{},afterSpecial=()=>{},onChange=()=>{},registerRecovery,delegates,suggestionFor,authorizeSpecial,
    basicBusy=()=>false,settleWaiting,changing,takeoverLimit=1,currentTakeoverLimit=()=>takeoverLimit,takeoverCount=()=>0,wouldCycle=()=>false,fault=()=>{}}) {
  const {store,key}=inbox
  const owner=store.key.split(':')[0]
  const ids=new Set(actors.map(assertSid))
  if(!ids.has(owner)||!ids.has(admin)||!Number.isSafeInteger(batchSize)||batchSize<1)
    throw Error('BAD_CHANNEL')
  const cycle=openCycle(store,{fault,crossReadEnabled})
  // A claim, not an individual tool call, is the unit of configuration.
  // Persist its policy with the work so a process restart resumes it exactly.
  function selectPolicy(work){
    if(!store.useSettings||!roundPolicy)return
    const policy=work?.memoryPolicy??roundPolicy()
    store.useSettings(policy.settings)
    if(work)work.memoryPolicy=policy
  }
  function permitted(actor,operation) {
    return ids.has(actor)&&allow?.({actor,operation,key,target:store.key})===true
  }
  const maintenance=people?openMaintenance(store,{people,permitted,limits,clock}):null
  function requireActor(actor,operation) {
    if(!permitted(actor,operation))throw Error('FORBIDDEN')
    if(!gate.current())throw Error('STALE_HANDOFF')
  }
  let verifyReturn
  const gate=openHandoff(store,{limits,personHandle:people?.handle,includeTarget:multiWait,authorize:({actor})=>{
    if(owner===admin&&actor!==admin||!permitted(actor,'restore'))return false
    // An authorization callback may synchronously report a new incident.
    if(actor===owner)verifyReturn?.()
    return true
  }})
  const waiters=new Map()
  const tools=new Set()
  // Review capabilities never survive this host. A local revision also
  // distinguishes two reservations by the same actor at the same clock tick.
  let revision=0,inputRevision=0
  const reviewRevision=()=>revision+inputRevision
  let notified=false,closed=false,lastInputAt=Date.now()
  if(!Number.isSafeInteger(replyQuietMs)||replyQuietMs<1||replyQuietMs>600000)throw Error('BAD_REPLY_QUIET')
  function tx(fn) {
    return inbox.transaction(s=>{
      if(closed||!gate.current())throw Error('STALE_HANDOFF')
      return fn(s)
    })
  }
  function deliveryTx(fn) {
    let terminal
    const result=workTx(fn,{beforeWrite(previous,current){
      const old=previous.work?.sending,next=current.work?.sending
      if(old?.attempt===next?.attempt)return
      // Seal a delegate only after validating the source, before its intent
      // is written. A superseded draft must not strand a destination marker.
      if(next?.delegate)delegates.begin(next)
      if(old)delegates.settle(previous,old,current.work.attempts.find(a=>a.id===old.attempt))
      if(old?.delegate)terminal=old
    }})
    // Both sides have committed. A failed marker cleanup keeps this
    // destination fenced until boot repair, but cannot make an already
    // verified receipt unknown or create another pending send.
    if(terminal)try{delegates.end(terminal)}catch{/* repaired from the bound source on reopen */}
    return result
  }
  const outbox=openOutbox({tx:delegates?deliveryTx:workTx,reviewGroup:delegates?.review,
    workFor,store,gate,permitted,policy,send,timeoutMs,canUseContext,fault})
  // Basic has already completed this batch. It must never become driver work,
  // including if we stop between the archive commit and the inbox checkpoint.
  function flushObserved(s) {
    const job=s.basicDone
    if(!job)return
    if(s.work||job.round.target!==store.key||job.round.actor!==gate.actor||job.total!==s.completed+1)
      throw Error('HOST_WORK_CONFLICT')
    const r=cycle.complete(job.round,job.changes,job.version,undefined,job.policy)
    if(r.total!==job.total||store.snapshot().seq!==s.readThroughSeq)throw Error('HOST_WORK_CONFLICT')
    s.completed=r.total
    delete s.basicDone
    return {...r,syncEnabled:job.policy?.crossReadEnabled,...(job.editStatus?{special:job.editStatus}:{})}
  }
  function requireBasic(s,actor,epoch) {
    requireActor(actor,'check')
    if(gate.actor!==actor||actor!==owner&&epoch!==gate.epoch||s.work||s.freeze||
      s.unread.length||s.gap?.held.length||!gate.ready(actor))throw Error('NOT_ACTIVE')
  }
  // A native special edit has its own durable journal. Do not advance the
  // Basic inbox, the ordinary round clock or the cross-read schedule here.
  function writeBasicSpecial(msg,raw,policy,prepare,actor=owner,epoch) {
    let status
    try{
      const saved=tx(s=>{
        requireBasic(s,actor,epoch)
        if(s.basicDone||!maintenance)throw Error('NOT_ACTIVE')
        if(policy&&store.useSettings)store.useSettings(policy.settings)
        const input=[{...capture(key,msg,raw,msg.time,s.origin),seq:msg.seq}]
        const plan=prepare({actor,input},maintenance,people)
        if(plan.status){status=plan.status;throw Error('SPECIAL_REJECTED')}
        const book=openSpecial(store)
        const written=book.apply(plan.version,plan.changes)
        return {status:'SAVED',version:written.version,id:plan.id}
      })
      afterSpecial('updated')
      return saved
    }catch(error){
      if(error.message.startsWith('SPECIAL_LIMIT'))status='limit'
      if(status)afterSpecial(status)
      else onWriteFailure?.(key,true)
      throw error
    }
  }
  function observeBasic(batch,receipts,policy,edit,actor=owner,epoch) {
    tx(s=>{
      requireBasic(s,actor,epoch)
      flushObserved(s)
      // This already-delivered native batch must never be re-queued. Record
      // the empty, unproved interval without releasing any held frame.
      if(s.gap?.phase==='UNVERIFIED')resolveGap(s,key,s.gap.id,null)
      if(s.gap)throw Error('NOT_RECONNECTED')
      const added=ingestFrames(s,key,batch,{fromBasic:true}).filter(row=>row.added)
      if(!added.length)return
      const round=finish({id:randomUUID(),actor,target:store.key,done:true,
        input:s.unread,receipts:receipts.map(item=>({...item,ok:true,id:'sent/'+store.key+'/'+item.id}))})
      // Only the local reviewed edit bound to this acknowledged batch can
      // participate. Never fail an accepted Basic reply over an optional edit.
      let plan
      if(edit)try{plan=edit(round,maintenance,people)}catch{plan={editStatus:'rejected'}}
      s.basicDone={round,total:s.completed+1,policy,...plan}
      s.unread=[]
      s.readThroughSeq=s.last
    })
    const r=tx(flushObserved)
    if(r)afterComplete(r)
    return r
  }
  function basicBoundary() {
    return controlTx((s,change)=>{
      if(s.work||s.freeze||!s.pending||tools.size)return false
      requireActor(gate.actor,'check')
      return !change(s.pending)
    })
  }
  // Memory and handoff records can both reach disk before the inbox commit.
  function recoverCompleted() {
    tx(flushObserved)
    const snap=store.snapshot()
    tx(s=>{
      restartInbound(s)
      if(s.completed!==snap.total){
        const last=snap.pending.at(-1)??snap.files.at(-1)?.at(-1)
        if(s.completed+1!==snap.total||!s.work?.finishing||s.work.work_id!==last?.id||
          s.readThroughSeq!==snap.seq)throw Error('HOST_WORK_CONFLICT')
        s.completed=snap.total
        s.work=null
      }
      // A committed controller cannot still be waiting to take this chat.
      // A tool-only transfer has no memory delta. Leave a different pending
      // actor and all unread input intact, and require normal page recovery.
      if(s.pending===gate.actor){
        if(s.work||gate.actor===owner)throw Error('HOST_WORK_CONFLICT')
        clearPending(s)
      }
      // Preserve the owner and age of reservations created before IDs existed.
      if(s.pending&&s.pendingId==null)s.pendingId=randomUUID()
      if(s.control&&s.control.actor!==gate.actor)delete s.control
      if(gate.actor===owner)delete s.returnRequested
      if(s.work)selectPolicy(s.work)
    })
  }
  recoverCompleted()
  // Read only the two edges. status() also calls restore authorization,
  // which can reenter the host and change a different channel mid-walk.
  function controlLink() {
    return tx(s=>({actor:gate.actor,pending:s.pending}))
  }
  function takeoverDenial(actor,reserved=false) {
    if(wouldCycle(actor,owner))return cycleDenial
    if(!reserved&&takeoverCount(actor,key)>=currentTakeoverLimit())
      return reject('同时接管数量已达上限','TAKEOVER_LIMIT')
  }
  // A single material packet can contain thousands of field checks. Reuse
  // only the immutable binding, never an authorization result or any text.
  // The authoritative handoff generation changes synchronously. Do not keep
  // a copy past the next microtask, even when no control change was observed.
  let review
  function reviewBinding() {
    if(!closed && review?.epoch===gate.epoch)return review
    const value=Object.freeze(tx(s=>({actor:gate.actor,epoch:gate.epoch,frozen:s.freeze})))
    review=value
    queueMicrotask(()=>{if(review===value)review=undefined})
    return value
  }
  function status(requester) {
    return tx(s=>({actor:gate.actor,epoch:gate.epoch,pending:s.pending,
      ...(s.pending&&s.pending===requester?{pendingId:s.pendingId}:{}),
      ...(s.returnRequested?{returnRequested:true}:{}),
      busy:!!(s.work||tools.size),queued:s.unread.length,readThroughSeq:s.readThroughSeq,
      completed:s.completed,frozen:s.freeze,waiting:waiters.size,ready:gate.ready(gate.actor),
      ...(s.gap||s.unverifiedGaps?{inbound:inboundStatus(s)}:{})}))
  }
  function wake(reason,previous) {
    for(const [actor,waiter] of [...waiters]){
      if(actor===gate.actor||reason==='CLOSED'||reason==='CONTROL_CHANGED'&&actor===previous)
        waiter.finish(reason)
    }
  }
  // Publish the change after the inbox commit, still synchronously. Observers
  // and cancellation listeners may enter the host again and must see new state.
  function controlTx(fn,{check=false}={}) {
    let event
    const result=workTx((s,verify)=>fn(s,next=>{
      const previous=gate.actor
      if(next!==previous){
        selectPolicy()
        const since=registerRecovery&&next!==owner?clock():null
        // Clock and restore hooks may have changed OTHER targets. Check the
        // graph after those hooks, before writing a generation or waking anyone.
        let denied
        const epoch=gate.begin(next,next===owner?'release':'take',()=>{
          if(next!==owner)denied=takeoverDenial(next,s.pending===next)
          if(denied)return false
          verify?.()
        })
        if(epoch===false)return denied
        if(since!==null)s.control={actor:next,since}
        else delete s.control
      }
      clearPending(s)
      delete s.returnRequested
      event={previous,change:{actor:next,epoch:gate.epoch,key},frozen:s.freeze}
    }),{controlOnly:!check})
    if(event){
      notified=false
      wake('CONTROL_CHANGED',event.previous)
      onChange(event.change,event.frozen)
    }
    return result
  }
  function takeover(actor) {
    // A Basic wait already in progress will not re-enter its boundary hook.
    // Commit the old seat's observed prefix before the handoff snapshots it.
    // Recheck the complete claim inside controlTx after this separate write.
    if(settleWaiting&&gate.actor===owner&&owner!==admin&&actor!==owner)
      settleWaiting(key,()=>permitted(actor,'takeover')&&!takeoverDenial(actor))
    return controlTx((s,change)=>{
      requireActor(actor,'takeover')
      if(s.freeze)return reject('已暂停接管')
      if(s.returnRequested)return reject('正在归还会话')
      if(actor===owner)return reject('不能接管自己')
      if(owner===admin)return reject('我不能接管管理员私聊')
      if(s.pending===actor)return {success:true,status:'PENDING',pending_id:s.pendingId}
      if(gate.actor===actor&&!s.pending)return {success:true,status:'CONTROLLED'}
      const denied=takeoverDenial(actor)
      if(denied)return denied
      if(actor!==admin){
        if(s.pending===admin||gate.actor===admin)return reject('该会话正在由管理员接管')
        if(s.pending||gate.actor!==owner)return reject('被其他会话抢先了')
      }
      if(s.work||tools.size||s.pending||basicBusy(key)){
        const since=clock()
        const blocked=takeoverDenial(actor)
        if(blocked)return blocked
        s.pending=actor
        s.pendingSince=since
        s.pendingId=randomUUID()
        return {success:true,status:'PENDING',pending_id:s.pendingId}
      }
      return change(actor)??{success:true,status:'CONTROLLED'}
    })
  }
  function withdraw(actor,pendingId) {
    return controlTx(s=>{
      requireActor(actor,'takeover')
      if(s.freeze)return reject('已暂停接管')
      // Never fall back to release: the handoff or a newer request may have won.
      if(s.pending!==actor||!pendingId||s.pendingId!==pendingId)
        return reject('当前没有可撤回的对应接管申请','PENDING_NOT_CURRENT')
      clearPending(s)
      return {success:true,status:'WITHDRAWN'}
    })
  }
  // Host-only roster cleanup. The applicant may already have lost its
  // permission to call withdraw. Never change an active owner or a newer
  // reservation if either edge changed before this transaction.
  function cancelDeparted(actor,pendingId){
    return controlTx(s=>{
      if(!gate.current())throw Error('STALE_HANDOFF')
      if(!pendingId||s.pendingId!==pendingId||s.pending!==actor)return false
      clearPending(s)
      return true
    })
  }
  // The trusted host can cancel reservations without impersonating an
  // applicant. An in-flight reply still has to reconcile before a handoff.
  function returnToOwner(){
    return controlTx((s,change)=>{
      const result={withdrawn:!!s.pending,released:false,deferred:false}
      clearPending(s)
      if(gate.actor!==owner){
        if(s.work||tools.size){s.returnRequested=true;result.deferred=true}
        else {change(owner);result.released=true}
      }
      return result
    })
  }
  function release(actor) {
    return controlTx((s,change)=>{
      requireActor(actor,'release')
      if(actor!==gate.actor||actor===owner||s.work||tools.size||s.pending)return reject('当前不能释放')
      change(owner)
      return {success:true}
    })
  }
  // Only the trusted host receives this capability. Recheck the channel
  // boundary in the transaction and use the normal release notification path.
  registerRecovery?.(Object.freeze({get revision(){return reviewRevision()},
    processor:()=>tx(s=>s.processor??'AVAILABLE'),
    incoming:()=>tx(s=>!!s.incomingDelegates),
    apply({actor,epoch,pending,queued,action},expected,current){
      return controlTx((s,change)=>{
        if(expected!==reviewRevision()||gate.actor!==actor||gate.epoch!==epoch||s.pending!==pending||s.unread.length!==queued)
          throw Error('STALE_TAKEOVER')
        if(s.freeze||owner===admin)throw Error('UNSAFE_TAKEOVER')
        function verify(){
          // A reentrant callback may have committed new input under the
          // same lock. Never write an older inbox over that arrival.
          if(!current()||reviewRevision()!==expected||!tx(latest=>isDeepStrictEqual(s,latest)))
            throw Error('STALE_TAKEOVER')
        }
        if(action==='CANCEL_PENDING'&&pending){
          verify()
          clearPending(s)
        }else if(action==='RETURN_OWNER'&&actor!==owner&&!pending&&!s.work&&
                 !tools.size&&!outbox.busy&&!waiters.size){
          if(verifyReturn)throw Error('STALE_TAKEOVER')
          verifyReturn=()=>{
            verify()
            if(tools.size||waiters.size||outbox.busy)throw Error('STALE_TAKEOVER')
          }
          try{change(owner)}finally{verifyReturn=undefined}
        }else throw Error('UNSAFE_TAKEOVER')
        return {success:true,action,key,actor:gate.actor,epoch:gate.epoch,pending:s.pending}
      })
    }}))
  function handoffBasic(deliver,live){
    return tx(s=>{
      if(gate.actor!==owner||!gate.ready(owner)||s.work||s.basicDone||s.freeze||s.pending||s.returnRequested||
         tools.size||outbox.busy||s.gap&&(s.gap.phase!=='UNVERIFIED'||!live))return false
      if(s.gap)resolveGap(s,key,s.gap.id,null)
      if(!s.unread.length)return false
      const directed=new Set(s.wakeDirected)
      const tracked=deliver({origin:s.origin,rows:s.unread.map(message=>({message:structuredClone(message),
        directed:directed.has(message.seq)}))})
      if(!(tracked instanceof Set))throw Error('BAD_BASIC_BACKLOG')
      for(const m of s.unread){
        if(tracked.has(m.id))(s.basicTransfers??={})[indexKey(m)]=contentHash(m)
      }
      s.readThroughSeq=s.unread.at(-1).seq
      s.basicHandoffThrough=s.readThroughSeq
      s.unread=[]
      s.wakeDirected=[]
      return true
    })
  }
  function arrived() {
    lastInputAt=Date.now()
    const waiter=waiters.get(gate.actor)
    if(waiter)waiter.arrive(inbox.takeSnapshot().unread.length)
  }
  function ingest(batch,live=false) {
    const result=tx(s=>{
      // Check and publish in the same transaction. Never release earlier
      // buffered traffic, or mark missing history as verified.
      if(live===true&&s.gap?.phase==='UNVERIFIED'&&s.gap.firstLive===0&&!s.gap.held.length)
        resolveGap(s,key,s.gap.id,null)
      return ingestFrames(s,key,batch)
    })
    if(registerRecovery&&result.some(x=>x.added||x.held))inputRevision++
    if(result.some(x=>x.added))arrived()
    return result
  }
  const inbound=Object.freeze({
    inspect:()=>tx(s=>inboundStatus(s,true)),
    disconnect:()=>tx(disconnect),
    reconnect:id=>tx(s=>reconnect(s,id)),
    resolve(id,proof,classify) {
      const batch=tx(s=>resolveGap(s,key,id,proof,classify))
      if(batch.arrivals.length)arrived()
      return batch
    }
  })
  function beginTool(actor) {
    const token=Symbol('active tool')
    tx(s=>{
      requireActor(actor,'tool')
      if(actor!==gate.actor||!gate.ready(actor)||s.freeze||waiters.has(actor)||
        (!s.work&&s.pending))throw Error('NOT_ACTIVE')
      tools.add(token)
      revision++
    })
    return ()=>{
      const removed=tools.delete(token)
      if(removed&&!closed&&!tools.size&&tx(s=>s.returnRequested&&!s.work))returnToOwner()
      return removed
    }
  }
  function workFor(s,actor,id) {
    if(!id||actor!==gate.actor||!gate.ready(actor)||s.work?.actor!==actor||
       s.work.epoch!==gate.epoch||s.work.work_id!==id)throw Error('STALE_WORK')
    return s.work
  }
  // Charge before calling the adapter. A crash at any later point leaves the
  // outcome unknown unless that exact attempt was explicitly refused.
  function modelStep(actor,work,stage,maxRetries) {
    return workTx(s=>{
      requireActor(actor,'check')
      const w=workFor(s,actor,work.work_id)
      if(s.freeze||work.epoch!==w.epoch||w.finishing||tools.size||waiters.has(actor)||
         !canUseContext({actor,key,epoch:w.epoch}))throw Error('STALE_WORK')
      if(work.special&&(!permitted(actor,'specialRead')||work.special.editable&&!permitted(actor,'specialWrite')||
         store.manifest().special?.version!==work.special.version))throw Error('STALE_WORK')
      // At dequeue an intent must already exist. Permit only that exact
      // pending attempt, without opening another model request or delivery.
      if(stage==='delivery')return w.supervision?.retryable===false&&w.sending?.attempt===work.attempt
      if(w.attempts.length||w.sending||w.receipts.length||outbox.busy)return {reason:'RECONCILE'}
      const budget=w.supervision
      if(!budget){
        if(stage!=='begin'||work.action!=='PROCESS')return {reason:'MODEL_REVIEW_REQUIRED'}
        w.supervision={maxRetries,attempts:1,retryable:false}
        return {attempts:1}
      }
      if(stage==='validate'&&!budget.retryable)return {attempts:budget.attempts}
      if(stage==='refused')budget.retryable=true
      if(!budget.retryable)return {reason:'MODEL_REVIEW_REQUIRED'}
      budget.maxRetries=Math.min(budget.maxRetries,maxRetries)
      if(budget.attempts>budget.maxRetries)return {reason:'MODEL_RETRY_EXHAUSTED'}
      if(stage==='begin'){
        budget.attempts++
        budget.retryable=false
      }
      return {attempts:budget.attempts}
    })
  }
  function readSpecial(actor,request) {
    return tx(s=>{
      requireActor(actor,'check')
      const work=workFor(s,actor,request.work_id)
      if(s.freeze||request.epoch!==gate.epoch||work.finishing||
        !canUseContext({actor,key,epoch:gate.epoch}))throw Error('STALE_WORK')
      return maintenance.read(actor,request)
    })
  }
  // Cache only the immutable projection for this provider call. Each page
  // still checks the registered actor, persisted claim and current authority.
  const recent=new WeakMap()
  function readRecent(actor,work,page=1,signal) {
    if(!Number.isSafeInteger(page)||page<1)throw Error('BAD_PAGE')
    return tx(s=>{
      requireActor(actor,'check')
      const active=workFor(s,actor,work.work_id)
      if(signal.aborted||s.freeze||work.epoch!==gate.epoch||active.finishing||
        !canUseContext({actor,key,epoch:gate.epoch}))throw Error('STALE_WORK')
      if(!recent.has(work)){
        const pages=recentPages(store,s.completed,people?.handle,limits,gate.recentLimit(s.completed))
        if(signal.aborted)throw Error('STALE_WORK')
        recent.set(work,pages)
        signal.addEventListener('abort',()=>recent.delete(work),{once:true})
      }
      const part=recent.get(work)[page-1]
      if(!part)throw Error('BAD_PAGE')
      return part
    })
  }
  function finishWork(s,actor,args) {
    const w=workFor(s,actor,args.completed_work_id)
    if(w.sending||outbox.busy||tools.size||waiters.has(actor))throw Error('WORK_IN_PROGRESS')
    selectPolicy(w)
    let plan=args.special_edits?maintenance.prepare(w,args.special_edits,args.special_version):null
    // A pure host lookup, never a model call or a new RPC field.
    const scope={key,actor,workId:w.work_id,epoch:w.epoch}
    const allowed=!!suggestionFor&&permitted(actor,'proposeMemory')
    const suggestion=allowed?suggestionFor({...scope}):undefined
    if(plan?.changes.length&&authorizeSpecial){
      // A late denial discards only the optional edit. A delivered reply
      // still belongs to this turn and must never be sent a second time.
      if(!allowed||authorizeSpecial({...scope,edits:args.special_edits,version:args.special_version})!==true)
        plan={status:'rejected',changes:[],created:[]}
    }
    const round=finish({id:w.work_id,actor,target:store.key,done:true,input:w.input,receipts:w.receipts})
    const changes=plan?.changes??args.events??[]
    let result
    try{result=cycle.complete(round,changes,args.special_version,suggestion,w.memoryPolicy)}
    catch(error){onWriteFailure?.(key,changes.length>0);throw error}
    if(w.memoryPolicy)result.syncEnabled=w.memoryPolicy.crossReadEnabled
    if(plan){
      const status=plan.status??result.special
      result.special_result={status,created:status==='updated'?plan.created:[]}
      if(status==='stale')result.notice='特殊记忆版本已变化。本轮已完成，下次请重新读取再编辑。'
      if(status==='rejected')result.notice='特殊记忆未通过检查。本轮已完成，原文件保持不变。'
    }
    if(!result.added && store.snapshot().seq!==w.input.at(-1).seq)throw Error('WORK_CONFLICT')
    fault('memory-committed')
    s.completed=result.total
    s.work=null
    return result
  }
  // Both completion phases and RESUME can call user-supplied hooks. A hook
  // may have already committed input under this lock. Stage only the work
  // and handoff edits, never a replacement for the older unread queue.
  function workTx(fn,{controlOnly=false,beforeWrite}={}) {
    return tx(before=>{
      // A fresh claim has its own prefix check below. All reservation edits
      // need this guard, including a direct take/release on an idle inbox.
      if(!controlOnly&&!before.work&&!before.pending)return fn(before)
      const epoch=gate.epoch,version=revision
      const draft={...before,work:controlOnly?before.work:structuredClone(before.work)}
      let handoff=false
      function verify(latest){
        if(revision!==version||gate.epoch!==epoch+(handoff?1:0)||
           latest.freeze!==before.freeze||latest.completed!==before.completed||
           latest.readThroughSeq!==before.readThroughSeq||latest.pending!==before.pending||
           latest.pendingSince!==before.pendingSince||latest.pendingId!==before.pendingId||latest.returnRequested!==before.returnRequested||
           !isDeepStrictEqual(before.control,latest.control)||
           !isDeepStrictEqual(before.work,latest.work))throw Error('STALE_WORK')
      }
      const result=fn(draft,()=>{
        tx(verify)
        handoff=true
      })
      const controlChanged=handoff||before.pending!==draft.pending||before.pendingId!==draft.pendingId||before.returnRequested!==draft.returnRequested
      if(!controlChanged&&isDeepStrictEqual(before.work,draft.work))return result
      tx(latest=>{
        verify(latest)
        beforeWrite?.(latest,draft)
        if(!controlOnly){
          latest.work=draft.work
          latest.completed=draft.completed
        }
        if(controlChanged){
          latest.pending=draft.pending
          for(const field of ['pendingSince','pendingId','control','returnRequested']){
            if(Object.hasOwn(draft,field))latest[field]=draft[field]
            else delete latest[field]
          }
        }
      })
      if(controlChanged)revision++
      return result
    })
  }
  function check(actor,args={},wakeTicket) {
    let claimed,completed
    if(args.completed_work_id!==undefined){
      workTx(s=>{
        requireActor(actor,'check')
        if(actor!==gate.actor||tools.size||waiters.has(actor))return
        const w=workFor(s,actor,args.completed_work_id)
        if(w.sending||outbox.busy)throw Error('WORK_IN_PROGRESS')
        if((w.resumed&&requireResumeEpoch||args.completed_epoch!==undefined)&&args.completed_epoch!==w.epoch)
          throw Error('STALE_WORK')
        w.finishing=true
      })
    }
    const result=controlTx((s,change)=>{
      requireActor(actor,'check')
      if(actor!==gate.actor)return inactive(actor,owner)
      if(wakeTicket){
        requireActor(actor,'wait')
        if(!multiWait||wakeTicket.epoch!==gate.epoch)throw Error('WAKE_NOT_CURRENT')
      }
      if(tools.size||waiters.has(actor))return {action:'BUSY'}
      if(args.completed_work_id!==undefined)completed=finishWork(s,actor,args)
      if(!s.work&&s.returnRequested){
        change(owner)
        return inactive(actor,owner)
      }
      if(s.freeze)return {action:'FROZEN'}
      const decision=decide({busy:!!s.work,pending:s.pending,ready:gate.ready(actor),queued:s.unread.length})
      if(decision==='HANDOFF') {
        if(basicBusy(key))return {action:'WAIT'}
        // A legacy cyclic reservation must not take effect. Preserve the
        // finished round and the request so its holder can withdraw it.
        const denied=change(s.pending)
        if(denied)return {action:'PAUSED',...denied}
        return inactive(actor,owner)
      }
      if(decision==='RESTORE'||!gate.ready(actor)||args.restore_ack!==undefined){
        const page=gate.check(actor,args.restore_ack)
        if(page.action!=='READY')return page
      }
      if(!s.work&&(changing?.(key)||nativeBacklog?.(key)))return {action:'WAIT'}
      if(canUseContext({actor,key,epoch:gate.epoch})!==true)return {action:'PAUSED'}
      if(s.work) {
        if(s.work.epoch===gate.epoch)return {action:'BUSY'}
        if(s.work.actor!==actor)throw Error('WORK_CONFLICT')
        // A manual or ordinary consumer can submit a new model request. Its
        // outcome cannot be inferred from the previous adapter's refusal.
        if(!supervising(actor)){
          delete s.work.holdReservation
          if(s.work.supervision)s.work.supervision.retryable=false
        }
        s.work.epoch=gate.epoch
        s.work.resumed=true
        selectPolicy(s.work)
        return {...show(s.work,'RESUME',people),...maintenance?.choice(actor)}
      }
      if((!notified&&!wakeTicket)||!s.unread.length)return {action:'WAIT'}
      const input=s.unread.slice(0,batchSize)
      const work={work_id:randomUUID(),input,actor,epoch:gate.epoch,receipts:[],sending:null,attempts:[]}
      selectPolicy(work)
      if(supervising(actor))work.holdReservation=true
      // The speech restriction belongs to this work, even if control is
      // released before the page is completed or the process restarts.
      if(wakeTicket?.home){
        const marked=new Set(s.wakeDirected)
        const all=owner===admin&&key.startsWith('private:')
        work.homeWakeSeqs=input.filter(m=>all||marked.has(m.seq)).map(m=>m.seq)
      }
      const step={...show(work,'PROCESS',people),...maintenance?.choice(actor)}
      function commit(latest){
        latest.unread.splice(0,input.length)
        latest.work=work
        latest.readThroughSeq=input.at(-1).seq
        if(actor!==owner&&wakeTicket?.serviceOrder)(latest.serviceOrder??={})[actor]=wakeTicket.serviceOrder
        if(latest.wakeDirected)latest.wakeDirected=latest.wakeDirected.filter(seq=>seq>latest.readThroughSeq)
        claimed={actor,key,work_id:work.work_id,epoch:work.epoch,
          first:input[0].seq,through:latest.readThroughSeq,seqs:input.map(m=>m.seq)}
        return step
      }
      // Authorization and projection hooks can synchronously accept new input.
      // Leave the outer snapshot untouched. Under the same lock, commit only
      // the projected prefix against the latest inbox, preserving its tail.
      return tx(latest=>{
        if(actor!==gate.actor||(wakeTicket?.epoch??work.epoch)!==gate.epoch)throw Error('WAKE_NOT_CURRENT')
        if(tools.size||waiters.has(actor)||latest.work)return {action:'BUSY'}
        if(latest.freeze)return {action:'FROZEN'}
        if(latest.pending||latest.readThroughSeq!==s.readThroughSeq||
           !isDeepStrictEqual(input,latest.unread.slice(0,input.length)))return {action:'WAIT'}
        if(wakeTicket?.selected?.()===false)return {action:'RESELECT'}
        return commit(latest)
      })
    },{check:true})
    if(claimed){notified=false;onClaim(claimed,wakeTicket?.serviceOrder)}
    if(completed){
      afterComplete(completed)
      if(completed.notice)result.notice=completed.notice
      if(completed.special_result)result.special_result=completed.special_result
    }
    return result
  }
  function wait(actor,{signal,timeoutMs=30000,purpose='messages',minNewMessages=1,quietMs=0,work_id,completed_work_id,...options}={}) {
    if(!['reply','messages'].includes(purpose)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)
      throw Error('BAD_WAIT')
    if(!Number.isSafeInteger(minNewMessages)||minNewMessages<1||
       !Number.isSafeInteger(quietMs)||quietMs<0||quietMs>600000)throw Error('BAD_WAIT')
    if(signal?.aborted)return {reason:'CANCELLED'}
    requireActor(actor,'wait')
    if(waiters.has(actor))return {reason:'ALREADY_WAITING'}
    if(completed_work_id!==undefined){
      if(purpose==='reply')throw Error('REPLY_IS_NOT_COMPLETE')
      const step=check(actor,{...options,completed_work_id})
      if(step.action!=='WAIT')return {reason:step.action==='SUSPEND'||step.action==='STOP'?'CONTROL_CHANGED':step.action}
    }
    let initialCount=0
    const response=controlTx((s,change)=>{
      if(s.freeze)return 'FROZEN'
      if(multiWait&&purpose==='reply'&&gate.actor!==actor)throw Error('STALE_WORK')
      if(gate.actor!==actor)return actor===owner?null:'CONTROL_CHANGED'
      if(tools.size)return 'BUSY'
      initialCount=s.unread.length
      if(purpose==='reply'){
        workFor(s,actor,work_id)
        if(Date.now()-lastInputAt>=replyQuietMs)return initialCount?'AVAILABLE':'QUIET'
        return null
      }
      if(s.work&&gate.ready(actor))return 'BUSY'
      if(!s.work&&s.returnRequested){change(owner);return 'CONTROL_CHANGED'}
      if(s.pending&&!s.work)return change(s.pending)?.reason??'CONTROL_CHANGED'
      if(!gate.ready(actor))return 'RESTORE'
      if(s.unread.length>=minNewMessages&&!quietMs){notified=true;return 'AVAILABLE'}
      return null
    })
    if(response)return {reason:response}
    return new Promise(resolve=>{
      let quiet,firstArrival,available=false
      const cancel=()=>finish('CANCELLED')
      const finish=reason=>{
        if(!waiters.delete(actor))return
        clearTimeout(timer)
        clearTimeout(quiet)
        signal?.removeEventListener('abort',cancel)
        if(reason==='AVAILABLE'&&purpose==='messages')notified=true
        resolve({reason})
      }
      const timer=setTimeout(()=>finish(available?'AVAILABLE':'TIMEOUT'),timeoutMs)
      function arrive(count) {
        if(purpose!=='reply'&&count<minNewMessages)return
        available=count>0
        if(available)firstArrival??=Date.now()
        const quietWindow=purpose==='reply'?replyQuietMs:quietMs
        if(!quietWindow){finish('AVAILABLE');return}
        const cap=key.startsWith('group:')&&firstArrival?firstArrival+6000:Infinity
        const deadline=Math.min(lastInputAt+quietWindow,cap)
        clearTimeout(quiet)
        quiet=setTimeout(()=>finish(available?'AVAILABLE':'QUIET'),Math.max(0,deadline-Date.now()))
      }
      waiters.set(actor,{finish,purpose,arrive})
      signal?.addEventListener('abort',cancel,{once:true})
      if(signal?.aborted)cancel()
      else if(gate.actor===actor)arrive(initialCount)
    })
  }
  function interrupted(workId){
    return tx(s=>{
      const w=s.work
      if(gate.actor!==owner||s.processor!=='INTERRUPTED'||s.freeze||s.pending||s.returnRequested||
        s.control||s.groupSettlement||Object.keys(s.incomingDelegates??{}).length||
        tools.size||outbox.busy||waiters.size||w&&(w.actor!==owner||
        w.sending||w.finishing||w.receipts.length||w.attempts.length))return null
      const id=w?.work_id??'idle:'+gate.epoch,count=w?.input.length??0
      if(workId===undefined)return {id,count}
      if(id!==workId)throw Error('STALE_WORK')
      if(w){
        const {seq,total}=store.position(),first=w.input[0]?.seq
        const queue=[...w.input,...s.unread]
        if(total!==s.completed||!Number.isSafeInteger(first)||first<=seq||
          w.input.at(-1).seq!==s.readThroughSeq||queue.at(-1).seq!==s.last||
          queue.some((m,i)=>i>0&&m.seq<=queue[i-1].seq))throw Error('HOST_WORK_CONFLICT')
        // Requeue original IDs and sequence numbers. Do not commit a reply,
        // recreate transport attempts, or release data held across a reconnect.
        s.unread=queue
        s.readThroughSeq=first-1
        s.work=null
        s.wakeDirected=[...new Set([...(w.homeWakeSeqs??[]),...(s.wakeDirected??[])])].sort((a,b)=>a-b)
      }
      delete s.processor
      if(s.notices){
        s.notices=s.notices.filter(([code,actor])=>actor!==owner||!['INTERRUPTED','RESTORE_INTERRUPTED'].includes(code))
        if(!s.notices.length)delete s.notices
      }
      return count
    })
  }
  // Advancing only the generation fences the old consumer. Ownership,
  // reservations, the current input and any receipt stay intact.
  function recover(actor,epoch) {
    const change=tx(s=>{
      requireActor(actor,'check')
      if(gate.actor!==actor||gate.epoch!==epoch)throw Error('STALE_HANDOFF')
      if(s.freeze||tools.size||outbox.busy||waiters.size)throw Error('WORK_IN_PROGRESS')
      gate.begin(actor,actor===owner?'restart':'take')
      return {key,actor,epoch:gate.epoch,recovery:true}
    })
    notified=false
    onChange(change,false)
    return change
  }
  function freeze() {
    tx(s=>{
      revision++
      s.freeze=true
      review=undefined
      // The driver may have already stopped or the host may have reopened.
      // Only the unfinished supervised claim retains its reservation.
      if(!s.work?.holdReservation)clearPending(s)
    })
    notified=false
    for(const waiter of [...waiters.values()])waiter.finish('FROZEN')
  }
  function resume(){tx(s=>{s.freeze=false;review=undefined})}
  function canRollback(){
    return tx(s=>s.freeze&&!s.gap&&!s.work&&!s.pending&&!s.incomingDelegates&&!s.unread.length&&
      !tools.size&&!outbox.busy&&!waiters.size&&gate.actor===owner)
  }
  function close(){
    closed=true
    wake('CLOSED')
  }
  function dispatch(actor,args,opts) {
    requireActor(actor,opts.operation)
    if(tools.size||waiters.has(actor))throw Error('WORK_IN_PROGRESS')
    return outbox.dispatch(actor,args,{...opts,supervised:supervising(actor)})
  }
  function roster(previous,next){
    if(!ids.delete(previous))throw Error('STALE_BINDING')
    ids.add(assertSid(next))
    if(admin===previous)admin=next
  }
  return Object.freeze({key,owner,roster,observeBasic,writeBasicSpecial,basicBoundary,supplement:cycle.supplement,freeze,resume,recover,interrupted,modelStep,readSpecial,readRecent,canRollback,dispatch,reconcile:outbox.reconcile,check,wait,beginTool,takeover,withdraw,cancelDeparted,release,returnToOwner,ingest,handoffBasic,inbound,status,reviewBinding,controlLink,close,
      current:()=>!closed&&gate.current(),inFlight:()=>outbox.busy,
      canRestoreOwner:()=>permitted(owner,'check')&&permitted(owner,'restore'),
      synchronize:cycle.synchronize,syncDue:cycle.due,resetSync:cycle.resetSync,permitsLegacy:()=>false})
}
