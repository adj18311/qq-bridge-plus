import { openSource, fingerprint } from './index.mjs'
import { openDirectReads } from './direct-read.mjs'
import { openReader } from './sync.mjs'

const digest=s=>fingerprint(JSON.stringify(s))
const scopeOf=(key,actor,epoch)=>digest([key,actor,epoch])
const within=async(ms,task)=>{
  let timer
  const controller=new AbortController()
  try{
    const expired=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},ms)})
    return await Promise.race([expired,task(controller.signal)])
  }finally{clearTimeout(timer)}
}

// Each model context is bound to one owner, controller and handoff generation.
// The configured bridge reads Markdown on the existing cycle. The callback
// adapter below is retained for independent consumers of the low-level API.
export function openContexts({stores,policy,consume,discard,deliveryTimeoutMs=15000,onInvalidate,onSync,directCrossRead,crossReadEnabled}) {
  if(!Number.isSafeInteger(deliveryTimeoutMs)||deliveryTimeoutMs<1)throw Error('BAD_DELIVERY_TIMEOUT')
  const jobs=new Map(),scenes=new Map(),running=new Set()
  const direct=directCrossRead&&openDirectReads({stores,enabled:crossReadEnabled,current:directCrossRead,onSync})
  const enabled=!!direct||typeof consume==='function'&&typeof policy?.project==='function'
  const sources=direct?stores.slice():enabled?stores.map(openSource):[]
  let stopped=false

  function reset(key) {scenes.delete(key)}
  function invalidate(scene) {
    scene.blocked=true
    scene.mustDiscard=true
    scene.cache.clear()
    onInvalidate?.(scene.key)
    return false
  }
  function ready({key,actor,epoch}){
    if(stopped)return false
    const scene=scenes.get(key)
    if(!scene)return true
    if(scene.scope!==scopeOf(key,actor,epoch)||scene.blocked)return false
    try {
      if(scene.revision!==policy.revision)return invalidate(scene)
      for(const [source,stamp] of scene.accepted){
        const reader=scene.reader
        if(!reader.current(source,policy,stamp))return invalidate(scene)
      }
      return true
    }catch{return invalidate(scene)}
  }
  function withdrawSource(sourceKey){
    direct?.withdraw(sourceKey)
    for(const scene of scenes.values()){
      if(scene.pendingSource===sourceKey||[...scene.accepted.keys()].some(item=>item.key===sourceKey))
        invalidate(scene)
    }
  }
  function view(key){
    const scene=scenes.get(key)
    if(!scene||!ready(scene))return []
    return structuredClone([...scene.cache.values()])
  }
  async function run(key,store,channel,enabledForTurn) {
    if(!enabled||stopped)return
    const {actor,epoch,ready:isReady,frozen}=channel.status()
    if(!isReady||frozen)return
    if(direct){
      let audit
      try{
        const result=await channel.synchronize(sources,policy,null,enabledForTurn,direct.scan)
        if(result.through)audit=result
        return result
      }catch{
        audit={stage:'scan',filesRead:0,eventsRead:0,injected:0,pending:1}
        return audit
      }finally{
        if(audit)try{onSync?.(key,audit)}catch{/* A log cannot pause a chat. */}
      }
    }
    const scope=scopeOf(key,actor,epoch)
    const scene=scenes.get(key)??{key,actor,epoch,scope,cache:new Map(),reader:openReader(store),
      accepted:new Map(),blocked:false,mustDiscard:false,revision:policy.revision}
    if(scene.scope!==scope)return
    scenes.set(key,scene)
    const current=()=>!stopped&&scenes.get(key)===scene&&channel.status().epoch===epoch
    // Invalidated context must have been discarded by the consumer, not just
    // removed from our own cache, before reusing this generation for speech.
    if(scene.mustDiscard) {
      if(typeof discard!=='function'||await within(deliveryTimeoutMs,signal=>discard({scope,key,actor,epoch,signal}))!==true||
        !current())return
      scene.accepted.clear()
      scene.mustDiscard=false
    }
    scene.blocked=true
    const candidate=new Map(scene.cache)
    const accepted=new Map(scene.accepted)
    let audit
    try {
      const outcome=await channel.synchronize(sources,policy,async page=>{
        const source=sources.find(x=>digest([store.key,x.key]).slice(0,24)===page.source)
        if(!source)throw Error('INVALID_SOURCE')
        if(!current())throw Error('STALE_CONTEXT')
        scene.pendingSource=source.key
        const response=await within(deliveryTimeoutMs,signal=>consume(structuredClone(page),{scope,key,actor,epoch,signal}))
        if(!current()||response?.token!==page.token||response.consumed!==true)throw Error('UNCONFIRMED')
        if(scene.mustDiscard)throw Error('STALE_CONTEXT')
        scene.pendingSource=null
        for(const id of page.drop)candidate.delete(page.source+'/'+id)
        for(const item of page.updates)candidate.set(page.source+'/'+item.id,{...item,source:page.source})
        accepted.set(source,true)
        scene.accepted.set(source,true)
        return {consumed:true,token:page.token}
      },enabledForTurn)
      if(!current())return
      if(outcome.pending){
        audit=outcome
        // The consumer may already hold a confirmed page from another source.
        // Preserve that page and its source behind the blocked gate. The retry
        // will only redeliver missing pages, then validate every source again.
        scene.cache=candidate
        scene.accepted=accepted
        return outcome
      }
      for(const [source] of accepted){
        const stamp=scene.reader.stamp(source)
        if(!stamp||!scene.reader.current(source,policy,stamp)){
          audit=null
          return invalidate(scene)
        }
        accepted.set(source,stamp)
      }
      scene.accepted=accepted
      scene.cache=candidate
      scene.revision=policy.revision
      scene.blocked=false
      audit=outcome
      return outcome
    }catch{
      audit=null
      if(current())invalidate(scene)
      return {pending:1}
    }finally{
      // Observe the final decision here. Wrapping channel.synchronize in a
      // second async function delays reopening an otherwise idle reader.
      if(audit===null||audit?.through){
        try{onSync?.(key,audit)}catch{/* Audit failure must not hold an authorized reader. */}
      }
    }
  }
  function schedule(key,store,channel,enabledForTurn) {
    if(!enabled||stopped)return Promise.resolve()
    const previous=jobs.get(key)??Promise.resolve()
    const pending=previous.then(()=>run(key,store,channel,enabledForTurn)).catch(()=>{
      const scene=scenes.get(key)
      if(scene)invalidate(scene)
      return {pending:1}
    })
    jobs.set(key,pending)
    running.add(pending)
    pending.finally(()=>{running.delete(pending);if(jobs.get(key)===pending)jobs.delete(key)})
    return pending
  }
  function rebind(key,previous,store){
    if(stopped||jobs.has(key))throw Error('CONTEXT_BUSY')
    if(enabled){
      const index=sources.findIndex(x=>x.key===previous)
      if(index<0)throw Error('STALE_BINDING')
      sources[index]=direct?store:openSource(store)
      direct?.replace(key,store)
    }
    reset(key)
    withdrawSource(previous)
  }
  function manual(key,channel,deliver){
    if(!direct||stopped||typeof deliver!=='function')throw Error('UNAVAILABLE')
    if(jobs.has(key))return {status:'BUSY',shared:[],hint:'自动交叉读取正在进行，间隔未重置。'}
    return direct.manual(key,channel,deliver)
  }
  return Object.freeze({schedule,ready,view,reset,withdrawSource,rebind,offer:direct?.offer,manual,
    running:key=>jobs.has(key),
    blocked:key=>scenes.get(key)?.blocked===true,
    drain:async()=>{while(running.size)await Promise.all([...running])},
    close(){stopped=true;scenes.clear();direct?.close()}})
}
