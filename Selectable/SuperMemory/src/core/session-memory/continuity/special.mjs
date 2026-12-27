// Host-only compaction, never a model edit. The independent reviewer must
// check both IDs, provenance, importance and any incoming links outside
// this file. Advance revision whenever that authority or evidence changes.
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { types } from 'node:util'
import { sha256 } from '../archive.mjs'
import { identity } from '../config.mjs'
import { openSpecial } from '../edit.mjs'
import { specialText } from '../special.mjs'
import { cell } from '../state.mjs'

const check=ok=>{if(!ok)throw Error('SPECIAL_DENIED')}
const hash=value=>sha256(JSON.stringify(value))
const bytes=(entries,managed)=>Buffer.byteLength(specialText(entries,managed))
const header=bytes([])
const positive=n=>Number.isSafeInteger(n)&&n>0
const pendingMarker=value=>value!=null&&(typeof value!=='object'||Object.keys(value).length>0)
function sync(value){
  if(types.isPromise(value)){Promise.resolve(value).catch(()=>{});check(false)}
  return value
}
function fields(value,required,optional=[]){
  check(value&&!types.isProxy(value)&&Object.getPrototypeOf(value)===Object.prototype&&
    required.every(k=>Object.hasOwn(value,k))&&Reflect.ownKeys(value).every(k=>{
      const d=Object.getOwnPropertyDescriptor(value,k)
      return (required.includes(k)||optional.includes(k))&&d.enumerable&&Object.hasOwn(d,'value')
    }))
}
function protectedIds(list,entries){
  check(Array.isArray(list)&&!types.isProxy(list)&&Object.getPrototypeOf(list)===Array.prototype&&
    list.length<=entries.length&&Reflect.ownKeys(list).length===list.length+1)
  const available=new Set(entries.map(e=>e.id)),ids=[]
  for(let i=0;i<list.length;i++){
    const id=Object.getOwnPropertyDescriptor(list,i)?.value
    check(available.delete(id))
    ids.push(id)
  }
  return Object.freeze(ids)
}

// Keep every first occurrence. Ignore only the assigned ID and recording
// time, never normalize, sort participants or approximate any event field.
function select(entries,protect,needed){
  const reserved=new Set(protect),first=new Map(),candidates=[]
  for(const {source,related_memory_id:ref} of entries)if(ref?.source===source)reserved.add(ref.id)
  for(const entry of entries){
    const {id,recordedAt,...details}=entry
    const {scope,kind,people,parts,related_memory_id}=details
    if(scope==='private'||related_memory_id||!['fact','behavior','preference'].includes(kind)||
      !people.length||new Set(people.map(p=>p.qq)).size!==people.length||parts[4]||
      /重要|承诺|约定|置顶|勿删|别删|不要删|请记住|别忘/u.test(parts.join('')))continue
    const key=JSON.stringify(details)
    if(!first.has(key))first.set(key,id)
    else if(!reserved.has(id))candidates.push({id,keep:first.get(key),size:bytes([entry])-header})
  }
  // Largest savings first. If even 32 removals cannot meet the requested
  // free-space floor, leave the entire file as it was.
  const removals=[]
  for(const {id,keep,size} of candidates.sort((a,b)=>b.size-a.size).slice(0,32)){
    removals.push(Object.freeze({id,keep}))
    if((needed-=size)<=0)return Object.freeze(removals)
  }
  return null
}

