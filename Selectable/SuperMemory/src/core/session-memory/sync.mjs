import { isDeepStrictEqual } from 'node:util'
import { cell } from './state.mjs'
import { delta, fingerprint } from './index.mjs'

const file='READ_STATE.json'
const digest=value=>fingerprint(JSON.stringify(value))
export function unitOf(id,m){
  if(!id.startsWith('round:'))return id
  const no=Number(id.slice(6))
  const batch=m.ranges?m.ranges.find(r=>r.start<=no&&no<=r.end)?.batch:Math.ceil(no/m.every)
  return 'batch:'+(batch??0)
}
const empty=()=>({seq:0,through:0,seen:{},version:0,revision:null,complete:false})

// Commit both the pre- and post-image hash before replacing read state.
function publish(store,data) {
  const marker=cell(store,'READ_TX.json',null)
  const raw=store.readText(file)
  const json=JSON.stringify({...data,checksum:digest(data)})
  const after=digest(json)
  marker.write({before:digest(raw),after})
  store.writeText(file,json)
  marker.write({committed:after})
}
function read(store) {
  const raw=store.readText(file)
  const marker=cell(store,'READ_TX.json',null)
  const anchor=marker.read()
  const hash=digest(raw)
  if(anchor && anchor.committed!==hash) {
    if(hash!==anchor.before&&hash!==anchor.after)throw Error('READ_RESET_REQUIRED')
    marker.write({committed:hash})
  }
  if(raw===null)return {reader:store.key,schema:2,sources:{}}
  const {checksum,...data}=JSON.parse(raw)
  if(checksum!==digest(data)||data.reader!==store.key||![1,2].includes(data.schema)||!data.sources)
    throw Error('INVALID_READ_STATE')
  if(data.schema===2&&!anchor)throw Error('READ_RESET_REQUIRED')
  data.schema=2
  return data
}

