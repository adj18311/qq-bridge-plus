import { edits } from './maintenance.mjs'
import { performance } from 'node:perf_hooks'
import { setImmediate as tick } from 'node:timers/promises'
import { z } from 'zod'

const items=z.array(z.string().trim().min(1)).min(1).max(32)
const decision=z.discriminatedUnion('action',[
  z.strictObject({special_edits:z.unknown().optional(),action:z.literal('SILENT')}),
  z.strictObject({special_edits:z.unknown().optional(),action:z.literal('SEND'),items}),
  z.strictObject({special_edits:z.unknown().optional(),action:z.literal('REPLY'),items,reply_to_seq:z.number().int().positive()})
])
const CHECK='qq_check_takeover',WAIT='qq_wait_for_messages'
const positive=n=>Number.isSafeInteger(n)&&n>=1&&n<=600000
const halt=reason=>{throw new Halt(reason)}
class Halt extends Error {}

// A trusted adapter may attest that the decision request never entered the
// model. Timeouts, quota errors and unknown outcomes must not use this type.
export class ModelNotAccepted extends Error {}
const refused=Symbol('model request not accepted')

// The provider gets a snapshot, never a credential, a restore token or a
// writable handle. A late provider response has no way to complete a work.
async function consult(fn,payload,signal,timeoutMs,scope,{prepare,allowRefusal=false,consumer}={}) {
  const lifetime=scope?AbortSignal.any([signal,scope]):signal
  const cancelled=()=>new Halt(signal.aborted?'CANCELLED':'CONTEXT_INVALIDATED')
  const attempt=new AbortController()
  let timer,cancel,expire,deadline
  // A blocking provider or microtask can settle before an overdue timer runs.
  // Check the same monotonic deadline on reads, success and rejection.
  function current(){
    if(lifetime.aborted)throw cancelled()
    if(deadline!==undefined&&performance.now()>=deadline)halt('MODEL_TIMEOUT')
  }
  try {
    const stopped=new Promise((resolve,reject)=>{
      cancel=()=>{reject(cancelled());attempt.abort()}
      expire=()=>reject(new Halt('MODEL_TIMEOUT'))
      lifetime.addEventListener('abort',cancel,{once:true})
    })
    const invoke=async()=>{
      current()
      try{
        const helper={signal:attempt.signal,...(consumer?{consumer}:{})}
        // Complete synchronous host permission and persistence checks first.
        prepare?.(helper,current)
        current()
        if(timeoutMs){
          deadline=performance.now()+timeoutMs
          timer=setTimeout(expire,timeoutMs)
        }
        const value=fn(payload,helper)
        return value?.then?await value:value
      }finally{
        // End synchronous decisions immediately, before a queued callback
        // can use a saved reader. Async decisions retain it until settlement.
        attempt.abort()
      }
    }
    const result=await Promise.race([stopped,Promise.resolve().then(invoke)])
    current()
    return result
  } catch(error) {
    current()
    if(error instanceof Halt)throw error
    if(allowRefusal&&error instanceof ModelNotAccepted)return refused
    halt('MODEL_FAILED')
  } finally {
    clearTimeout(timer)
    lifetime.removeEventListener('abort',cancel)
    attempt.abort()
  }
}

const delay=z.number().int().min(1).max(600000)
const retrySettings=z.strictObject({
  maxRetries:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER-1).default(2),
  baseDelayMs:delay.default(250),maxDelayMs:delay.default(5000)
}).refine(s=>s.baseDelayMs<=s.maxDelayMs)

