// Trusted callbacks only. No model output, material ACK or successful local
// eviction is evidence of an isolated provider session or of provider erasure.
import { randomUUID } from 'node:crypto'
import { assertSid } from '../config.mjs'

const check=ok=>{if(!ok)throw Error('ISOLATION_DENIED')}
const token=s=>typeof s==='string'&&s.length<=256&&!!s.trim()&&!/[\p{Cc}\p{Cf}]/u.test(s)
const key=s=>token(s)&&/^(group|private):[^\s:]+$/u.test(s)
const seat=s=>typeof s==='string'&&/^S[1-9]\d{0,4}$/u.test(s)
const version=v=>token(v)||Number.isSafeInteger(v)&&v>=0
const match=(value,expected)=>Object.keys(expected).every(k=>value[k]===expected[k])
// Exact data properties only. A getter, hidden failure field or an inherited
// success flag cannot convert a provider response into an acknowledgement.
function fields(value,allowed){
  return !!value&&Object.getPrototypeOf(value)===Object.prototype&&Reflect.ownKeys(value).every(k=>{
    const d=Object.getOwnPropertyDescriptor(value,k)
    return allowed.includes(k)&&d?.enumerable&&Object.hasOwn(d,'value')
  })
}
function exact(value,expected){
  const names=Object.keys(expected)
  return fields(value,names)&&Object.keys(value).length===names.length&&match(value,expected)
}
function sync(value){
  if(value?.then){Promise.resolve(value).catch(()=>{});check(false)}
  return value
}

const compact=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}\p{P}\p{M}]/gu,'')
const words=s=>s.replace(/\p{S}/gu,'')
function occurrences(prior,next){
  const joined=prior+next
  return {has:p=>joined.includes(p),added:p=>joined.includes(p,Math.max(0,prior.length-p.length+1))}
}
function phrases(list){
  check(Array.isArray(list)&&list.length<=16)
  return Array.from(list,s=>{
    check(token(s))
    const plain=compact(s)
    check(!!plain)
    return plain
  })
}
// Variants are trusted descriptions of the same protected fact. Pieces are
// jointly identifying, in any order. Only consider a match extended by this
// delivery, never store drafts or manufacture history from rejected messages.
export function openDisclosure(facts=[]){
  check(Array.isArray(facts)&&facts.length<=256)
  const rules=Array.from(facts,f=>{
    check(fields(f,['source','variants','pieces'])&&key(f.source))
    const variants=phrases(f.variants===undefined?[]:f.variants),pieces=phrases(f.pieces===undefined?[]:f.pieces)
    check((variants.length||pieces.length)&&pieces.length!==1&&new Set(pieces).size===pieces.length)
    return {source:f.source,variants,pieces}
  })
  return function safe(item){
    try{
      const {key:destination,text,previous=[]}=item
      check(key(destination)&&typeof text==='string'&&!!text.trim()&&text.length<=65536&&
        Array.isArray(previous)&&previous.length<=32)
      let size=0
      for(const part of previous)check(typeof part==='string'&&(size+=part.length)<=65536)
      if(!rules.length)return true
      const prior=compact(previous.join('')),next=compact(text)
      // Ignore inserted emoji for a plain phrase. Preserve them when the
      // supplied symbol itself distinguishes a hint from ordinary language.
      const plain=occurrences(words(prior),words(next)),marked=occurrences(prior,next)
      const form=p=>/\p{S}/u.test(p)?marked:plain
      const added=p=>form(p).added(p)
      return rules.every(({source,variants,pieces})=>source===destination||
        !variants.some(added)&&!(pieces.some(added)&&pieces.every(p=>form(p).has(p))))
    }catch{return false}
  }
}

const scope=({contextId,seat,target,kind})=>({contextId,seat,target,kind})
const routeFields=['contextId','seat','target','kind']
const bindingFields=[...routeFields,'key','sessionId','version']
const purposes=['input','label','persona','event','share','reply']
const deny=()=>false
const unavailable=async()=>null
const closed=Object.freeze({current:deny,review:deny,confirmIsolation:unavailable})
const closedScope=Object.freeze({current:deny,review:deny,confirmScope:unavailable})

// The resident owns this scope. It may release its own caches and durable
// grants, never request a DSH reset or claim that the provider forgot data.
export function openBridgeScope(options){
  if(options?.enabled!==true)return null
  const {resolve,reviewer,retire}=options
  if(typeof resolve!=='function'||typeof reviewer!=='function'||
     retire!==undefined&&typeof retire!=='function')return closedScope
  return boundary({resolve,reviewer,retire,facts:options.facts})
}

