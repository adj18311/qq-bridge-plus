import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { cell } from './state.mjs'
import { sha256 } from './archive.mjs'
import { assertSid } from './config.mjs'
import { openReader } from './sync.mjs'

const digest=v=>sha256(JSON.stringify(v))
const fail=()=>{throw Error('CONTEXT_CLEAR_REQUIRED')}
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)
const fields=new Set(['key','actor','epoch','scope','revision','special','requireDiscardProof','contextId','legacy','discarding'])

function checked(record,key) {
  if(record===null)return null
  const bad=()=>{throw Error('BAD_MODEL_SCOPE')}
  if(!record||record.key!==key||Object.keys(record).some(k=>!fields.has(k)))bad()
  try{assertSid(record.actor)}catch{bad()}
  if(!Number.isSafeInteger(record.epoch)||record.epoch<1||
     record.scope!==digest([key,record.actor,record.epoch])||!hash(record.revision)||
     record.special!==undefined&&!hash(record.special))bad()
  if(record.requireDiscardProof===true){
    if(!uuid(record.contextId)||record.legacy!==undefined&&record.legacy!==true||
       record.discarding!==undefined&&record.discarding!==true)bad()
  }else if(['contextId','legacy','discarding','requireDiscardProof'].some(k=>Object.hasOwn(record,k)))bad()
  return record
}

// Only an exact data object can acknowledge this attempt. In particular, never
// consult an accessor, an inherited field or a caller-supplied comparison hook.
function confirmed(reply,expected) {
  return !!reply&&typeof reply==='object'&&Object.getPrototypeOf(reply)===Object.prototype&&
    Reflect.ownKeys(reply).length===Object.keys(expected).length&&
    Object.entries(expected).every(([k,v])=>{
      const descriptor=Object.getOwnPropertyDescriptor(reply,k)
      return descriptor?.enumerable===true&&descriptor.value===v
    })
}

