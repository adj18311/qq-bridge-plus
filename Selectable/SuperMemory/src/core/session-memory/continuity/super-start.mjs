// All entry points are host-only. A chat may neither activate SuperMemory nor
// nominate a predecessor, recipient, filesystem location or policy.
import {insideInstallation} from '../roots.mjs'
import {join} from 'node:path'
import {assertQQ,assertSid,identity} from '../config.mjs'
import {cell} from '../state.mjs'
import {superCheckpoint} from '../store.mjs'
import {project,acquireResident} from '../resident/lease.mjs'
import {checkDirectory,ensureDirectory,superRoot,discover} from './super-files.mjs'
import {openBootQueue,openSeatChanges,withinBoot} from './boot-queue.mjs'
import {readDonor} from './super-inherit.mjs'
import {prepareSession} from './super-transition.mjs'

const sessions=new WeakSet()
const ensure=(ok,code='BAD_START')=>{if(!ok)throw Error('SUPER_'+code)}
const delay=(ms,_value,{signal,wake}={})=>new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(signal.reason)
  const timer=setTimeout(done,ms)
  const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(signal.reason)}
  function done(){clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve()}
  wake?.(done)
  signal?.addEventListener('abort',abort,{once:true})
})
export const enabled=options=>options?.superMemory?.enabled===true
export function projectRoot(options){
  if(!enabled(options))return options.root
  const path=options.superMemory.project??project
  ensure(insideInstallation(path,'project'),'UNSAFE_PROJECT')
  return join(checkDirectory(path),'SuperMemory')
}
export function requirePreparation(prepared,options){
  if(enabled(options)){
    ensure(sessions.has(prepared)&&prepared.root===options.root,'PREFLIGHT_REQUIRED')
    sessions.delete(prepared)
    return prepared
  }
  ensure(prepared===undefined)
}

// Capture the old verified registry BEFORE ensure() can create a new seat.
// An explicit (possibly empty) host snapshot takes precedence. Later additions
// cannot inherit merely because an earlier launch once saw that QQ number.
export function beforeEnsure(options,bridge,keys){
  if(!enabled(options))return
  const {previous}=options.superMemory
  const records=previous??Object.fromEntries(keys.map(k=>[k,bridge.session(k)]).filter(([,v])=>v!=null))
  ensure(records&&Object.getPrototypeOf(records)===Object.prototype)
  const pairs=Object.entries(records)
  ensure(pairs.every(([key,id])=>keys.includes(key)&&assertSid(id))&&new Set(Object.values(records)).size===pairs.length)
  return Object.fromEntries(pairs)
}

function launch(slot,key,rejoining=false){
  const sync=cell(slot.store,'SYNC.json',null)
  // A previously activated, controlled seat has no owner-side bootstrap
  // left to acknowledge. Its saved controller must still pass the fresh
  // handoff/restore barrier, just as on a non-parked restart.
  const initial=slot.waiting()||sync.read()?.initial===true
  const saved=!initial&&slot.mode==='RESTART'?cell(slot.store,'HANDOFF.json',null).read():null
  const controller=saved?.mode==='take'?assertSid(saved.actor):null
  let pending=initial||rejoining&&!controller
  let running
  function status(){
    return {mode:slot.mode,paused:slot.paused,ready:!pending}
  }
  async function complete(actor,host,valid){
    if(!pending)return true
    if(running)return running
    const available=()=>{
      const s=host.status(key)
      return !slot.paused&&valid()&&s.ready&&s.actor===actor&&!s.busy&&!s.frozen&&!s.pending
    }
    if(!available())return false
    running=(async()=>{
      slot.confirm(actor)
      const outcome=await host.retry(key)
      if(!available()||outcome?.pending!==0||sync.read()?.initial||host.contextPending(key))return false
      // If every source was empty/denied, no cross-chat grant exists.
      // Keep the ordinary consumer's own revision checks. Do not turn an
      // unrelated first persona edit into a revocation of an empty cache.
      if(outcome.delivered===0&&!host.context(key).length)host.resetContext(key)
      pending=false
      return true
    })()
    try{return await running}finally{running=undefined}
  }
  return {slot,status,complete,controller}
}