// The caller obtains the publisher and reader from host bindings. The policy
// revision changes with every permission change. No chat text in this file.
export function openReader(store,{pageSize=32}={}) {
  if(!Number.isSafeInteger(pageSize)||pageSize<1) throw Error('PAGE_SIZE')
  // Negative decisions never reach the reader's disk. On a new policy
  // revision or after a restart they must be reviewed again.
  const denied=new Map()
  function prepare(source,policy,{persist=false,confirmation}={}) {
    if(source.key===store.key) throw Error('SELF_SYNC')
    const data=read(store)
    const m=source.inspect()
    if(m.key!==source.key) throw Error('WRONG_SOURCE')
    const state=data.sources[m.key]??empty()
    if(m.version<state.version) throw Error('STALE_SOURCE')
    const revision=policy.revision
    if(state.complete&&state.version===m.version&&state.revision===revision) return null

    const uncertain={...state.uncertain}
    const prior=state.revision===revision?state.units??{}:{}
    const last=denied.get(m.key)
    const negative=last?.revision===revision?last.hashes:{}
    const changedUnits=new Set(Object.keys(m.items).filter(key=>
      m.items[key]!==prior[key]&&m.items[key]!==negative[key]))
    for(const id of Object.keys(uncertain)) {
      const key=unitOf(id,m)
      if(Object.hasOwn(m.items,key))changedUnits.add(key)
    }
    const allowed=new Map()
    const visible={}
    const approvedUnits=new Set()
    for(const [id,hash] of Object.entries(state.seen)) {
      const key=unitOf(id,m)
      if(prior[key]&&m.items[key]===prior[key]&&!changedUnits.has(key)) {
        visible[id]=hash
        approvedUnits.add(key)
      }
    }
    if(changedUnits.size)for(const item of source.materialize(m,changedUnits)) {
      const projection=policy.project({...item,source:m.key,target:store.key},{strict:true})
      if(policy.revision!==revision){
        if(confirmation)return null
        throw Error('STALE_POLICY')
      }
      if(!projection)continue
      allowed.set(item.id,projection)
      visible[item.id]=digest(projection)
      approvedUnits.add(unitOf(item.id,m))
    }
    const negativeReview={revision,
      hashes:Object.fromEntries(Object.entries(m.items).filter(([key])=>!approvedUnits.has(key)))}
    // Review callbacks run after materialize releases the publisher lock.
    // A changed permission revision invalidates negative decisions too. Verify
    // the receipt before taking the short source lock for the final commit.
    function checked(pending) {
      if(confirmation&&(!pending?.page||
          !isDeepStrictEqual(confirmation,{...pending.page.receipt,consumed:true})))return null
      const writing=persist&&!!pending
      function apply() {
        if(policy.revision!==revision)return false
        if(writing){
          if(!confirmation)data.sources[m.key]=pending.offered
          publish(store,data)
        }
        denied.set(m.key,negativeReview)
        return true
      }
      const ok=writing&&source.commitIfCurrent
        ?source.commitIfCurrent(m,apply)
        :((!pending&&!changedUnits.size)||isDeepStrictEqual(source.inspect(),m))&&apply()
      if(ok)return pending
      if(confirmation)return null
      throw Error(policy.revision!==revision?'STALE_POLICY':'STALE_SOURCE')
    }
    // A lost ACK can leave a projection in the consumer. Re-evaluate its
    // entire batch and either redeliver or explicitly withdraw it.
    const before={...state.seen,...uncertain}
    const {read:changed,drop:missing}=delta(before,visible)
    const drop=missing.slice(0,pageSize)
    const ids=drop.length?[]:changed.slice(0,pageSize)
    const noPage=!drop.length&&!ids.length
    if(noPage&&(!state.seq||Object.keys(uncertain).length))return checked(null)
    // Retire each visible unit on ACK only once all its withdrawals and
    // updates (including retries after a lost ACK) are accounted for.
    const pendingUnits=new Set()
    for(let i=drop.length;i<missing.length;i++)pendingUnits.add(unitOf(missing[i],m))
    for(let i=ids.length;i<changed.length;i++)pendingUnits.add(unitOf(changed[i],m))
    const units=Object.fromEntries(Object.entries(m.items).filter(([key])=>
      approvedUnits.has(key)&&!pendingUnits.has(key)))
    if(noPage) {
      // A pending unit vanished, or a re-review approved exactly the same
      // projection. Refresh verified units without inventing a delivery or
      // acknowledging an expiry gap. Denied-only edits leave no new stamp.
      if(state.complete&&state.revision===revision&&isDeepStrictEqual(state.units??{},units))
        return checked(null)
      const offered={...state,version:m.version,revision,complete:true,units}
      return checked({page:null,offered})
    }
    const gap=m.first>state.through+1 ? [state.through+1,m.first-1] : null
    const complete=missing.length===drop.length && changed.length===ids.length
    const outstanding={...uncertain}
    for(const id of [...drop,...ids]) {
      delete uncertain[id]
      outstanding[id]=null
    }
    const next={...state,uncertain,lastGap:gap??state.lastGap??null,version:m.version,revision,complete,
      seen:{...state.seen},through:complete?m.last:gap?.[1]??state.through,units}
    for(const id of drop) delete next.seen[id]
    for(const id of ids) next.seen[id]=visible[id]
    next.seq++
    const receipt={reader:store.key,source:m.key,seq:next.seq,version:m.version,
      revision,token:digest([store.key,m.key,next,drop,ids,gap])}
    const page={source:m.key,updates:ids.map(id=>allowed.get(id)),drop,gap,receipt}
    data.sources[m.key]=next
    return checked({page,offered:{...state,uncertain:outstanding,complete:false}})
  }
  function next(source,policy) {
    return store.withLock(()=>prepare(source,policy)?.page??null)
  }
  // next() is a host-only preview. Use offer() before handing a page to
  // any consumer that could retain a copy even if the ACK is lost.
  function offer(source,policy) {
    return store.withLock(()=>prepare(source,policy,{persist:true})?.page??null)
  }
  function ack(source,policy,receipt) {
    if(receipt?.consumed!==true) return false
    return store.withLock(()=>!!prepare(source,policy,{persist:true,confirmation:receipt})?.page)
  }
  function stamp(source) {
    return store.withLock(()=>{
      const state=read(store).sources[source.key]
      return state&&digest(state)
    })
  }
  function current(source,policy,expected) {
    return store.withLock(()=>{
      const state=read(store).sources[source.key]
      if(!state||!state.complete||digest(state)!==expected||state.revision!==policy.revision)return false
      const manifest=source.inspect()
      if(manifest.key!==source.key||manifest.version<state.version)return false
      if(manifest.version===state.version)return state.revision===policy.revision
      // New unrelated items need not suspend an otherwise valid conversation.
      const pending=new Set(),units=new Set()
      for(const id of Object.keys(state.seen)) {
        const key=unitOf(id,manifest)
        if(!Object.hasOwn(manifest.items,key))return false
        if(state.units?.[key]===manifest.items[key])continue
        pending.add(id)
        units.add(key)
      }
      if(!pending.size)return state.revision===policy.revision
      for(const item of source.materialize(manifest,units)) {
        if(!pending.has(item.id))continue
        const safe=policy.project({...item,source:source.key,target:store.key},{strict:true})
        if(state.revision!==policy.revision||!safe||digest(safe)!==state.seen[item.id])return false
        pending.delete(item.id)
      }
      return pending.size===0&&isDeepStrictEqual(source.inspect(),manifest)&&state.revision===policy.revision
    })
  }
  function forget() {
    return store.withLock(()=>{
      const prior=read(store)
      if(Object.keys(prior.sources).length)publish(store,{...prior,sources:{}})
      denied.clear()
    })
  }
  return Object.freeze({next,offer,ack,stamp,current,forget})
}

// This is the only representation delivered to the model. The host retains
// binding keys, exact gap watermarks and read receipts outside the context.
export function forDelivery({receipt,drop,updates}) {
  return {source:digest([receipt.reader,receipt.source]).slice(0,24),
    token:receipt.token,drop:[...drop],updates:structuredClone(updates)}
}
