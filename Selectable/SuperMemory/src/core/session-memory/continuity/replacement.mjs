// Host-only lifecycle control. This capability is deliberately absent from
// the tool registry, model inputs, QQ commands and public SuperMemory status.
import {setTimeout as wait} from 'node:timers/promises'
import {assertSid} from '../config.mjs'
export const lifecycleAccess=Symbol('SuperMemory resident lifecycle')
const requireThat=(ok,code='STALE_BINDING')=>{if(!ok)throw Error(code)}

// Reservations fence just new claims and new control relationships. A
// previously accepted model call keeps its original authorization until its
// completion boundary. A pending or controlled relationship must be explicitly
// withdrawn/released by its holder; a session swap never takes that authority.
export function openTransferGuard({startup,host,byChat,scopes,history,manual,drivers,refreshing,changing,current,nativeIdle=()=>true}){
  function reserve(key,previous){
    requireThat(byChat.has(key),'UNKNOWN_CHAT')
    requireThat(!changing.has(key),'REPLACEMENT_BUSY')
    const valid=()=>{
      requireThat(current(key)&&byChat.get(key)?.sid===previous)
      const seat=startup.public.status(key)
      requireThat(seat.paused!=='RECONCILE','REPLACEMENT_RECONCILE')
      requireThat(seat.ready&&!seat.paused,'SUPER_RESTORE_REQUIRED')
      for(const [other,row] of byChat){
        const state=host.status(other)
        if(other===key){
          requireThat(!state.frozen&&!state.inbound?.gap,'REPLACEMENT_REVIEW')
          requireThat(!state.pending,'REPLACEMENT_PENDING')
          requireThat(state.actor===previous,'REPLACEMENT_CONTROLLED')
        }
        requireThat(state.pending!==previous,'REPLACEMENT_PENDING')
        requireThat(state.actor!==previous||row.sid===previous,'REPLACEMENT_CONTROLLED')
      }
      requireThat(!manual.has(key),'CALL_IN_PROGRESS')
    }
    valid()
    changing.add(key)
    const idle=()=>{
      valid()
      const state=host.status(key)
      return state.ready&&!state.busy&&!host.busyContext(key)&&!refreshing.has(key)&&nativeIdle(key)
    }
    async function detach(){
      requireThat(idle()&&!drivers.has(key),'REPLACEMENT_BUSY')
      history.stop(key)
      requireThat(await scopes.clear(key),'REPLACEMENT_DISCARD')
      requireThat(idle()&&!drivers.has(key),'REPLACEMENT_BUSY')
    }
    return {idle,detach,release:()=>{if(changing.delete(key))host.resumeClaims(key)},async install(next,commit,signal){
      requireThat(idle()&&!drivers.has(key)&&!scopes.blocked(key),'REPLACEMENT_BUSY')
      return startup.replace(key,previous,next,commit,signal)
    }}
  }
  return {reserve,quarantine:startup.quarantine,subscribe:startup.subscribe}
}

// The host owns both the creation callback and the credential reader. Never
// accept an arbitrary session id or token from a user-provided request body.
export function openReplacement({runtime,bridge,credential,expected,active,driver,suspend,resume,refresh,
  checkCandidate,fixedRoster=false,timeoutMs=180000}){
  requireThat(Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=3600000,'BAD_REPLACEMENT_TIMEOUT')
  const lifecycle=runtime[lifecycleAccess],pending=new Map(),stop=new AbortController()
  async function transfer(key,previous){
    requireThat(expected.has(key),'UNKNOWN_CHAT')
    requireThat(!fixedRoster,'REPLACEMENT_AUTHORITY')
    requireThat(expected.get(key)===previous&&bridge.session(key)===previous&&bridge.allowed(key)===true)
    const token=credential(key)
    requireThat(active()&&typeof token==='string'&&!!token&&bridge.authenticate(key,token)===true,'FORBIDDEN')
    const gate=lifecycle.reserve(key,previous)
    let held=false,committed=false,candidate
    const timeout=new AbortController(),signal=AbortSignal.any([stop.signal,timeout.signal])
    const timer=setTimeout(()=>timeout.abort(Error('REPLACEMENT_TIMEOUT')),timeoutMs)
    const guard=()=>{
      signal.throwIfAborted()
      requireThat(active()&&bridge.allowed(key)===true&&bridge.session(key)===expected.get(key))
      if(!committed)requireThat(bridge.authenticate(key,token)===true)
    }
    async function until(test){
      while(true){
        guard()
        if(test())return
        await wait(15,undefined,{signal})
      }
    }
    try{
      await until(()=>gate.idle()&&driver(key)?.state().phase==='WAITING')
      const abort=Promise.withResolvers()
      const cancel=()=>abort.reject(signal.reason)
      signal.addEventListener('abort',cancel,{once:true})
      let next
      try{
        candidate=await Promise.race([bridge.stageSession(key,previous,signal),abort.promise])
        guard()
        next=assertSid(candidate?.next)
        requireThat(candidate.key===key&&candidate.previous===previous&&typeof candidate.commit==='function'&&
          ![...expected.values()].includes(next),'REPLACEMENT_CANDIDATE')
        if(checkCandidate)await Promise.race([checkCandidate({key,previous,next,signal}),abort.promise])
        guard()
      }finally{signal.removeEventListener('abort',cancel)}
      await until(()=>gate.idle()&&driver(key)?.state().phase==='WAITING')
      held=true
      await suspend(key)
      guard()
      await gate.detach()
      guard()
      await gate.install(next,()=>{
        guard()
        const answer=candidate.commit()
        if(answer?.then)Promise.resolve(answer).catch(()=>{})
        requireThat(answer===true&&bridge.session(key)===next,'REPLACEMENT_COMMIT')
        expected.set(key,next)
        committed=true
        const fresh=credential(key)
        return typeof fresh==='string'&&!!fresh&&fresh!==token&&bridge.authenticate(key,fresh)===true&&
          bridge.authenticate(key,token)!==true
      },signal)
      guard()
      const outcome=()=>runtime.superMemory.status(key)
      if(outcome().paused)return {status:'PAUSED',reason:outcome().paused,sessionId:next}
      gate.release()
      resume(key)
      held=false
      await refresh()
      await until(()=>outcome().paused||outcome().ready&&runtime.status(key).ready)
      return outcome().paused?{status:'PAUSED',reason:outcome().paused,sessionId:next}:{status:'READY',sessionId:next}
    }catch(error){
      if(signal.aborted)throw signal.reason
      throw error
    }finally{
      clearTimeout(timer)
      timeout.abort()
      gate.release()
      // Cancelling a never-published candidate cannot delay the old owner.
      if(!committed)try{Promise.resolve(candidate?.cancel?.()).catch(()=>{})}catch{/* old binding retained */}
      if(held){
        resume(key)
        if(active())await refresh()
      }
    }
  }
  async function replaceSession(key,previous){
    requireThat(!pending.has(key),'REPLACEMENT_BUSY')
    const job=transfer(key,previous)
    pending.set(key,job)
    try{return await job}finally{pending.delete(key)}
  }
  return {replaceSession,close:()=>stop.abort(Error('CLOSED')),drain:()=>Promise.allSettled([...pending.values()])}
}