// resolve(query,purpose) must use the trusted assignment/authorization
// registry. For forget it must retain the ORIGINAL binding by contextId,
// independently of the current actor or a later version of the permission.
export function openIsolation(options){
  if(options?.enabled!==true)return null
  const {resolve,attest,reviewer,facts}=options
  if(![resolve,attest,reviewer].every(fn=>typeof fn==='function'))return closed
  // Explicit provider-proof diagnostics only. This contract stays strict:
  // missing evidence can never be converted into a successful attestation.
  return boundary({resolve,attest,reviewer,facts})
}

function boundary({resolve,attest,reviewer,facts,retire}){
  // Only per-target binding metadata and the last retired ID live here.
  // The trusted resolver remains responsible for durable ID uniqueness.
  const safe=openDisclosure(facts),pins=new Map(),retired=new Map()
  const lastRetired=new Map()
  function distinct(row,forget){
    if(!row.contextId)return
    const separate=other=>{
      if(other.contextId!==row.contextId)return
      if(forget)check(exact(row,other))
      else check(other.target===row.target&&other.key===row.key&&other.seat===row.seat&&other.sessionId===row.sessionId)
    }
    for(const pin of pins.values()){
      separate(pin.binding)
      for(const source of pin.sources.values())separate(source)
    }
    for(const previous of lastRetired.values())if(previous.contextId===row.contextId)check(forget&&exact(row,previous))
  }
  function grant(query,purpose){
    const row=sync(resolve(Object.freeze(query),purpose))
    check(fields(row,bindingFields)&&match(row,query))
    const {key:destination,seat:actor,target,kind,contextId,sessionId}=row
    check(key(destination)&&kind===destination.split(':')[0]&&seat(actor)&&seat(target)&&
      version(row.version)&&assertSid(sessionId)&&(token(contextId)||purpose==='review'&&contextId===undefined))
    distinct(row,purpose==='forget')
    return Object.freeze({...row})
  }
  // A preflight material review can precede allocation of a contextId.
  // Everything else, including both seat labels and the grant version, is
  // immutable for that context. Retirement never changes the original binding.
  function bind(binding,forget=false){
    const {contextId,target}=binding
    const old=pins.get(target)
    if(contextId&&retired.get(target)===contextId)
      check(forget&&exact(binding,lastRetired.get(target)))
    if(!old||!old.binding.contextId&&contextId){
      for(const entry of pins.values())if(entry!==old)check(entry.binding.key!==binding.key&&
        (!contextId||entry.binding.contextId!==contextId))
    }
    if(old){
      const {contextId:prior,...rest}=old.binding
      check((forget||!old.stopped)&&match(binding,rest)&&(!prior||!contextId||contextId===prior))
      if(!prior&&contextId)old.binding=binding
      return old
    }
    if(!retired.has(target)){check(retired.size<256);retired.set(target,undefined)}
    const entry={binding,sources:new Map()}
    pins.set(target,entry)
    return entry
  }
  // Observing a revoked grant stops reuse even if an older snapshot resurfaces.
  // A refused *text* is not a revocation and must not poison unrelated messages.
  function observe(entry,read){
    try{return read()}catch(e){if(entry)entry.stopped=true;throw e}
  }
  function inspect(key){
    const entry=[...pins.values()].find(e=>e.binding.key===key)
    return observe(entry,()=>{
      const row=grant({key},'review')
      check(pins.get(row.target)===entry&&(!row.contextId||row.contextId!==retired.get(row.target)))
      if(!entry)return row
      const {contextId,...rest}=entry.binding
      check(!entry.stopped&&match(row,rest)&&(!row.contextId||!contextId||row.contextId===contextId))
      if(contextId&&!row.contextId){
        check(exact(grant(scope(entry.binding),'current'),entry.binding))
        return entry.binding
      }
      return row
    })
  }
  function sources(entry){
    observe(entry,()=>{
      for(const {contextId,...prior} of entry.sources.values()){
        const now=inspect(prior.key)
        check(match(now,prior)&&(!contextId||contextId===now.contextId))
        if(!contextId&&now.contextId)entry.sources.set(prior.key,now)
      }
    })
  }
  function live(query,sessionId){
    const prior=pins.get(query.target)
    if(prior&&sessionId)check(prior.binding.sessionId===sessionId)
    const same=prior&&match(prior.binding,query)
    const preflight=prior&&!prior.binding.contextId&&prior.binding.seat===query.seat&&prior.binding.kind===query.kind
    const entry=observe((same||preflight)&&prior,()=>{
      const binding=grant(query,'current')
      if(sessionId)check(binding.sessionId===sessionId)
      return bind(binding)
    })
    sources(entry)
    return entry
  }
  function current(query){
    try{
      check(exact(query,scope(query)))
      live(scope(query))
      return true
    }catch{return false}
  }
  // Explicit projections provide the true source. The resident can then
  // recheck the already approved view using its destination-only envelope.
  function review(item){
    try{
      check(fields(item,['kind','key','text','previous','source','version','contextId','sourceVersion']))
      const {kind,key:destination,text,previous=[],source=destination,version,contextId,sourceVersion}=item
      check(purposes.includes(kind)&&key(source)&&(source===destination||kind==='share')&&safe(item))
      const binding=inspect(destination)
      const prior=pins.get(binding.target)
      if(prior)sources(prior)
      if(kind==='reply'){
        // Idle restore and input review can create a pin without a prompt.
        // A resident reply must belong to an authorized model request.
        if(!attest)check(prior?.confirmed===true&&binding.contextId)
        else check(prior?.confirmed!==false&&(binding.contextId||!retired.get(binding.target)))
      }
      const sourceBinding=source===destination?binding:inspect(source)
      if(source!==destination)check(sourceBinding.target!==binding.target&&
        (!sourceBinding.contextId||sourceBinding.contextId!==binding.contextId))
      check((version===undefined||version===binding.version)&&(contextId===undefined||contextId===binding.contextId)&&
        (sourceVersion===undefined||sourceVersion===sourceBinding.version))
      const event=Object.freeze({kind,key:destination,text,previous:Object.freeze([...previous]),source,
        contextId:binding.contextId,version:binding.version,sourceVersion:sourceBinding.version,binding,sourceBinding})
      check(sync(reviewer(event))===true&&exact(inspect(destination),binding)&&
        (source===destination||exact(inspect(source),sourceBinding)))
      const entry=bind(binding)
      sources(entry)
      if(source!==destination){
        check(entry.sources.has(source)||entry.sources.size<256)
        entry.sources.set(source,sourceBinding)
      }
      return true
    }catch{return false}
  }

  async function confirm(input,meta){
    let entry,signal,abort,lock
    try{
      signal=meta?.signal
      check(signal instanceof AbortSignal&&!signal.aborted)
      const {action,contextId,challenge}=input,forget=action==='forget'
      const basic={contextId,challenge,action}
      const full={...scope(input),sessionId:input.sessionId,...basic}
      check((action==='ask'||forget)&&token(contextId)&&token(challenge)&&
        (exact(input,full)||attest&&forget&&exact(input,basic)))
      const original=exact(input,basic)?basic:full
      if(original===full)assertSid(full.sessionId)
      if(forget){
        const pinned=[...pins.values()].find(e=>e.binding.contextId===contextId)
        if(pinned&&(original===basic||match(pinned.binding,{...scope(full),sessionId:full.sessionId})))
          pinned.stopped=true
        const binding=grant({contextId},'forget')
        check(original===basic||match(binding,{...scope(full),sessionId:full.sessionId}))
        entry=bind(binding,true)
        entry.stopped=true
      }else{
        entry=live(scope(full),full.sessionId)
      }
      const name=forget?'forgetting':'asking'
      check(!entry[name]&&!signal.aborted)
      lock=name
      entry[lock]=true
      if(!forget)entry.confirmed=false
      const binding=entry.binding
      if(attest){
        const request=Object.freeze({...binding,action,challenge,nonce:randomUUID()})
        const cancelled=new Promise(resolve=>{
          abort=()=>resolve(null)
          signal.addEventListener('abort',abort,{once:true})
        })
        const answer=await Promise.race([cancelled,attest(request,{signal})])
        check(exact(answer,forget?{...request,forgotten:true}:{...request,isolated:true}))
      }else if(forget&&retire){
        // A separate local authority must commit the original pin before
        // the bridge can release it. This operation is synchronous and idempotent.
        const request=Object.freeze({...binding,action,challenge,nonce:randomUUID()})
        check(exact(sync(retire(request)),{...request,retired:true}))
      }
      check(!signal.aborted&&pins.get(binding.target)===entry)
      if(forget){
        check(exact(grant({contextId},'forget'),binding)&&!signal.aborted)
        pins.delete(binding.target)
        retired.set(binding.target,contextId)
        lastRetired.set(binding.target,binding)
      }else{
        check(live(scope(full))===entry&&!signal.aborted)
        entry.confirmed=true
      }
      if(attest)return {...original,isolated:true}
      return forget?{...original,retired:true}:{...original,authorized:true}
    }catch{return null}
    finally{
      if(abort)signal.removeEventListener('abort',abort)
      if(lock)entry[lock]=false
    }
  }
  return Object.freeze(attest?{current,review,confirmIsolation:confirm}:{current,review,confirmScope:confirm})
}
