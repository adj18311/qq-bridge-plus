import { beforeEnsure,enabled,prepareProject,projectRoot } from './continuity/super-start.mjs'
import { assertQQ, assertSid } from './config.mjs'
import { openBridgeRuntime, validateRuntime } from './runtime.mjs'

// Installation is a process-local capability for a trusted launcher. A chat,
// environment variable or config file cannot supply a review policy.
let plan
export function installProjectMemory(options) {
  if(options?.enabled!==true||plan)throw Error('BAD_INSTALLATION')
  plan=Object.freeze({...options,keys:Object.freeze([...options.keys])})
}
export function projectMemoryPlan(){return plan}

// A high-level Desktop launcher must know the stores before it can bind
// the people, policy and memory adapters. Reuse the exact preflight once.
export const preparedLaunch=Symbol('prepared SuperMemory launch')
export async function bindProject(options,bridge,ids) {
  const keys=[...options.keys]
  if(!keys.includes('private:'+assertQQ(bridge.ownerQQ))||new Set(keys).size!==keys.length||
     keys.some(k=>typeof k!=='string'||!/^(group|private):[1-9]\d*$/.test(k)))throw Error('BAD_SCOPE')
  if(await bridge.prepare()!==true||keys.some(k=>bridge.allowed(k)!==true))throw Error('FORBIDDEN')
  const before=beforeEnsure(options,bridge,keys)
  const expected=new Map()
  for(const key of keys) {
    if(bridge.allowed(key)!==true)throw Error('FORBIDDEN')
    // For already bound Desktop seats, verify the exact registry entry now.
    // Run the potentially slow provisioning/selection check in its own slot.
    const known=ids&&options.superMemory?.prepareSeat&&bridge.session(key)
    expected.set(key,assertSid(known||await bridge.ensure(key)))
  }
  for(const [key,sid] of expected)
    if(bridge.allowed(key)!==true||bridge.session(key)!==sid)throw Error('STALE_BINDING')
  if(ids&&keys.some((k,i)=>expected.get(k)!==ids[i]))throw Error('SUPER_DESKTOP_BINDING')
  const prepared=await prepareProject(options,bridge,expected,before)
  return {prepared,keys,expected}
}

export async function startProjectMemory(options,bridge) {
  if(options?.enabled!==true)return null
  if(enabled(options))options={...options,root:projectRoot(options)}
  validateRuntime(options,bridge)
  const {prepared,keys,expected}=options[preparedLaunch]??await bindProject(options,bridge)
  let runtime
  try {
    if(prepared&&(options.keys.length!==keys.length||keys.some((key,i)=>key!==options.keys[i]||
       bridge.allowed(key)!==true||bridge.session(key)!==expected.get(key))))throw Error('STALE_BINDING')
    runtime=openBridgeRuntime({...options,keys},bridge,prepared)
    if(prepared&&options.deferSuperAlerts!==true)await prepared.public.notify()
    // A trusted launcher can retain the runtime. Drivers still require an
    // active, authenticated login when started after the connection handshake.
    await options.onReady?.(runtime)
    return runtime
  } catch(error) {
    if(runtime){runtime.close();await runtime.drain()}
    else prepared?.close()
    throw error
  }
}

const failed=()=>({status:'failed'})
const validId=id=>(typeof id==='string'||Number.isSafeInteger(id))&&/^-?[1-9]\d*$/.test(String(id))

// Each approved item gets one attempt on the existing serialized send path.
// An exception after handing a frame to OneBot is not proof of non-delivery.
export function projectSender(service) {
  return (draft,stillAllowed)=>service.enqueue(async()=>{
    const {key,sourceKey,text,replyToSeq,replyToMessageId}=draft
    const [kind,qq]=key.split(':')
    const {maxMessageChars,maxSendPerMinute,maxSendPerHour}=service.limits()
    if(!text?.trim()||text.length>Math.max(1,Number(maxMessageChars)||500)||
      (replyToSeq!=null&&!validId(replyToMessageId))||
      service.check(draft)!==true||service.review(text)!==true||stillAllowed()!==true)return failed()
    const times=service.budget(draft.delegate?sourceKey:key)
    const now=Date.now()
    const full=(limit,window)=>Number(limit)>0&&times.filter(t=>now-t<window).length>=Number(limit)
    if(full(maxSendPerMinute,60000)||full(maxSendPerHour,3600000))return failed()
    for(let i=times.length-1;i>=0;i--)if(now-times[i]>=3600000)times.splice(i,1)
    times.push(now)
    // An ambiguous receipt must still consume budget.
    const data=await service.transport(kind,qq,text,replyToSeq==null?null:replyToMessageId)
    if(!validId(data?.message_id))return null
    const at=Date.now()
    const receipt={status:'sent',messageId:String(data.message_id),at,name:String(service.name()||'助手')}
    try{service.record(key,text,at)}catch{service.fault?.({key,code:'SEND_METADATA_FAILED'})}
    return receipt
  })
}
