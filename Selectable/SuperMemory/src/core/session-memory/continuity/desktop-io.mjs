// Narrow I/O surface over an already configured project client. No startup,
// configuration lookup, authority discovery, inbox mutation or retry here.
import { setTimeout as delay } from 'node:timers/promises'
import { isAbsolute } from 'node:path'
import { inboxItemsOfProjections } from '../../../dsh-client.js'
import { assertSid } from '../config.mjs'

const guard=(ok,reason='DESKTOP_BINDING')=>{if(!ok)throw Error(reason)}
const exact=(p,keys)=>p&&typeof p==='object'&&Object.keys(p).sort().join(',')===keys
const cancelled=()=>Error('DESKTOP_CANCELLED')
const timeout=()=>Error('DESKTOP_TIMEOUT')
const transientReadErrors=new Set(['DESKTOP_RPC_FAILED','DESKTOP_TIMEOUT','DESKTOP_NO_SNAPSHOT'])

// Desktop has two zero-turn formats. New seats can begin directly with the
// three permission records. Keep this check identical in the wire adapter
// and at the model boundary, including when a second model is selected.
const initialSettings=[['permission/preset','preset'],['sandbox/mode','mode'],['approval/policy','policy']]
const label=value=>typeof value==='string'&&value.length>0&&value.length<=512&&value.trim()===value&&!/[\r\n\0]/u.test(value)
export function freshDesktopLog(rows,seq){
  if(!Array.isArray(rows)||!rows.length||!Number.isSafeInteger(seq)||rows.length!==seq+1||
    !rows.every((row,i)=>row?.seq===i))return false
  const classic=rows[0].type==='session/start'
  if(!classic&&!initialSettings.every(([type,key],i)=>{
    const r=rows[i]
    return r?.type===type&&exact(r.data,key)&&label(r.data[key])
  }))return false
  let selected=false,seedClosed=false
  return rows.slice(classic?1:initialSettings.length).every(({type,data})=>{
    if(type==='plugin:timeline/request'||type==='plugin:timeline/report')return true
    // Desktop can close an unused permission-based seed before the first
    // prompt. Only one empty marker after a valid selection is bookkeeping.
    if(type==='session/end-seed'){
      if(classic||!selected||seedClosed||!data||Object.getPrototypeOf(data)!==Object.prototype||
        Reflect.ownKeys(data).length!==0)return false
      seedClosed=true
      return true
    }
    if(type!=='model/selection')return false
    selected=true
    return classic||label(data?.provider)&&label(data.model)&&
      (!Object.hasOwn(data,'reasoningEffort')||label(data.reasoningEffort))&&
      Object.keys(data).every(k=>['provider','model','reasoningEffort'].includes(k))
  })
}

// Always detach listeners and close event streams, including on transport
// errors. A client that ignores cancellation may still finish the original
// operation. The caller must keep that outcome uncertain, never resubmit it.
async function bounded(ms,parent,fn){
  if(parent?.aborted)throw cancelled()
  const stop=new AbortController()
  const abort=()=>stop.abort(cancelled())
  const timer=setTimeout(()=>stop.abort(timeout()),ms)
  parent?.addEventListener('abort',abort,{once:true})
  try{
    const interrupted=new Promise((_,reject)=>{
      stop.signal.addEventListener('abort',()=>reject(stop.signal.reason),{once:true})
    })
    const result=await Promise.race([fn(stop.signal),interrupted])
    if(stop.signal.aborted)throw stop.signal.reason
    return result
  }finally{
    clearTimeout(timer)
    parent?.removeEventListener('abort',abort)
    stop.abort()
  }
}

