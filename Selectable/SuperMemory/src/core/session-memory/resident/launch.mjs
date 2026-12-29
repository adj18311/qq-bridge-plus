// The regular bridge imports no model implementation. Its process-local plan
// supplies a trusted adapter and no user-controlled configuration can install it.
import {randomUUID} from 'node:crypto'
import {lifecycleAccess,openReplacement} from '../continuity/replacement.mjs'
import { installProjectMemory,startProjectMemory } from '../project.mjs'
import { projectRoot } from '../continuity/super-start.mjs'
import { acquireResident,residentRoot } from './lease.mjs'
import { createSnowHistory,watchGaps } from './snow-history.mjs'

const check=(ok,code='BAD_RESIDENT')=>{if(!ok)throw Error(code)}
const required=['qq_check_takeover','qq_wait_for_messages']
export function installResident(options,processing){
  const plan=createResidentPlan(options,processing)
  if(plan)installProjectMemory(plan)
  return plan!==null
}
export function createResidentPlan(options,{provider,pollMs=1000,supervision={},onState=()=>{},onReady}={}){
  if(options?.enabled!==true)return null
  check(typeof provider==='function'&&Number.isSafeInteger(pollMs)&&pollMs>=25&&pollMs<=60000&&
    typeof onState==='function'&&(!onReady||typeof onReady==='function')&&
    Array.isArray(options.keys)&&options.keys.length>0&&typeof options.allow==='function')
  const keys=Object.freeze([...options.keys]),plan=Object.freeze({...options,keys,requireDiscardProof:true})
  return Object.freeze({...plan,async openResident(bridge,credential){
    check(typeof credential==='function')
    const root=residentRoot(projectRoot(plan)),lease=acquireResident(root)
    let runtime,host,closed=false,paused=false,phase='OPENING',issue,slots=[],timer,cleanup,gaps
    const expected=new Map(),actors=new Map(),suspended=new Set(),processorCodes=new Map()
    let replacement
    const live=()=>!closed&&!paused&&!issue&&lease.owned()&&bridge.active()===true
    const allowed=key=>bridge.allowed(key)===true&&bridge.session(key)===expected.get(key)
    // Membership is transient. Keep session IDs and stores bound to the
    // configured roster, and park only the departed bot's affected seats.
    const reachable=key=>bridge.reachable?.(key)!==false
    let releasedRoster
    function setProcessor(key,code){
      const prior=processorCodes.get(key)
      if(prior===code)return
      processorCodes.set(key,code)
      try{plan.onConsoleEvent?.({type:'processor',session:key,
        result:code==='AVAILABLE'?'ok':'paused',...(code==='AVAILABLE'?{}:{reason:code})})}catch{}
    }
    // A dashboard read must not consume recovery.audit() notifications or
    // return work identifiers. The driver is authoritative for live state.
    function processorStatus(key){
      if(!expected.has(key))return {key,code:'UNKNOWN_CHAT',phase:'UNAVAILABLE'}
      if(closed)return {key,code:'CLOSED',phase:'STOPPED'}
      if(!reachable(key))return {key,code:'GROUP_UNAVAILABLE',phase:'SUSPENDED'}
      const driver=slots.find(s=>s.auth.key===key)?.driver.state()
      const hold=runtime.superMemory?.status(key).paused
      const last=processorCodes.get(key)
      let code=hold
      if(!code){
        if(issue)code=last&&last!=='AVAILABLE'?last:'REVIEW'
        else if(paused)code='PAUSED'
        else if(suspended.has(key))code='INITIALIZING'
        else if(phase==='OPENING')code='INITIALIZING'
        else if(phase!=='RUNNING')code=phase
        else if(last&&last!=='AVAILABLE')code=last
        else code=driver&&driver.phase!=='STOPPED'?'AVAILABLE':'PROCESSOR_FAILED'
      }
      return {key,code,phase:driver?.phase??(code==='INITIALIZING'?'STARTING':'STOPPED')}
    }
    const state=()=>({phase,running:slots.filter(({driver})=>driver.state().phase!=='STOPPED').length,
      ...(issue?{reason:issue}:{})})
    function change(name){
      if(phase===name)return
      phase=name
      try{onState(state())}catch{/* observers cannot hold the writer open */}
    }
    function stop(){
      const old=slots
      for(const {driver} of old)driver.stop()
      return Promise.allSettled(old.map(s=>s.driver.done)).then(()=>{if(slots===old)slots=[]})
    }
    function block(code){
      issue??=code
      change('REVIEW')
      return stop()
    }
    function binding(){
      if(!lease.owned())return 'RESIDENT_LEASE_LOST'
      if(keys.some(key=>!allowed(key)))return 'STALE_BINDING'
    }
    function validToken({key,token}){
      if(typeof token!=='string'||!token)return false
      try{return bridge.authenticate(key,token)===true}
      catch(error){if(!runtime.superMemory)throw error;return false}
    }
    function readCredential(key){
      try{return {key,token:credential(key)}}
      catch(error){if(!runtime.superMemory)throw error;return {key}}
    }
    function addActor(key){
      const session=expected.get(key)
      const takeover=args=>{
        const slot=slots.find(s=>s.auth.key===key)
        check(slot&&phase==='RUNNING'&&live()&&!binding()&&validToken(slot.auth)&&expected.get(key)===session,'FORBIDDEN')
        return runtime.invoke(slot.auth,'qq_takeover',args)
      }
      const p=provider(key,{session,runtime:host,takeover,admin:key==='private:'+bridge.ownerQQ})
      check(p&&typeof p.restore==='function'&&typeof p.decide==='function','BAD_PROVIDER')
      actors.set(key,p)
    }
    function isolatable(key){
      const id=expected.get(key),seat=runtime.status(key)
      return seat.actor===id&&!seat.pending&&keys.every(k=>{
        if(k===key)return true
        const state=runtime.status(k)
        return state.actor!==id&&state.pending!==id
      })
    }
    const recoveryTickets=new Map(),runningRecovery=new Set()
    function recoveryCandidate(key){
      if(!live()||binding()||!expected.has(key)||slots.some(s=>s.auth.key===key)||
        !validToken(readCredential(key))||!isolatable(key))return null
      return runtime[lifecycleAccess]?.interrupted(key)??null
    }
    function interruptedRecovery(key){
      if(runningRecovery.has(key))return null
      const candidate=recoveryCandidate(key)
      if(!candidate){recoveryTickets.delete(key);return null}
      if(recoveryTickets.get(key)?.id!==candidate.id)
        recoveryTickets.set(key,{id:candidate.id,version:randomUUID()})
      return {count:candidate.count,version:recoveryTickets.get(key).version}
    }
    async function resumeInterrupted(key,version){
      if(runningRecovery.has(key))throw Error('BUSY')
      const ticket=recoveryTickets.get(key)
      const valid=()=>live()&&!binding()&&expected.has(key)&&isolatable(key)&&
        !slots.some(s=>s.auth.key===key)&&validToken(readCredential(key))
      check(ticket?.version===version&&recoveryCandidate(key)?.id===ticket.id,'STALE_WORK')
      runningRecovery.add(key)
      recoveryTickets.delete(key)
      actors.delete(key)
      try{
        const result=await runtime[lifecycleAccess].resumeInterrupted(key,ticket.id,valid)
        await refresh()
        return result
      }finally{runningRecovery.delete(key)}
    }
    function quarantine(key,code){
      const lifecycle=runtime?.[lifecycleAccess]
      if(!lifecycle||typeof lifecycle.quarantine!=='function')return false
      try{lifecycle.quarantine(key,code);return true}catch{return false}
    }
    function isolate(key,code){
      if(!runtime?.superMemory||closed||!isolatable(key))return false
      if(!quarantine(key,code))return false
      setProcessor(key,code)
      actors.delete(key)
      const old=slots.find(s=>s.auth.key===key)
      if(old)slots=slots.filter(s=>s!==old)
      try{onState(state())}catch{}
      return true
    }
    async function advance(){
      if(closed||issue)return
      const stale=binding()
      if(stale)return block(stale)
      let available=keys.filter(reachable)
      const roster=available.join(',')
      const returning=keys.filter(k=>bridge.returning?.(k))
      if(available.length===keys.length)releasedRoster=undefined
      else if(releasedRoster!==roster||returning.length){
        try{
          runtime.releaseDeparted(available)
          // A return deferred by an active claim throws before this point.
          // Re-enable rejoined groups only after their old links are gone.
          for(const key of returning)bridge.confirmReturn?.(key)
          if(returning.length)available=keys.filter(reachable)
          releasedRoster=available.join(',')
        }catch(error){
          // A tool may still be draining. Its original claim retains the
          // return request. Retry the release on the next poll, never replay.
          if(error?.message!=='HOST_WORK_CONFLICT')throw error
        }
      }
      if(paused||!live()){
        await stop()
        if(!closed&&!issue)change(paused?'PAUSED':'WAIT_LOGIN')
        return
      }
      // A single ambiguous QQ binding must not disable other agents, even
      // when the paused target has no credential. Reports have a fixed body
      // and recipient and run separately from the paused model.
      if(runtime.superMemory)await runtime.superMemory.notify()
      if(!live()||binding())return
      const candidates=available.filter(k=>!suspended.has(k)&&!runtime.superMemory?.status(k).paused).map(readCredential)
      if(!candidates.length){await stop();if(!closed&&!issue)change('WAIT_ADMIN');return}
      if(!required.every(k=>bridge.toolEnabled(k)===true)){
        await stop()
        if(!closed&&!issue)change(runtime.superMemory?'WAIT_TOOLS':'WAIT_CREDENTIALS')
        return
      }
      let access=candidates
      if(runtime.superMemory){
        access=candidates.filter(candidate=>{
          if(validToken(candidate))return true
          setProcessor(candidate.key,'WAIT_CREDENTIALS')
          return false
        })
      }
      else if(!candidates.every(validToken)){
        await stop()
        if(!closed&&!issue)change('WAIT_CREDENTIALS')
        return
      }
      if(!access.length){
        await stop()
        if(!closed&&!issue)change('WAIT_CREDENTIALS')
        return
      }
      if(runtime.superMemory){
        const old=slots.filter(s=>!access.some(a=>a.key===s.auth.key&&a.token===s.auth.token))
        for(const s of old)s.driver.stop()
        if(old.length){
          await Promise.allSettled(old.map(s=>s.driver.done))
          slots=slots.filter(s=>!old.includes(s))
        }
        if(slots.length===access.length||!live())return
        for(const {key} of access)if(!actors.has(key)){
          try{addActor(key)}
          catch(error){
            if(!isolate(key,'PROVIDER_FAILED'))throw error
          }
        }
        access=access.filter(({key})=>actors.has(key)&&!runtime.superMemory.status(key).paused)
      }else{
        if(slots.length&&slots.some((s,i)=>s.auth.token!==access[i].token))await stop()
        if(slots.length||!live())return
      }
      const sessions=runtime.audit().sessions
      if(sessions.some(s=>s.frozen))return block('FROZEN')
      const starting=sessions.filter(s=>access.some(a=>expected.get(a.key)===s.actor)&&
        !slots.some(v=>expected.get(v.auth.key)===s.actor))
      const uncertain=starting.filter(s=>s.work?.confirmed||s.work?.pendingAttempt)
      if(uncertain.length){
        // A previous run can have stopped after submission but before the
        // receipt. A standalone owner can be parked without retrying it or
        // interrupting other seats. Shared control still requires review.
        if(!runtime.superMemory||!uncertain.every(s=>isolatable(s.key)))return block('RECONCILE')
        if(!uncertain.every(s=>quarantine(s.key,'RECONCILE')))return block('HOST_FAILED')
        return advance()
      }
      // A model or provider can stop after claiming work but before any
      // delivery. Keep that claim for review and quarantine only this seat.
      // The next boot must never replay it automatically.
      const review=starting.filter(s=>s.processor==='INTERRUPTED'&&s.work&&
        !s.work.confirmed&&!s.work.pendingAttempt)
      if(review.length){
        // The installed resident also serves the ordinary (non-SuperMemory)
        // plan.  That plan has no lifecycle quarantine capability; treating
        // the missing capability as a host failure masks the durable model
        // review boundary and makes a restart report HOST_FAILED.  Preserve
        // the per-seat review reason in the ordinary plan, while retaining
        // quarantine/isolation for the SuperMemory plan below.
        for(const s of review)setProcessor(s.key,'MODEL_REVIEW_REQUIRED')
        if(!runtime.superMemory||review.some(s=>s.actor!==s.owner))return block('MODEL_REVIEW_REQUIRED')
        for(const s of review){
          if(!quarantine(s.key,'MODEL_REVIEW_REQUIRED'))return block('HOST_FAILED')
        }
        return advance()
      }
      // Interrupted in-process work must acquire a fresh epoch. A previous
      // model acceptance remains protected by the persisted supervision budget.
      for(const s of starting)if(s.work&&s.epoch===s.work.epoch){
        const owner=access.find(x=>expected.get(x.key)===s.actor)
        check(owner,'STALE_BINDING')
        runtime.recover(owner,s.key,s.epoch)
      }
      check(!binding()&&live()&&(runtime.superMemory||access.every(validToken)),'START_INVALIDATED')
      // Check credentials again after any asynchronous drain. A local
      // descriptor error may be isolated, shared startup errors still stop
      // all drivers before the microtask which starts their first check.
      try{
        for(const auth of access){
          if(!reachable(auth.key)||slots.some(s=>s.auth.key===auth.key))continue
          if(runtime.superMemory&&!validToken(auth)){
            setProcessor(auth.key,'WAIT_CREDENTIALS')
            continue
          }
          let driver
          try{driver=runtime.supervise(auth,actors.get(auth.key),supervision)}
          catch(error){
            if(error?.message==='BAD_DRIVER'&&isolate(auth.key,'PROVIDER_FAILED'))continue
            throw error
          }
          const slot={driver,auth}
          setProcessor(auth.key,'AVAILABLE')
          slots.push(slot)
          driver.done.then(({reason})=>{
            if(closed||reason==='CANCELLED'||!slots.includes(slot))return
            setProcessor(auth.key,reason||'PROCESSOR_FAILED')
            if(runtime.superMemory){
              if(['SEND_UNCERTAIN','SEND_INCOMPLETE'].includes(reason)){
                if(isolatable(auth.key)){
                  if(!quarantine(auth.key,'RECONCILE')){
                    void block('HOST_FAILED')
                    return
                  }
                  slots=slots.filter(s=>s!==slot)
                  void refresh()
                  return
                }
              }else if(isolate(auth.key,reason||'PROCESSOR_FAILED')){
                void refresh()
                return
              }
            }
            void block(reason||'STOPPED')
          })
        }
      }catch(e){await stop();throw e}
      if(!slots.length){change('WAIT_ADMIN');return}
      change('RUNNING')
      gaps?.resume()
    }
    let chain=Promise.resolve()
    function refresh(){
      const next=chain.then(advance).then(()=>{if(!closed)runtime.basic?.refresh()})
      chain=next.catch(()=>{if(!closed)return block('HOST_FAILED')})
      return next
    }
    function close(){
      if(closed)return
      closed=true
      clearInterval(timer)
      replacement?.close()
      change('CLOSED')
      for(const {driver} of slots)driver.stop()
      runtime.close()
    }
    function drain(){
      if(!closed)return gaps?gaps.drain().then(()=>runtime.drain()):runtime.drain()
      return cleanup??=(async()=>{
        try{await chain;await stop();await replacement?.drain();await gaps?.drain();await runtime.drain()}
        finally{lease.release()}
      })()
    }
    try{
      const base={...plan,root,onReady:undefined,deferSuperAlerts:true,
        allow:meta=>bridge.allowed(meta.key)===true&&plan.allow(meta)===true}
      if(plan.snowHistory){
        check(!plan.history,'DUPLICATE_HISTORY')
        base.history=createSnowHistory({...plan.snowHistory,client:bridge.source,
          identity:bridge.historyIdentity,normalize:bridge.historyText})
      }
      runtime=await startProjectMemory(base,{...bridge,active:live,
        authenticate:(k,t)=>bridge.allowed(k)===true&&bridge.authenticate(k,t)===true,
        send:(draft,recheck)=>bridge.send(draft,()=>live()&&allowed(draft.key)&&allowed(draft.sourceKey)&&recheck())})
      if(plan.snowHistory?.auto===true)gaps=watchGaps(runtime,()=>phase==='RUNNING'&&live(),plan.snowHistory.onResult)
      if(runtime.superMemory&&typeof bridge.stageSession==='function'){
        replacement=openReplacement({runtime,bridge,credential,expected,refresh,timeoutMs:plan.superMemory.replacementTimeoutMs,
          checkCandidate:plan.superMemory.checkCandidate,fixedRoster:plan.superMemory.fixedRoster,
          active:()=>live()&&['RUNNING','WAIT_ADMIN'].includes(phase)&&!binding(),
          driver:key=>slots.find(s=>s.auth.key===key)?.driver,
          async suspend(key){
            suspended.add(key)
            const target=slots.find(s=>s.auth.key===key)
            if(target){
              target.driver.stop()
              await target.driver.done
              slots=slots.filter(s=>s!==target)
            }
            actors.delete(key)
          },
          resume:key=>suspended.delete(key)})
      }
      host=Object.freeze({...runtime,...(gaps?{capture:gaps.capture}:{}),lifecycle:state,processorStatus,refresh,close,drain,
        ...(runtime.superMemory?{interruptedRecovery,resumeInterrupted}:{}),
        ...(replacement?{replaceSession:replacement.replaceSession}:{}),
        async pause(){paused=true;await refresh()},
        async continue(){check(!closed&&!issue,'REVIEW_REQUIRED');paused=false;await refresh()}
      })
      for(const {key,owner} of runtime.audit().sessions)expected.set(key,owner)
      for(const key of keys)if(!runtime.superMemory?.status(key).paused){
        try{addActor(key)}
        catch(error){
          if(!isolate(key,'PROVIDER_FAILED'))throw error
        }
      }
      await plan.onReady?.(host)
      await onReady?.(host)
      check(!closed,'CLOSED')
      runtime[lifecycleAccess]?.subscribe?.(()=>{void refresh().catch(()=>{})})
      await refresh()
      timer=setInterval(()=>{void refresh().catch(()=>{})},pollMs)
      timer.unref()
      return host
    }catch(e){
      if(runtime){close();await drain()}
      else lease.release()
      throw e
    }
  }})
}
