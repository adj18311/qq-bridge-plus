import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { sha256 } from './archive.mjs'
import { assertQQ } from './config.mjs'

const hash=value=>sha256(JSON.stringify(value))
const hasId=id=>typeof id==='string'&&id.trim().length>0
const bindingFields=['attempt','workId','actor','epoch','target']
const intentFields=[...bindingFields,'index','delegate','source','type','text','replyToSeq','replyToMessageId']
// The direct callback may supply a sparse receipt. Never overwrite an
// explicitly conflicting binding when attaching the trusted send intent.
export function consistentReceipt(d,receipt) {
  return !!receipt&&intentFields.every(k=>!Object.hasOwn(receipt,k)||d[k]===receipt[k])
}
function record(work,receipt) {
  const d=work.sending
  if(!d||!consistentReceipt(d,receipt)||!bindingFields.every(k=>receipt[k]===d[k]))
    throw Error('RECEIPT_MISMATCH')
  const step=work.attempts.find(a=>a.id===d.attempt)
  if(!step||step.status!=='pending')throw Error('WRONG_ATTEMPT')
  if(receipt.status==='failed'){
    step.status='failed'
  } else {
    if(receipt.status!=='sent'||!hasId(receipt.messageId)||receipt.text!==d.text||
       !Number.isSafeInteger(receipt.at)||receipt.at<=0||receipt.at>8640000000000000||
       typeof receipt.name!=='string')throw Error('UNKNOWN_OUTCOME')
    const uid=assertQQ(receipt.uid)
    const id='sent/'+d.target+'/'+receipt.messageId
    if(work.attempts.some(a=>a.receipt===hash(id)))throw Error('REPEATED_RECEIPT')
    // Keep delegated text only in this active work, never in the chat's reply history.
    if(d.delegate)step.delegated={target:d.target,text:d.text}
    else work.receipts.push({ok:true,id,at:receipt.at,text:d.text,uid,name:receipt.name})
    step.receipt=hash(id)
    step.status='sent'
  }
  work.sending=null
  return step.status
}

function reviewBatches(work,d,previous,items) {
  const replies=new Map(work.receipts.map(r=>[hash(r.id),r.text]))
  const confirmed=[]
  let start
  // Only one attempt can be pending. Its resolution precedes every later
  // attempt, even if requests interleave after a restart or reconciliation.
  for(const step of work.attempts){
    if(step===previous[0])start=confirmed.length
    if(step.status!=='sent')continue
    if(replies.has(step.receipt)){
      if(!d.delegate)confirmed.push(replies.get(step.receipt))
    }else if(d.delegate){
      const {delegated,index}=step
      if(delegated){
        if(delegated.target===d.target)confirmed.push(delegated.text)
      }else{
        // Only this request's verified fingerprint can recover a legacy
        // delegate's target and text from its original index.
        if(!previous.includes(step)||!Number.isSafeInteger(index)||index<0||index>=items.length)return null
        confirmed.push(items[index])
      }
    }
  }
  const attempted=new Set(previous.map(a=>a.index))
  const remaining=items.filter((_,i)=>i>=d.index&&!attempted.has(i))
  const batches=[[...confirmed,...remaining]]
  // Later items may never arrive. The text visible immediately after this
  // delivery must be safe even when the complete proposal would pass.
  if(remaining.length>1)batches.push([...confirmed,d.text])
  // A skipped or unsuccessful item must neither separate real fragments
  // nor release part of a request that failed its original combined check.
  if(previous.length!==d.index||previous.some((a,i)=>a.index!==i||a.status!=='sent')){
    const original=[...confirmed.slice(0,start),...items]
    if(!batches.some(batch=>batch.length===original.length&&batch.every((s,i)=>s===original[i])))
      batches.push(original)
  }
  return {batches,remaining}
}