// Store an obligation before any context leaves the bridge. Only the receiving
// process can confirm it no longer holds this scope. The ledger has no text.
export function openConsumerGuard({stores,discard,policy,timeoutMs=15000,forget,inspect,permitted,requireDiscardProof=false,onCleared,authorizeConsumer}) {
  if(authorizeConsumer!==undefined&&(!requireDiscardProof||typeof authorizeConsumer!=='function'))fail()
  const slots=new Map()
  let closed=false
  function attach(store){
    const key=store.key.slice(store.key.indexOf(':')+1)
    const ledger=cell(store,'MODEL_SCOPE.json',null)
    const old=store.withLock(()=>{
      const debt=checked(ledger.read(),key)
      if(!debt||!requireDiscardProof||debt.requireDiscardProof)return debt
      // No per-open ID existed on a legacy consumer. Persist a migration ID
      // and explicitly require disposal of the entire old scope.
      const migrated={...debt,requireDiscardProof:true,contextId:randomUUID(),legacy:true}
      ledger.write(migrated)
      return migrated
    })
    slots.set(key,{store,ledger,record:old,dirty:!!old,failed:!!old?.discarding,cancel:new AbortController()})
  }
  for(const store of stores)attach(store)
  function rebind(key,store){
    const old=entry(key)
    if(closed||old.clearing||old.record||!store.key.endsWith(':'+key))fail()
    attach(store)
    old.cancel.abort()
  }
  function entry(key){
    const slot=slots.get(key)
    if(!slot)throw Error('UNKNOWN_CHAT')
    return slot
  }
  function matches(record,{key,actor,epoch}) {
    return record&&record.scope===digest([key,actor,epoch])&&
      typeof policy.revision==='string'&&!!policy.revision.trim()&&record.revision===digest(policy.revision)
  }
  function unchanged(slot) {
    return digest(slot.ledger.read())===digest(slot.record)
  }
  function replace(slot,next) {
    if(!unchanged(slot))fail()
    slot.ledger.write(next)
    slot.record=next
  }
  function clear(key,retry=false) {
    const slot=entry(key)
    if(closed)return Promise.resolve(false)
    if(!slot.record)return Promise.resolve(true)
    if(slot.clearing)return slot.clearing
    if(slot.failed&&!retry)return Promise.resolve(false)
    const {actor,epoch,scope,contextId,legacy}=slot.record
    slot.dirty=true
    slot.clearing=Promise.resolve().then(async()=>{
      if(closed)return false
      if(contextId)slot.store.withLock(()=>{
        inspect(key)
        if(!slot.record.discarding)replace(slot,{...slot.record,discarding:true})
        else if(!unchanged(slot))fail()
      })
      const request={key,actor,epoch,scope,...(contextId?{contextId,challenge:randomUUID()}:{}),
        ...(legacy?{legacy:true}:{})}
      const control=new AbortController()
      slot.cleanup=control
      const deadline=performance.now()+timeoutMs
      const timer=setTimeout(()=>control.abort(),timeoutMs)
      try{
        const stopped=new Promise(resolve=>control.signal.addEventListener('abort',()=>resolve(false),{once:true}))
        const reply=await Promise.race([stopped,discard({...request,signal:control.signal})])
        const ok=contextId?confirmed(reply,{cleared:true,...request}):reply===true
        // A synchronous callback can return before an overdue timer runs.
        if(!ok||closed||control.signal.aborted||performance.now()>=deadline)return false
        // Do not erase a successor's record if another host has fenced us.
        slot.store.withLock(()=>{
          inspect(key)
          if(!unchanged(slot)||closed)fail()
          forget(key)
          openReader(slot.store).forget()
          slot.ledger.write(null)
        })
        return true
      }finally{clearTimeout(timer);slot.cleanup=null;control.abort()}
    }).catch(()=>false).then(ok=>{
      // Disposal abort handlers can synchronously call into the runtime.
      // Publish a fresh generation only as we retire the old clearing task.
      if(ok){
        slot.record=null
        slot.dirty=false
        slot.cancel=new AbortController()
      }
      slot.failed=!ok
      slot.clearing=null
      if(ok&&contextId&&!closed)onCleared?.(key)
      return ok
    })
    slot.cancel.abort()
    return slot.clearing
  }
  function valid(meta) {
    const slot=entry(meta.key)
    if(closed||!slot.record||slot.dirty)return false
    try{
      if(matches(slot.record,meta)&&permitted(meta)&&!slot.dirty&&!closed&&
        (!slot.record.contextId||unchanged(slot))&&
        (slot.record.special===undefined||slot.store.manifest().special?.hash===slot.record.special))return true
    }catch{
      // A corrupt or unavailable ledger cannot authorize another delivery.
    }
    clear(meta.key)
    return false
  }
  function requireOwner(slot,{key,actor,epoch}) {
    const status=inspect(key)
    if(closed||status.actor!==actor||status.epoch!==epoch||status.frozen||slot.dirty)fail()
  }
  // Register only the allocation metadata. No memory or message leaves the
  // guard here. The registry must retain this original binding for discard
  // even if the consumer never asks a model, or its authority later changes.
  function authorize({key,actor,epoch,contextId}){
    if(!authorizeConsumer)return
    const result=authorizeConsumer(Object.freeze({key,actor,epoch,contextId}))
    if(result?.then)Promise.resolve(result).catch(()=>{})
    if(result!==true)fail()
  }
  function consumer(meta,signal) {
    const slot=entry(meta.key)
    // A successor may have opened the same store while an async adapter
    // yielded. Its durable handoff, not the session ID, controls disclosure.
    slot.store.withLock(()=>{
      if(signal!==slot.cancel.signal||signal.aborted||!valid(meta))fail()
      requireOwner(slot,meta)
      if(authorizeConsumer){
        authorize(slot.record)
        requireOwner(slot,meta)
      }
      if(signal.aborted)fail()
    })
    if(!requireDiscardProof)return
    const {key,actor,epoch,scope,contextId}=slot.record
    return Object.freeze({key,actor,epoch,scope,contextId})
  }
  async function enter(meta,{special=false,version}={}) {
    const {key,actor,epoch}=meta,slot=entry(key)
    // Pin the actual special page before the first asynchronous boundary.
    const observed=special?slot.store.manifest().special:null
    if(special&&(!observed?.hash||version!==undefined&&version!==observed.version))fail()
    if(closed||!permitted(meta))fail()
    if(slot.record&&!valid(meta)&&!await clear(key))fail()
    slot.store.withLock(()=>{
      requireOwner(slot,meta)
      if(special&&slot.store.manifest().special?.version!==observed.version)fail()
      if(!slot.record){
        const next={key,actor,epoch,scope:digest([key,actor,epoch]),revision:digest(policy.revision),
          ...(requireDiscardProof?{requireDiscardProof:true,contextId:randomUUID()}:{})}
        if(authorizeConsumer){
          authorize(next)
          requireOwner(slot,meta)
        }
        replace(slot,next)
      }
      if(special&&slot.record.special!==observed.hash)replace(slot,{...slot.record,special:observed.hash})
    })
    if(!valid(meta))fail()
    return slot.cancel.signal
  }
  function review() {
    for(const [key,slot] of slots){
      if(!slot.record||slot.dirty)continue
      const {actor,epoch}=inspect(key)
      valid({key,actor,epoch})
    }
  }
  async function drain(){
    for(;;){
      const tasks=[...slots.values()].map(s=>s.clearing).filter(Boolean)
      if(!tasks.length)return
      await Promise.all(tasks)
    }
  }
  function close(){
    closed=true
    for(const slot of slots.values()){slot.cancel.abort();slot.cleanup?.abort()}
  }
  return Object.freeze({enter,valid,clear,review,drain,close,consumer,rebind,
    retry:key=>entry(key).dirty?clear(key,true):Promise.resolve(true),
    deferred:key=>{
      const slot=entry(key)
      // A clean restart still enters its normal restore/clear protocol.
      return !!(slot.record?.requireDiscardProof&&(slot.clearing||slot.failed))
    },
    blocked:key=>entry(key).dirty,
    signal:key=>entry(key).cancel.signal})
}