// Supervision is a separate trusted argument. Spreading a provider into the
// ordinary driver must never enable retries.
export function startSessionLoop({call,decide,restore,drain,scopeFor,consumerFor,validateStep,readRecent,modelStep,refreshRole,onCommitted,turnTimeoutMs,waitMs=30000,quietMs=0},supervision) {
  const parsedSettings=supervision===undefined?null:retrySettings.safeParse(supervision)
  if(parsedSettings&&(!parsedSettings.success||typeof modelStep!=='function'))throw Error('BAD_SUPERVISION')
  const settings=parsedSettings?.data
  if(typeof call!=='function'||typeof decide!=='function'||typeof restore!=='function'||
    !positive(waitMs)||!Number.isSafeInteger(quietMs)||quietMs<0||quietMs>600000||
    (turnTimeoutMs!==undefined&&!positive(turnTimeoutMs)))throw Error('BAD_DRIVER')
  const control=new AbortController(),signal=control.signal
  const feedback=new Map()
  let phase='STARTING',since=Date.now(),completed=0,retries=0,reason
  function transition(next) {
    phase=next
    since=Date.now()
  }
  function active(scope){
    if(signal.aborted)halt('CANCELLED')
    if(scope?.aborted)halt('CONTEXT_INVALIDATED')
  }
  function beforeAdapter(step,scope){
    active(scope)
    try{validateStep?.(step)}
    catch{active(scope);halt('TOOL_FAILED')}
    active(scope)
  }
  async function invoke(name,args={}) {
    active()
    return call(name,args,signal)
  }
  async function backoff(attempts,scope) {
    active(scope)
    transition('BACKOFF')
    const ms=Math.min(settings.maxDelayMs,settings.baseDelayMs*2**(attempts-1))
    const lifetime=scope?AbortSignal.any([signal,scope]):signal
    await new Promise(resolve=>{
      const timer=setTimeout(finish,ms)
      function finish(){
        clearTimeout(timer)
        lifetime.removeEventListener('abort',finish)
        resolve()
      }
      lifetime.addEventListener('abort',finish,{once:true})
    })
    active(scope)
    transition('PROCESSING')
  }
  async function processWork(w) {
    if(w.needsReconciliation||w.hasConfirmedDelivery||w.successfulReplies>0)halt('RECONCILE')
    transition('PROCESSING')
    const scope=scopeFor?.(w),consumer=consumerFor?.(w)
    function step(stage){
      active(scope)
      let result
      try{result=modelStep(w,stage,settings.maxRetries)}
      catch{active(scope);halt('TOOL_FAILED')}
      active(scope)
      if(result.reason)halt(result.reason)
      return result.attempts
    }
    const prepare=(helper,current)=>{
      const checkLifetime=()=>{
        if(helper.signal.aborted)halt('CANCELLED')
        current()
      }
      // For adapters that await a second transport before dispatch. Validate
      // the original work and permissions without opening another attempt.
      if(settings)helper.revalidate=()=>{
        checkLifetime()
        beforeAdapter(w,scope)
        step('validate')
        checkLifetime()
      }
      if(readRecent)helper.readRecent=page=>{
        checkLifetime()
        const result=readRecent(w,page,helper.signal)
        checkLifetime()
        return result
      }
      if(w.special)helper.readSpecial=page=>{
        checkLifetime()
        const pending=invoke(CHECK,{target_session_id:w.target_session_id,special_read:{
          work_id:w.work_id,epoch:w.epoch,version:w.special.version,page}})
        return settings||consumer?pending.then(result=>{checkLifetime();return result}):pending
      }
      beforeAdapter(w,scope)
      if(settings&&step('begin')>1)retries++
      Object.freeze(helper)
    }
    const prior=feedback.get(w.target_session_id)
    let attempts=settings&&w.action==='RESUME'?step('inspect'):0
    let answer
    for(;;){
      if(attempts){
        await backoff(attempts,scope)
        if(refreshRole){
          step('inspect')
          await refreshRole(w,signal)
          active(scope)
        }
      }
      const snapshot=structuredClone(w)
      // A cleared consumer can be replaced without changing the control epoch.
      if(prior&&prior.epoch===w.epoch&&prior.contextId===consumer?.contextId&&w.special)
        snapshot.previous_special=structuredClone(prior.result)
      answer=await consult(decide,snapshot,signal,turnTimeoutMs,scope,{prepare,allowRefusal:!!settings,consumer})
      if(answer!==refused)break
      attempts=step('refused')
    }
    active(scope)
    const parsed=decision.safeParse(answer)
    if(!parsed.success)halt('BAD_DECISION')
    const {action,special_edits,...outgoing}=parsed.data
    const requested=special_edits!==undefined
    const prepared=requested&&w.special?.editable?edits.safeParse(special_edits):null
    const {target_session_id,work_id,epoch}=w
    if(settings)step('validate')
    if(action!=='SILENT'){
      if(w.can_reply===false)halt('CONTEXT_ONLY')
      transition('SENDING')
      const report=await invoke(action==='REPLY'?'qq_reply':'qq_send_message',{
        ...outgoing,target_session_id,work_id,epoch,request_id:'driver/'+work_id
      })
      if(report.unknown!==undefined)halt('SEND_UNCERTAIN')
      if(report.sent?.length!==outgoing.items.length)halt('SEND_INCOMPLETE')
    }
    active(scope)
    transition('COMPLETING')
    const next=await invoke(CHECK,{target_session_id,completed_work_id:work_id,completed_epoch:epoch,
      ...(prepared?.success?{special_edits:prepared.data,special_version:w.special.version}:{})})
    if(requested)feedback.set(target_session_id,{epoch,contextId:consumer?.contextId,
      result:next.special_result??{status:'rejected',created:[]}})
    else feedback.delete(target_session_id)
    completed++
    await drain()
    // Only a successful completion can request follow-up work. Never expose
    // the tool or a credential to the model, or repeat an already-sent reply.
    if(onCommitted&&!signal.aborted&&!scope?.aborted)
      await onCommitted({target_session_id,work_id,epoch,signal,consumer})
    return next
  }
  async function run() {
    transition('CHECKING')
    let step=await invoke(CHECK)
    for(;;){
      active()
      switch(step.action){
        case 'RESTORE': {
          transition('RESTORING')
          const {token,...page}=step
          const scope=scopeFor?.(step)
          const confirmed=await consult(restore,structuredClone(page),signal,turnTimeoutMs,scope,
            {consumer:consumerFor?.(step),prepare:()=>beforeAdapter(step,scope)})
          active(scope)
          if(confirmed!==true)halt('RESTORE_REQUIRED')
          step=await invoke(CHECK,{target_session_id:page.target_session_id,
            restore_ack:{page:page.page,token,consumed:true}})
          break
        }
        case 'PROCESS':case 'RESUME':
          step=await processWork(step)
          if(step.action==='STOP')step=await invoke(CHECK)
          break
        case 'WAIT':case 'SUSPEND': {
          transition(step.action==='WAIT'?'WAITING':'SUSPENDED')
          const status=await invoke(WAIT,{timeoutMs:waitMs,quietMs})
          active()
          if(!['AVAILABLE','TIMEOUT','RESTORE','CONTROL_CHANGED'].includes(status.reason))
            halt(status.reason??'WAIT_FAILED')
          // A synthetic transport or a just-changed controller may return
          // synchronously. Yield before rechecking so cancellation can win.
          await tick()
          transition('CHECKING')
          step=await invoke(CHECK)
          break
        }
        default:halt(step.action??'CHECK_FAILED')
      }
    }
  }
  const state=()=>({phase,since,completed,...(settings?{retries}:{}),...(reason?{reason}:{})})
  const done=Promise.resolve().then(run).catch(error=>{
    reason=signal.aborted?'CANCELLED':error instanceof Halt?error.message:'TOOL_FAILED'
    transition('STOPPED')
    return state()
  })
  return Object.freeze({state,done,stop:()=>control.abort()})
}