// A prepared attempt survives the process. A transport error is ambiguous;
// no retry is made without a matching, authoritative terminal receipt.
export function openOutbox({tx,workFor,store,gate,permitted,policy,send,canUseContext,fault,reviewGroup,
    timeoutMs=15000}) {
  let busy=false
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)throw Error('BAD_SEND_TIMEOUT')
  function settle(receipt) {
    return tx(s=>{
      if(!s.work||!s.work.sending)throw Error('NO_PENDING_SEND')
      if(receipt?.status==='sent'&&store.recentIds().has(sha256('sent/'+s.work.sending.target+'/'+receipt.messageId)))
        throw Error('REPEATED_RECEIPT')
      return record(s.work,receipt)
    })
  }
  function canDeliver(d,op,batches) {
    try {
      return typeof send==='function'&&permitted(d.actor,op)&&gate.ready(d.actor)&&
        gate.epoch===d.epoch&&canUseContext({actor:d.actor,key:store.key.split(':').slice(1).join(':'),epoch:d.epoch})===true&&
        policy?.maySend(structuredClone(d))===true&&
        (!policy?.maySendBatch||batches.every(items=>policy.maySendBatch(structuredClone(d),[...items])===true))
    } catch {return false}
  }
  function prepare(s,actor,args,options,index) {
    const w=workFor(s,actor,args.work_id)
    if(w.epoch!==args.epoch||s.freeze||w.finishing||w.sending)throw Error('STALE_OR_PENDING')
    if(w.homeWakeSeqs?.length===0)throw Error('CONTEXT_ONLY')
    const {items,request_id,reply_to_seq}=args
    const target=options.delegate??store.key
    if(reply_to_seq!==undefined&&!w.input.some(m=>m.seq===reply_to_seq))throw Error('INVALID_QUOTE')
    const fingerprint=hash([items,target,reply_to_seq??null])
    const previous=w.attempts.filter(a=>a.request===request_id)
    if(previous.some(a=>a.fingerprint!==fingerprint))throw Error('CONFLICTING_REQUEST')
    const prior=previous.find(a=>a.index===index)
    if(prior)return {status:prior.status}
    const attempt=randomUUID()
    const d={actor,target,epoch:w.epoch,workId:w.work_id,type:'text',index,attempt,
      text:items[index],delegate:!!options.delegate,source:store.key,
      replyToSeq:index===0?reply_to_seq??null:null}
    if(d.replyToSeq!==null){
      const original=w.input.find(m=>m.seq===d.replyToSeq)
      const prefix=store.key.slice(store.key.indexOf(':')+1)+':'
      d.replyToMessageId=original.id.startsWith(prefix)?original.id.slice(prefix.length):null
    }
    if(options.recheck?.()===false||!permitted(actor,options.operation)||options.checkTarget?.()===false)
      return {status:'blocked'}
    const {batches,remaining}=reviewBatches(w,d,previous,items)??{}
    if(previous.some(a=>a.groupDenied))return {status:'blocked'}
    const risk=batches&&reviewGroup?.(d,remaining)
    if(risk){
      // A busy destination may be retried after resolution. A proposal
      // rejected as a whole must never trickle out on subsequent indices.
      if(risk==='unsafe')w.attempts.push({index,id:attempt,request:request_id,fingerprint,status:'blocked',groupDenied:true})
      return {status:'blocked'}
    }
    w.attempts.push({index,id:attempt,request:request_id,fingerprint,status:batches?'pending':'blocked'})
    if(!batches)return {status:'blocked'}
    w.sending=d
    return {d,batches}
  }
  async function dispatch(actor,args,options={}) {
    if(busy)throw Error('SEND_IN_PROGRESS')
    busy=true
    const result={sent:[],failed:[],blocked:[]}
    try {
      for(let index=0;index<args.items.length;index++){
        const {d,status,batches}=tx(s=>prepare(s,actor,args,options,index))
        if(!d){
          result[status].push(index)
          if(options.supervised&&status==='blocked')break
          continue
        }
        // Check immediately before invoking the simulated transport, after
        // writing the intent. No asynchronous gap can transfer authority.
        if(!canDeliver(d,options.operation,batches)||options.checkTarget?.()===false){
          tx(s=>{
            if(s.work?.sending?.attempt!==d.attempt)throw Error('STALE_ATTEMPT')
            s.work.attempts.find(a=>a.id===d.attempt).status='blocked'
            s.work.sending=null
          })
          result.blocked.push(index)
          if(options.supervised)break
          continue
        }
        let timer,live=true,revoked=false,authorizing=false
        // A synchronous transport may occupy the event loop past its timeout.
        // The timer alone cannot fence a late authorization or receipt.
        const deadline=performance.now()+timeoutMs
        const expired=()=>performance.now()>=deadline
        // The transport may serialize sends. Revalidate at the actual send
        // boundary, including the request credential and durable attempt.
        const stillAllowed=(routeActive=()=>true,scope)=>{
          if(!live||revoked||expired())return false
          if(authorizing){
            if(options.supervised)revoked=true
            return false
          }
          let valid=false
          authorizing=true
          try {
            valid=!options.signal?.aborted&&!scope?.aborted&&routeActive()===true&&
              tx(s=>!s.freeze&&s.work?.sending?.attempt===d.attempt)&&
              canDeliver(d,options.operation,batches)&&options.checkTarget?.()!==false&&
              options.recheck?.()!==false
          } catch {valid=false} finally {authorizing=false}
          // Policy and route hooks can synchronously cancel this very grant.
          valid=valid&&live&&!revoked&&!options.signal?.aborted&&!scope?.aborted
          if(!valid&&options.supervised)revoked=true
          return valid&&!expired()
        }
        try {
          const unknown=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs)})
          const receipt=await Promise.race([send(structuredClone(d),stillAllowed),unknown])
          live=false
          if(expired()){result.unknown=index;break}
          fault('transport-returned')
          result[settle(receipt)].push(index)
          if(revoked)break
        } catch {
          result.unknown=index
          break
        } finally {live=false;clearTimeout(timer)}
      }
      return result
    } finally {busy=false}
  }
  function reconcile(receipt) {
    if(busy)throw Error('SEND_IN_PROGRESS')
    return settle(receipt)
  }
  return Object.freeze({dispatch,reconcile,get busy(){return busy}})
}