export function openSpecialManager(store,options){
  if(options?.enabled!==true)return null
  const {revision,review,fault}=options
  check(typeof revision==='function'&&typeof review==='function'&&(fault===undefined||typeof fault==='function'))
  const {key:target,dir}=store,[sid,kind,qq]=target.split(':'),capacityBytes=store.settings.maxBytes
  check(identity({sid,kind,qq})===target)
  const read=name=>cell(store,name,null).read()
  function idle(actor){
    check(store.key===target)
    const control=read('HANDOFF.json'),state=read('HOST_STATE.json'),anchor=read('HOST_TX.json')
    if(state!==null||anchor!==null||control!==null){
      fields(anchor,['committed'])
      fields(control,['actor','mode','epoch','nonce'])
      check(state?.schema===1&&anchor.committed===hash(state)&&control.actor===actor&&
        ['restart','release'].includes(control.mode)&&positive(control.epoch)&&
        typeof control.nonce==='string'&&/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u.test(control.nonce))
      // A destination can still be waiting for another sender's commit
      // even without local work. Only the owning host retires those markers.
      if(state.work!==null||state.pending!==null||state.freeze!==false||state.gap||state.pendingSince!=null||state.pendingId!=null||
        [state.control,state.incomingDelegates,state.groupSettlement].some(pendingMarker))throw Error('SPECIAL_BUSY')
    }
    if(read('JOBS.json')!==null||read('SYNC.json')?.lease)throw Error('SPECIAL_BUSY')
    return hash([control,anchor])
  }
  // A callback on the same handle can settle the journal and publish a
  // newer edit under our lock. Observe the files directly, without asking
  // another book reader to advance an in-flight transaction.
  function checkpoint(){
    check(store.key===target&&store.dir===dir)
    function stamp(name){
      const digest=sha256(store.readText(name))
      const s=lstatSync(join(dir,name),{bigint:true})
      check(s.isFile()&&s.nlink===1n)
      return [s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size,digest].join(':')
    }
    return hash([store.manifest().special,stamp('Special.md'),stamp('SPECIAL_TX.json')])
  }
  function authority(){
    const value=sync(revision())
    check(value===0||positive(value)||typeof value==='string'&&value.length<=256&&!!value.trim())
    return value
  }
  function compact(input){
    fields(input,['actor','target','expected','reserveBytes'],['protect'])
    const {actor,expected,reserveBytes}=input
    check(store.key===target&&input.target===target&&actor===sid&&positive(expected)&&
      positive(reserveBytes)&&reserveBytes<=capacityBytes)
    const {before,controller}=store.withLock(()=>{
      const controller=idle(actor)
      check(store.manifest().special)
      const before=openSpecial(store).read()
      if(expected!==before.version)throw Error('STALE_SPECIAL')
      return {before,controller}
    })
    const protect=protectedIds(Object.hasOwn(input,'protect')?input.protect:[],before.entries)
    const authorityVersion=authority()
    const freeBytes=capacityBytes-bytes(before.entries,before.managed)
    const unchanged=reason=>({reason,version:expected,freeBytes,removed:[]})
    if(freeBytes>=reserveBytes)return unchanged('enough-space')
    // Legacy private chats can contain origin or shareable entries.
    // Only a verified group binding can supply removal candidates.
    if(kind!=='group')return unchanged('insufficient-space')
    const removals=select(before.entries,protect,reserveBytes-freeBytes)
    if(!removals)return unchanged('insufficient-space')

    const event={operation:'compact',target,actor,version:expected,hash:before.hash,
      authorityVersion,controller,capacityBytes,reserveBytes,protect,removals}
    const digest=hash(event),challenge=randomUUID()
    const ack=sync(review(Object.freeze({...event,digest,challenge})))
    fields(ack,['approved','digest','challenge'])
    check(ack.approved===true&&ack.digest===digest&&ack.challenge===challenge)

    // The reviewer may re-enter a different writer. Fence both the review
    // and the last point before publication under the original store lock.
    function verify(){
      check(authority()===authorityVersion&&idle(actor)===controller)
      const index=store.manifest()
      if(index.key!==target||index.special?.version!==expected||index.special.hash!==before.hash||
        sha256(store.readText('Special.md'))!==before.hash)throw Error('STALE_SPECIAL')
    }
    return store.withLock(()=>{
      verify()
      const book=openSpecial(store,{fault(stage){
        if(!fault&&stage!=='prepared')return
        const current=checkpoint()
        if(fault)sync(fault(stage))
        if(stage==='prepared')verify()
        if(checkpoint()!==current)throw Error('STALE_SPECIAL')
      }})
      const removed=removals.map(r=>r.id)
      const after=book.apply(expected,removed.map(remove=>({remove})))
      return {reason:'compacted',version:after.version,freeBytes:capacityBytes-bytes(after.entries,after.managed),removed}
    })
  }
  return Object.freeze({target,compact})
}
