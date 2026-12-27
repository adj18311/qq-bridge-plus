// A registry is local to its destination. Only the host sees session IDs,
// native person keys and approval references. The resident still assigns
// its own short pseudonyms and applies privacy review to both display fields.
import { identity,assertQQ,assertSid } from '../config.mjs'
import { sha256 } from '../archive.mjs'

const check=value=>{if(!value)throw Error('PEOPLE_BINDING')}
function sync(value){
  if(value?.then){Promise.resolve(value).catch(()=>{});throw Error('PEOPLE_ASYNC')}
  return value
}
export function bindPeople(options,settings){
  if(options?.enabled!==true||settings?.enabled!==true)return options
  const {ids,registries:initial,onRegistry}=settings,{keys,policy:base,allow}=options
  check(Array.isArray(keys)&&keys.length&&new Set(keys).size===keys.length&&
    Array.isArray(ids)&&keys.length===ids.length&&new Set(ids).size===ids.length&&
    Array.isArray(initial)&&initial.length&&options.reviewPerson===undefined&&
    (onRegistry===undefined||typeof onRegistry==='function')&&
    [base?.project,base?.maySend,allow].every(fn=>typeof fn==='function'))
  // A caller may reuse or clear its startup array after binding. Approval
  // checks must always traverse our own ordered set of verified stores.
  const registries=initial.slice()
  const actors=new Set(ids.map(assertSid)),routes=new Map()
  for(const [index,key] of keys.entries()){
    const [kind,qq]=key.split(':')
    check(key===kind+':'+qq)
    routes.set(identity({sid:ids[index],kind,qq}),key)
  }
  const scopes=new Map()
  for(const registry of registries){
    const target=registry?.target
    check(routes.has(target)&&!scopes.has(target)&&typeof registry.reviewPerson==='function')
    scopes.set(target,registry)
  }

  // The consumer ledger already fences prompts, late model output and sends
  // on a changed policy revision. Include current grants, expiry and changes
  // to base recognize permission. A lost grant stays invalid after regrant.
  // At most one entry per actor and target, with no person keys or profiles.
  const used=new Map()
  // People grants are local to a destination. Rotating its identity must
  // not revoke an unrelated in-flight decision. Keep its last revision
  // component during handover, then watch the replacement for changes.
  // The replaced context itself is discarded before this boundary.
  const held=new Set(),anchors=new Map()
  function component(registry){
    const target=registry.target,anchor=anchors.get(registry)
    if(held.has(registry))return anchor.baseline
    const stamp=sync(registry.revision)
    check(scopes.get(target)===registry&&typeof stamp==='string'&&/^[a-f0-9]{64}$/u.test(stamp))
    if(anchor?.initial===stamp)return anchor.baseline
    anchors.delete(registry)
    return [target,stamp]
  }
  function detach({old,previous,index}){
    const registry=registries[index]
    check(scopes.get(old.key)===registry)
    anchors.set(registry,{baseline:component(registry)})
    held.add(registry)
    settings.revoke?.(old)
    actors.delete(previous)
    for(const [id,query] of used)if(query.actor===previous||query.target===old.key)used.delete(id)
  }
  let losses=0,checking=false
  function revision(){
    check(!checking)
    checking=true
    try{
      for(const [key,query] of used){
        if(sync(allow({...query}))!==true){
          used.delete(key)
          check(Number.isSafeInteger(++losses))
        }
      }
      const baseVersion=sync(base.revision)
      check(typeof baseVersion==='string'&&!!baseVersion.trim())
      const stamped=registries.map(component)
      return sha256(JSON.stringify(['people-v1',baseVersion,stamped,losses]))
    }finally{checking=false}
  }
  revision()
  settings.register?.(({old,store,previous,next,key,index})=>{
    const registry=settings.peopleFor(store)
    const prior=registries[index]
    check(routes.get(old.key)===key&&scopes.get(old.key)===prior&&registry.target===store.key)
    const initial=sync(registry.revision)
    return ()=>{
      if(held.delete(prior)){
        anchors.set(registry,{initial,baseline:anchors.get(prior).baseline})
        anchors.delete(prior)
      }else settings.revoke?.(old)
      actors.delete(previous)
      actors.add(next)
      if(old.key!==store.key){routes.delete(old.key);scopes.delete(old.key)}
      routes.set(store.key,key)
      scopes.set(store.key,registry)
      registries[index]=registry
      onRegistry?.(index,registry)
      for(const [id,query] of used)if(query.actor===previous||query.target===old.key)used.delete(id)
    }
  },detach)
  function reviewPerson({actor,target,personKey}){
    try{
      const registry=scopes.get(target)
      if(!registry||held.has(registry)||!actors.has(actor))return
      const before=revision(),query={actor,target,key:routes.get(target),operation:'recognize'}
      if(sync(allow({...query}))!==true)return
      const answer=sync(registry.reviewPerson({actor,target,personKey:assertQQ(personKey)}))
      if(!answer||answer.risk!=='public'||answer.allow?.length!==1||answer.allow[0]!==target)return
      const display={risk:'public',allow:[target],label:answer.label,relationship:answer.relationship}
      used.set(actor+'|'+target,query)
      if(revision()===before)return display
    }catch{/* Missing authority or an invalid person means no profile. */}
  }
  function stable(call,fallback,strict=false){
    try{
      const before=revision(),value=sync(call())
      if(before===revision())return value
    }catch{/* A failed recheck cannot approve the old material. */}
    if(strict)throw Error('PEOPLE_CHANGED')
    return fallback
  }
  const policy=Object.freeze({
    get revision(){return revision()},
    project:(item,opts)=>stable(()=>base.project(item,opts),null,opts?.strict===true),
    maySend:draft=>stable(()=>base.maySend(draft),false)===true,
    maySendBatch:(draft,items)=>stable(()=>base.maySendBatch===undefined||
      sync(base.maySendBatch(draft,items))===true,false)===true
  })
  return Object.freeze({...options,keys:Object.freeze([...keys]),guardPeopleRevision:true,policy,reviewPerson})
}
