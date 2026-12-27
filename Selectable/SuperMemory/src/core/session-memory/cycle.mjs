import { threadId } from 'node:worker_threads'
import { publishSuggestion,validateSuggestion } from './advice.mjs'
import { randomUUID } from 'node:crypto'
import { cfg } from './config.mjs'
import { validateRound } from './round.mjs'
import { planEdits,openSpecial } from './edit.mjs'
import { openReader,forDelivery } from './sync.mjs'
import { cell } from './state.mjs'
import { sha256 } from './archive.mjs'

const liveLeases=new Set()

export function schedule(n,settings=cfg) {
  if(!Number.isSafeInteger(n)||n<0) throw Error('BAD_COUNT')
  if(!n) return []
  const tasks=[]
  if(n%settings.every===0) tasks.push('archive')
  if(n%settings.sync===0) tasks.push('sync')
  return tasks
}

function selectChanges(changes,book,store,expectedVersion) {
  if(Array.isArray(changes)&&!changes.length) return {special:'none'}
  const current=book.read()
  try {
    const editsExisting=changes.some(c=>c?.remove || current.entries.some(e=>e.id===c?.put?.id))
    if((editsExisting||expectedVersion!==undefined)&&current.version!==expectedVersion)
      throw Error('STALE_SPECIAL')
    const {text}=planEdits(current,changes,store.key,store.settings.maxBytes)
    return {special:'updated',changes,version:current.version,after:sha256(text)}
  } catch(e) {
    if(e.message.startsWith('SPECIAL_LIMIT')) return {special:'limit',notice:e.message}
    return {special:'rejected',notice:'特殊事件未写入，请核对事件、来源和文件完整性'}
  }
}