export async function prepareProject(options,bridge,expected,before){
  if(!enabled(options))return
  const config=options.superMemory,bot=assertQQ(options.botQQ),admin=assertQQ(bridge.ownerQQ)
  ensure(new Set(expected.values()).size===expected.size,'DUPLICATE_BINDING')
  const root=superRoot(config.project??project)
  ensure(options.root===root)
  const grace=config.startupGraceMs??500
  ensure(Number.isSafeInteger(grace)&&grace>=0&&grace<=60000,'BAD_STARTUP_GRACE')
  const workers=openBootQueue(config.concurrency),changes=openSeatChanges()
  const lifetime=new AbortController(),background=new Set(),waiting=new Map(),waitingIdle=new Map()
  const rootLock=ensureDirectory(join(ensureDirectory(join(root,'.control')),'.registry-'+bot))
  const registry=superCheckpoint(rootLock,bot),lock=acquireResident(rootLock)
  const slots=new Map(),issues=new Map(),owner='private:'+admin
  let onPublished
  function changed(key){
    if(!closed)onPublished?.(key)
  }
  function subscribe(listener){
    ensure(!closed&&!onPublished&&typeof listener==='function')
    // The resident scans every seat once after subscribing. Only later
    // publications need to request a second pass.
    onPublished=listener
  }
  let writerSettings=options.settings,replacementTail=options.consoleSettings?.replacementTail
  let closed=false
  const current=k=>!closed&&bridge.allowed(k)===true&&bridge.session(k)===expected.get(k)
  function close(){
    if(closed)return
    closed=true
    onPublished=undefined
    lifetime.abort()
    workers.close()
    changes.close()
    for(const {slot} of slots.values())slot.close()
  }
  const requireSlot=key=>{const item=slots.get(key);ensure(item,'UNKNOWN_CHAT');return item}
  function status(key){
    const item=slots.get(key)
    // A restart can observe the persisted review marker before the new seat
    // publication callback runs. Preserve that per-seat quarantine instead of
    // converting a short publication gap into a host-wide initialization
    // failure. Unknown keys still retain the original strict error.
    if(!item&&issues.has(key))return {mode:'NEW',paused:issues.get(key),ready:false}
    const row=requireSlot(key).status()
    if(issues.has(key))return {...row,ready:false,paused:issues.get(key)}
    if(row.paused==='INITIALIZING'&&waitingIdle.has(key))
      return {...row,ready:false,paused:'NOT_IDLE',retrying:true}
    return row
  }
  function reportFault(key,code){
    if(closed)return
    try{Promise.resolve(bridge.onFault({key,code:'SUPER_'+code})).catch(()=>{})}
    catch{/* Diagnostic failures must not affect the other sessions. */}
  }
  function quarantine(key,code){
    ensure(expected.has(key),'UNKNOWN_CHAT')
    if(!closed&&!issues.has(key)){
      issues.set(key,code)
      reportFault(key,code)
    }
  }
  function observe(key,job){
    background.add(job)
    job.then(()=>background.delete(job),()=>{
      background.delete(job)
      reportFault(key,'INITIALIZATION_FAILED')
    })
    return job
  }
  const drain=async()=>{while(background.size)await Promise.allSettled([...background])}
  async function publish(key,slot,previous,stillCurrent,former,recovery){
    const prior=requireSlot(key)
    ensure(stillCurrent(),'STALE')
    if(slot.paused){
      slots.set(key,launch(slot,key))
      reportFault(key,slot.paused)
      return
    }
    const next=expected.get(key)
    const event={key,previous,next,store:slot.store,old:former??prior.slot.store,
      index:options.keys.indexOf(key),signal:lifetime.signal,fromHolding:!!former,...(recovery?{recovery}:{})}
    const replacement=launch(slot,key,true)
    try{
      const apply=await changes.stage(event,()=>stillCurrent()&&[prior,replacement].includes(slots.get(key)))
      // Copy before exposure. Keep the original queue and marker until the
      // new route is installed. A crash replays the same QQ identities.
      slot.settle(()=>{
        slots.set(key,replacement)
        apply()
      })
    }catch(error){
      if(stillCurrent())slots.set(key,launch({...prior.slot,paused:'ATTACH_FAILED'},key))
      throw error
    }
  }
  async function inspectSeat(key,sid,current,parent,manual=false){
    // Interrupted turns need two identical idle snapshots. No probe can
    // interrupt a running or queued Desktop job, even via the console.
    for(let attempt=0;;attempt++){
      try{
        let result
        await workers.run(()=>withinBoot(config.desktopTimeoutMs,parent,async signal=>{
          result=await config.prepareSeat({key,sid,signal,current,recover:manual})
          ensure(current()&&!signal.aborted,'STALE')
        }),parent===lifetime.signal?undefined:parent)
        return result
      }catch(error){
        if(!manual||attempt||!error.retryWhenIdle)throw error
        await delay(150,undefined,{signal:parent})
      }
    }
  }
  // Retry the read-only seat check only. Never repeat a history request,
  // a session swap, a model turn or a send on the strength of a timeout.
  const preflight=(key,sid,valid,parent=lifetime.signal,probe={})=>config.prepareSeat?async()=>{
    const startup=parent===lifetime.signal
    const transport=['DESKTOP_TIMEOUT','SUPER_DESKTOP_TIMEOUT','DESKTOP_RPC_FAILED','DESKTOP_UNAVAILABLE','DESKTOP_FAILED']
    let sawBusy=false
    try{
      for(let attempt=0;;attempt++){
        ensure(!parent.aborted&&valid()&&!issues.has(key),'STALE')
        const ticket=probe.ticket
        try{
          const result=await inspectSeat(key,sid,valid,parent,!!ticket)
          if(probe.ticket!==ticket)continue // requested while an ordinary check was in flight
          if(ticket)probe.recovery=result
          return
        }catch(error){
          if(!startup||parent.aborted||!valid()||issues.has(key))throw error
          const transient=transport.includes(error?.message)
          if(!transient&&error?.message!=='NOT_IDLE')throw error
          // DSH can still be auto-resuming when all fast probes finish.
          // Keep the same lease, parked inbox and publication promise. Sleep
          // outside the worker pool, and never loosen a failed validation.
          if(error?.message==='NOT_IDLE')sawBusy=error.retryWhenIdle===true
          if(attempt>=2){
            const timedOut=error?.message==='DESKTOP_TIMEOUT'||error?.message==='SUPER_DESKTOP_TIMEOUT'
            // Try a briefly unavailable transport again, while preserving
            // the earlier bound for a stalled selection or snapshot.
            if(!sawBusy&&(!transient||timedOut||attempt>=4))throw error
            if(sawBusy)waitingIdle.set(key,probe)
          }
          if(ticket){
            probe.ticket=undefined
            ticket.resolve({key,ok:false,reason:'DESKTOP_RECOVERING',rounds:0})
          }
          if(probe.ticket)continue
          if(attempt<=2){
            const reason=attempt===2?'DESKTOP_RECOVERING':'PREFLIGHT_RETRY'
            try{options.onConsoleEvent?.({type:'processor',session:key,result:'partial',reason})}catch{}
          }
          const ms=[150,300,1000,2000,4000,8000][attempt]??15000
          await delay(ms,undefined,{signal:parent,wake:done=>{probe.wake=done}})
          probe.wake=undefined
        }
      }
    }finally{if(startup)waitingIdle.delete(key)}
  }:undefined
  const recoverable=new Set(['NOT_IDLE','DESKTOP_TIMEOUT','DESKTOP_UNAVAILABLE',
    'MODEL_MISMATCH','MODEL_SELECTION_UNCONFIRMED','DESKTOP_BINDING'])
  let recovering
  async function retryPaused(key){
    const sid=expected.get(key),prior=requireSlot(key)
    const valid=()=>current(owner)&&current(key)&&expected.get(key)===sid&&!issues.has(key)
    const check=()=>ensure(valid()&&requireSlot(key)===prior,'STALE')
    const row=status(key)
    if(!row.paused||row.paused==='INITIALIZING')return
    const retryHistory=config.retryManagedHistory===true&&['HISTORY_UNAVAILABLE','HISTORY_TIMEOUT'].includes(row.paused)
    if((!recoverable.has(row.paused)&&!retryHistory)||issues.has(key)||!config.prepareSeat)
      return {key,ok:false,reason:row.paused,rounds:0}
    if(row.retrying){
      // Reuse the single startup writer and its parked inbox. Wake its
      // backoff now, without opening a competing session or cancelling it.
      const probe=waitingIdle.get(key)
      probe.ticket??=Promise.withResolvers()
      probe.wake?.()
      return probe.ticket.promise
    }
    try{
      check()
      let recovery
      const verify=async()=>{
        recovery=await inspectSeat(key,sid,valid,lifetime.signal,true)
        check()
      }
      const slot=await prior.slot.retry(verify,{retryHistory,readSignal:lifetime.signal,
        readRun:read=>workers.run(read,lifetime.signal)})
      check()
      await publish(key,slot,sid,valid,undefined,recovery)
      changed(key)
      return {key,ok:true,rounds:recovery?.history?.length??0,skipped:recovery?.skipped===true}
    }catch(error){
      const reason=String(error.message??'').replace(/^SUPER_/,'')
      return {key,ok:false,reason:recoverable.has(reason)||reason.startsWith('HISTORY_')?reason:'VERIFY_FAILED',rounds:0}
    }
  }
  const interruptedReasons=new Set(['MODEL_REVIEW_REQUIRED','MODEL_FAILED','MODEL_TIMEOUT','BAD_DECISION',
    'CONTEXT_INVALIDATED','CONTEXT_CLEAR_REQUIRED','RESTORE_REQUIRED','WAIT_FAILED','TOOL_FAILED','PROCESSOR_FAILED',
    'MODEL_RETRY_EXHAUSTED'])
  function interruptedSeat(key){
    const currentSlot=slots.get(key)
    return !!currentSlot&&!currentSlot.slot.paused&&interruptedReasons.has(issues.get(key))&&
      typeof config.prepareSeat==='function'
  }
  async function resumeInterrupted(key,prepare,commit){
    const sid=expected.get(key),prior=requireSlot(key),reason=issues.get(key)
    const valid=()=>current(owner)&&current(key)&&slots.get(key)===prior&&
      issues.get(key)===reason&&interruptedSeat(key)
    ensure(valid(),'STALE')
    const recovery=await inspectSeat(key,sid,valid,lifetime.signal,true)
    await prepare()
    ensure(valid(),'STALE')
    const store=prior.slot.store
    const apply=await changes.stage({key,previous:sid,next:sid,store,old:store,index:options.keys.indexOf(key),
      signal:lifetime.signal,recovery,operatorRecovery:true},valid)
    ensure(valid(),'STALE')
    const requeued=commit()
    apply()
    issues.delete(key)
    changed(key)
    return {requeued,rounds:recovery?.history?.length??0}
  }
  function recoverPaused(){
    if(recovering)return recovering
    const jobs=[...expected.keys()].filter(k=>status(k).paused&&status(k).paused!=='INITIALIZING')
    recovering=Promise.all(jobs.map(retryPaused)).then(rows=>rows.filter(Boolean))
      .finally(()=>{recovering=undefined})
    background.add(recovering)
    recovering.then(jobDone,jobDone)
    const job=recovering
    function jobDone(){background.delete(job)}
    return recovering
  }
  async function replace(key,previous,next,commit,deadline){
    const signal=AbortSignal.any([lifetime.signal,deadline])
    const prior=requireSlot(key),old=prior.slot.store,index=options.keys.indexOf(key)
    ensure(current(owner)&&current(key)&&status(key).ready&&expected.get(key)===previous&&
      ![...expected.values()].includes(assertSid(next)),'STALE')
    const [kind,qq]=key.split(':'),binding={kind,qq,sid:next}
    const route=discover(root,binding,bot,previous)
    ensure(route.mode==='REPLACE'||route.mode==='CONFLICT','INVALID_SUCCESSOR')
    if(route.mode==='REPLACE')readDonor(root,{kind,qq,sid:previous},bot,writerSettings)
    // Commit is synchronous and performed only by the authenticated bridge.
    // The previous writer remains leased up to this exact boundary.
    const rotated=commit()
    expected.set(key,next)
    const valid=()=>current(owner)&&current(key)&&expected.get(key)===next
    ensure(valid(),'STALE')
    prior.slot.close()
    let parked=false
    function attach(held){
      ensure(!parked&&valid(),'STALE')
      parked=true
      slots.set(key,launch(held,key))
      changes.hold({key,previous,next,index,old,store:held.store,holding:true})
      config.onBound?.({key,previous,next,index})
      if(!rotated)quarantine(key,'CREDENTIALS')
    }
    const job=prepareSession({root,binding,bot,admin,settings:writerSettings,replacementTail,onConsoleEvent:options.onConsoleEvent,previous,
      guide:config.guide,timeoutMs:config.timeoutMs,current:valid,signal,
      run:fn=>workers.run(()=>{signal.throwIfAborted();ensure(rotated,'CREDENTIALS');return fn()},signal),
      onWait:park=>{if(!parked)attach(park())},prepare:preflight(key,next,valid,signal)})
    try{
      const slot=await job
      if(closed){slot.close();throw Error('SUPER_CLOSED')}
      if(!parked&&slot.paused)attach(slot)
      if(signal.aborted){quarantine(key,'REPLACEMENT_TIMEOUT');throw signal.reason}
      ensure(parked,'MISSING_SLOT')
      await publish(key,slot,previous,valid,old)
    }catch(e){
      if(!closed)quarantine(key,'ATTACH_FAILED')
      throw e
    }
  }
  async function notify(){
    const allowed=()=>current(owner)&&bridge.allowed(owner)===true&&
      (!bridge.isAdminPrivate||bridge.isAdminPrivate(owner)===true)
    if(!allowed()||bridge.active()!==true||bridge.toolEnabled('qq_send_message')!==true)return
    for(const [key,{slot}] of slots){
      if(slot.paused!=='CONFLICT'||!current(key))continue
      await slot.notify(async(draft,alive)=>{
        const ok=()=>alive()&&allowed()&&current(key)&&bridge.active()===true&&
          bridge.toolEnabled('qq_send_message')===true&&draft.key===owner
        if(!ok())return false
        const result=await bridge.send({...draft,sourceKey:owner},ok)
        if(result?.status==='failed')return false
        return result?.status==='sent'&&/^-?[1-9]\d*$/.test(String(result.messageId))?true:null
      })
    }
  }
  try{
    const marker=registry.read()
    ensure(!marker||marker.first===true||marker.done===true,'BAD_REGISTRY')
    const original=marker?.done?{}:marker?.previous??before
    if(!marker)registry.write({first:true,previous:original})
    const work=[]
    for(const [key,sid] of expected){
      const [kind,qq]=key.split(':'),binding={sid,kind,qq}
      const currentBinding=()=>current(owner)&&current(key)&&expected.get(key)===sid
      ensure(currentBinding(),'STALE')
      const previous=original[key]
      if(previous)ensure([...expected].every(([k,s])=>k===key||s!==previous),'BAD_REGISTRY')
      const probe={}
      const job=prepareSession({root,binding,bot,admin,settings:writerSettings,replacementTail,onConsoleEvent:options.onConsoleEvent,
        guide:config.guide,previous,timeoutMs:config.timeoutMs,current:currentBinding,signal:lifetime.signal,
        run:workers.run,onWait:park=>waiting.set(key,park),
        prepare:preflight(key,sid,currentBinding,lifetime.signal,probe)}).then(async slot=>{
        waiting.delete(key)
        if(closed){slot.close();return}
        if(slots.has(key)){
          try{
            await publish(key,slot,sid,currentBinding,undefined,probe.recovery)
            if(probe.ticket&&!slot.paused)probe.ticket.resolve({key,ok:true,
              rounds:probe.recovery?.history?.length??0,skipped:probe.recovery?.skipped===true})
          }finally{changed(key)}
          return
        }
        slots.set(key,launch(slot,key))
        changed(key)
        if(slot.paused)reportFault(key,slot.paused)
      }).finally(()=>{
        probe.ticket?.resolve({key,ok:false,reason:'VERIFY_FAILED',rounds:0})
      })
      work.push(observe(key,job))
    }
    let timer
    try{
      await Promise.race([Promise.all(work),new Promise(resolve=>{timer=setTimeout(resolve,grace)})])
      for(const [key,park] of waiting)if(!slots.has(key))slots.set(key,launch(park(),key))
      ensure(slots.size===expected.size,'MISSING_SLOT')
    }finally{clearTimeout(timer)}
    ensure([...expected.keys()].every(current),'STALE')
    if(!marker?.done)registry.write({done:true})
    const prepared={
      updateSettings(settings,tail){writerSettings=settings;replacementTail=tail},
      root,close,drain,replace,recoverPaused,interruptedSeat,resumeInterrupted,quarantine,subscribe,register:changes.register,connect:changes.connect,public:Object.freeze({status,notify}),
      store(binding){
        const {slot}=requireSlot(binding.key)
        ensure(slot.store.key===identity(binding)&&slot.store.superBot===bot,'STALE')
        return slot.store
      },
      allowed(actor,key,operation){
        const a=status(actor),b=status(key)
        // Both seats may still be publishing in either order. Install only
        // the exact persisted handoff. This does not authorize a new claim,
        // a read, an inference, or a send on behalf of a pending controller.
        if(operation==='restore'&&b.ready&&!b.paused&&actor!==key&&
          requireSlot(key).controller===expected.get(actor))return true
        if(a.paused||b.paused)return actor===key&&operation==='restore'
        if(!a.ready||!b.ready)return actor===key&&['restore','check','wait','context','persona','specialRead'].includes(operation)
        return true
      },
      complete:(key,actor,host,valid)=>requireSlot(key).complete(actor,host,valid)
    }
    sessions.add(prepared)
    return Object.freeze(prepared)
  }catch(e){close();throw e}
  finally{lock.release()}
}