export function projectDesktopIO({client,ids,cwd,pollMs=900,timeoutMs=12000,turnMs=120000}){
  guard(typeof client?.callUnary==='function'&&typeof client.openSnapshotStream==='function'&&
    Array.isArray(ids)&&ids.length&&typeof cwd==='string'&&isAbsolute(cwd))
  const allowed=new Set(ids.map(assertSid))
  guard(allowed.size===ids.length&&[pollMs,timeoutMs,turnMs].every(n=>Number.isSafeInteger(n)&&n>0&&n<=3600000))
  async function unary(name,body,signal){
    return bounded(timeoutMs,signal,async s=>{
      try{return await client.callUnary(name,body,s)}
      catch{throw Error('DESKTOP_RPC_FAILED')}
    })
  }
  async function call(name,body,signal){
    guard(allowed.has(body?.sessionId))
    if(name==='session.prompt'){
      const block=body.content?.[0]
      guard(exact(body,'content,mode,requestId,sessionId')&&body.mode==='steer'&&
        typeof body.requestId==='string'&&!!body.requestId&&Array.isArray(body.content)&&
        body.content.length===1&&exact(block,'text,type')&&block.type==='text'&&
        typeof block.text==='string'&&!!block.text.trim(),'DESKTOP_BAD_PROMPT')
    }else guard(name==='session.projections'&&exact(body,'sessionId'),'DESKTOP_BAD_METHOD')
    return unary(name,structuredClone(body),signal)
  }
  // A negative result is only a hint. The actual cursor still needs an
  // independently checked snapshot, including its inbox and turn boundary.
  async function isRunning(id,signal){
    guard(allowed.has(id))
    const {result}=await unary('session.list',{},signal)
    const matches=result?.ok===true&&result.value?.items?.filter(x=>x.sessionId===id)
    guard(matches?.length===1)
    const [row]=matches
    guard(row.formatStatus==='current'&&row.cwd===cwd&&typeof row.running==='boolean')
    return row.running
  }
  async function read(id,signal){
    const running=await isRunning(id,signal)
    return bounded(timeoutMs,signal,async s=>{
      const stream=client.openSnapshotStream(id,s)
      for await(const item of stream){
        if(s.aborted)throw cancelled()
        const frame=item?.payload??item
        if(frame?.type!=='session/snapshot'||frame.sessionId!==id)continue
        const snap=frame.snapshot
        guard(snap?.header?.id===id&&snap.header.cwd===cwd&&Array.isArray(snap.records))
        const {values,asOfSeq}=snap.projections
        const rows=snap.records.map(r=>r.event).filter(Boolean)
        const last=rows.findLast(r=>r.type==='turn/end')
        const fresh=Array.isArray(values.turnOutline)&&!values.turnOutline.length&&!last&&
          rows.length===snap.records.length&&freshDesktopLog(rows,asOfSeq)
        return {id,cwd,rows,running,queue:inboxItemsOfProjections(values).length,
          modelSelection:values.modelSelection,
          seq:asOfSeq,turn:fresh?0:values.turnOutline?.at(-1)?.turn,
          ended:fresh?0:last?.data?.reason?.kind==='completed'?last.data.turn:null}
      }
      throw Error('DESKTOP_NO_SNAPSHOT')
    })
  }
  async function wait(id,base,lost,signal){
    guard(allowed.has(id)&&base?.id===id&&base.cwd===cwd&&Number.isSafeInteger(base.turn)&&typeof lost==='function')
    return bounded(turnMs,signal,async s=>{
      let nextCheck=performance.now()+5000,readFailures=0
      for(;;){
        if(s.aborted||lost())throw cancelled()
        await delay(pollMs,undefined,{signal:s})
        if(s.aborted||lost())throw cancelled()
        try{
          const {result}=await call('session.projections',{sessionId:id},s)
          const outline=result?.ok===true&&result.value?.values?.turnOutline
          const last=base.turn===0&&Array.isArray(outline)&&!outline.length?{turn:0}:outline?.at(-1)
          guard(last?.turn===base.turn||last?.turn===base.turn+1,'DESKTOP_TURN_CHANGED')
          if(last.turn===base.turn+1&&last.response||performance.now()>=nextCheck){
            const state=await read(id,s)
            if(lost())throw cancelled()
            guard(state.turn===base.turn||state.turn===base.turn+1,'DESKTOP_TURN_CHANGED')
            if(!state.running&&state.turn===base.turn+1)return state
            nextCheck=performance.now()+5000
          }
          readFailures=0
        }catch(error){
          // The steer has already been submitted. Recover only the read
          // channel inside the original deadline, never send another prompt.
          if(s.aborted||lost())throw cancelled()
          if(!transientReadErrors.has(error?.message)||++readFailures>2)throw error
        }
      }
    })
  }
  return Object.freeze({call,read,wait,isRunning})
}