// One write-ahead intent per target, replayed before accepting new work.
// The persisted job is cleared only after all local updates have succeeded.
// No network call or model inference runs under the writer lock.
export function openCycle(store,{fault=()=>{},crossReadEnabled=()=>true}={}) {
  const book=openSpecial(store)
  const jobs=cell(store,'JOBS.json',null)
  const sync=cell(store,'SYNC.json',{first:0,last:0,retry:[],lease:null})
  const reader=openReader(store)
  function leaseActive(lease) {
    if(!lease) return false
    if(!Number.isSafeInteger(lease.pid)||lease.pid<=0)throw Error('INVALID_SYNC_LEASE')
    if(lease.pid===process.pid) return lease.threadId!==threadId || liveLeases.has(lease.id)
    try { process.kill(lease.pid,0); return true } catch(e){ return e.code!=='ESRCH' }
  }
  function resume() {
    const job=jobs.read()
    if(!job)return null
    const {round,total,selected}=job
    if(job.memoryPolicy)store.useSettings(job.memoryPolicy.settings)
    const existing=store.snapshot()
    if(existing.total===total-1) {
      if(!store.append(round)) throw Error('UNEXPECTED_REPLAY')
    } else {
      const last=existing.pending.at(-1)??existing.files.at(-1)?.at(-1)
      if(existing.total!==total||!last||last.id!==round.id||store.append(round))
        throw Error('CYCLE_INTEGRITY')
    }
    fault('appended')
    publishSuggestion(store,round,total,job.suggestion)
    if(job.suggestion)fault('advice')
    if(selected.special==='updated') {
      const current=book.read()
      if(current.version===selected.version) book.apply(selected.version,selected.changes)
      else if(current.version!==selected.version+1 || current.hash!==selected.after)
        throw Error('EVENT_RECOVERY_CONFLICT')
    }
    fault('special')
    const pending=sync.read()
    const since=total-(pending.anchor??0)
    const scheduled=(job.memoryPolicy?.crossReadEnabled??crossReadEnabled())===true&&since>0&&since%store.settings.sync===0
    const archive=job.lastBatch===undefined?total%store.settings.every===0:
      (store.manifest().archives.at(-1)?.batch??0)>job.lastBatch
    if(scheduled) {
      sync.write({...pending,first:pending.first||total,last:total})
    }
    fault('scheduled')
    jobs.write(null)
    return {added:true,total,archive,scheduled,
      special:selected.special,notice:selected.notice}
  }
  function complete(raw,changes=[],expectedVersion,proposal,memoryPolicy) {
    return store.withLock(()=>{
      resume()
      if(memoryPolicy)store.useSettings(memoryPolicy.settings)
      const {total,index}=store.snapshot()
      if(!raw)return {added:false,total}
      const round=validateRound(raw)
      if(round.target!==store.key)throw Error('TARGET_MISMATCH')
      if(!store.validateAppend(round)) return {added:false,total}
      const selected=selectChanges(changes,book,store,expectedVersion)
      const suggestion=validateSuggestion(round,proposal)
      jobs.write({round,total:total+1,selected,...(suggestion?{suggestion}:{}),
        ...(memoryPolicy?{memoryPolicy,lastBatch:index.archives.at(-1)?.batch??0}:{})})
      fault('intent')
      return resume()
    })
  }
  async function synchronize(sources,policy,deliver,enabled=crossReadEnabled(),readDirect) {
    if(!enabled){
      // A disabled startup read must not hold up the session. Retain all
      // reader receipts and previously consumed material across the switch.
      store.withLock(()=>{
        const due=sync.read()
        if(due.first&&!leaseActive(due.lease))sync.write({first:0,last:0,retry:[],lease:null,...anchorOf(due)})
      })
      return {pending:0,delivered:0,disabled:true}
    }
    const candidates=new Map(sources.filter(s=>s.key!==store.key).map(s=>[s.key,s]))
    // Claim a range of missed periods. A new period during delivery survives
    // cleanup, and a failed source cannot be forgotten by passing a shorter list.
    const lease={pid:process.pid,threadId,id:randomUUID()}
    const claim=store.withLock(()=>{
      const due=sync.read()
      if(!due.first)return null
      if(leaseActive(due.lease))throw Error('SYNC_BUSY')
      // An immediate retry may only revisit the failed publishers. Once
      // another normal interval is due the full current roster is eligible.
      const retry=readDirect&&due.retryThrough===due.last&&due.retry.length?
        due.retry:[...new Set([...due.retry,...candidates.keys()])]
      sync.write({...due,lease,retry})
      return {...due,retry}
    })
    if(!claim) return {pending:0,delivered:0}
    liveLeases.add(lease.id)
    // Removed seats do not hold up any remaining reader.
    const selected=readDirect?new Set(claim.retry):null
    const failed=readDirect?[]:claim.retry.filter(key=>!candidates.has(key))
    const counts=readDirect?{stage:'scan',filesRead:0,eventsRead:0,injected:0}:{}
    let delivered=0
    try {
      for(const source of candidates.values()) {
        try {
          if(readDirect){
            if(!selected.has(source.key))continue
            const r=readDirect(store,source)
            counts.filesRead+=r.filesRead
            counts.eventsRead+=r.eventsRead
            continue
          }
          // A publication can change mid-flight. Stop on a stale ACK and retry
          // later, without blocking a different publisher.
          for(let i=0; i<256; i++) {
            const page=reader.offer(source,policy)
            if(!page) break
            const evidence=await deliver(forDelivery(page))
            if(evidence?.consumed!==true || evidence.token!==page.receipt.token ||
                !reader.ack(source,policy,{...page.receipt,consumed:true})) throw Error('ACK_REQUIRED')
            delivered++
            if(i===255) throw Error('SYNC_YIELD')
          }
        } catch { failed.push(source.key) }
      }
      return {...counts,pending:failed.length,failed,delivered,from:claim.first,through:claim.last}
    } finally {
      try {
        store.withLock(()=>{
          const current=sync.read()
          if(current.lease?.id!==lease.id) throw Error('SYNC_OWNERSHIP')
          const first=failed.length?claim.first:(current.last>claim.last?claim.last+store.settings.sync:0)
          sync.write({first,last:first?current.last:0,retry:failed,lease:null,...anchorOf(current),
            ...(readDirect&&failed.length?{retryThrough:claim.last}:{}),
            ...(failed.length&&claim.initial?{initial:true}:{})})
        })
      } finally {liveLeases.delete(lease.id)}
    }
  }
  store.withLock(()=>{book.read();resume()})
  // Request a supplemental incremental read without advancing the normal
  // six-round counter, losing a failed publisher or resetting other cursors.
  function supplement(oldKey,newKey){
    if(!crossReadEnabled())return
    store.withLock(()=>{
      const due=sync.read()
      const retry=[...new Set(due.retry.map(x=>x===oldKey?newKey:x))]
      sync.write({...due,retry,first:due.first||1,last:due.last||1})
    })
  }
  // The archive cadence still uses the absolute completed total. Only this
  // reader's periodic scan is relative to its last delivered manual read.
  function anchorOf(due){return due.anchor===undefined?{}:{anchor:due.anchor}}
  function resetSync(total){
    store.withLock(()=>{
      const due=sync.read()
      if(leaseActive(due.lease)||store.snapshot().total!==total||jobs.read())throw Error('SYNC_BUSY')
      sync.write({first:0,last:0,retry:[],lease:null,anchor:total})
    })
  }
  return Object.freeze({complete,synchronize,supplement,resetSync,due:()=>sync.read().last,recover:()=>store.withLock(resume)})
}
