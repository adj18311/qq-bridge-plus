import { randomUUID } from 'node:crypto'
import { sha256 } from './archive.mjs'
import { cell } from './state.mjs'
import { assertQQ } from './config.mjs'

const validSeq=n=>Number.isSafeInteger(n)&&n>0
const digest=x=>sha256(JSON.stringify(x))
export const indexKey=m=>digest(m.id)
export const contentHash=m=>digest([m.uid,m.text])

// The normal Desktop path supplies no capability and creates no files.
export function activateOffline(options) {
  if(options?.enabled!==true)return null
  if(options.mode!=='offline'||typeof options.open!=='function')throw Error('OFFLINE_ONLY')
  return options.open()
}

export function capture(key,msg,raw,at,origin) {
  if(!/^(group|private):[1-9]\d*$/.test(key)||!validSeq(msg.seq)||
      !validSeq(at)||at>8640000000000000||typeof raw!=='string')throw Error('MISSING_SOURCE')
  if(msg.userId!=null&&typeof msg.userId!=='string'&&!Number.isSafeInteger(msg.userId))
    throw Error('INVALID_SENDER')
  const uid=msg.userId==null?null:assertQQ(String(msg.userId))
  const [type,peer]=key.split(':')
  if(type==='private'&&peer!==uid)throw Error('WRONG_PARTICIPANT')
  const known=msg.messageId!=null&&String(msg.messageId).trim()!==''
  if(!known&&!origin)throw Error('MISSING_SOURCE')
  const mid=known?String(msg.messageId):'@'+origin+'/'+msg.seq
  if(known&&(mid.startsWith('@')||mid.length>256||/[\r\n]/.test(mid)))throw Error('INVALID_MESSAGE_ID')
  return {id:key+':'+mid,at,uid,name:String(msg.sender??''),text:raw,
    ...(uid===null?{unlinked:true}:{})}
}

// Before/after digests distinguish a torn write from losing an entire inbox.
// The commit marker contains no chat text or file paths.
function anchoredState(store) {
  const anchor=cell(store,'HOST_TX.json',null)
  const file=cell(store,'HOST_STATE.json',null)
  function read() {
    const a=anchor.read(),s=file.read(),hash=digest(s)
    if(!a&&s===null)return null
    if(!a||![a.committed,a.before,a.after].includes(hash))throw Error('HOST_STATE_INTEGRITY')
    if(a.committed!==hash)anchor.write({committed:hash})
    if(s!==null&&s.schema!==1)throw Error('HOST_STATE_INTEGRITY')
    return s
  }
  function write(value,before) {
    const after=digest(value)
    anchor.write({before,after})
    try {
      file.write(value)
      anchor.write({committed:after})
    } catch (error) {
      // A rename can succeed before an I/O error is reported. Read back and
      // seal under the same lock. Only the exact committed result may wake
      // waiters. An old, missing or unverifiable state must still fail.
      if(digest(read())!==after)throw error
    }
  }
  return {read,write}
}

export function openInbox(store) {
  const key=store.key.split(':').slice(1).join(':')
  const disk=anchoredState(store)
  store.withLock(()=>{
    if(disk.read()!==null)return
    const {seq,total}=store.snapshot()
    const initial={schema:1,origin:randomUUID(),last:seq,readThroughSeq:seq,completed:total,
      recent:[],unread:[],work:null,pending:null,freeze:false}
    disk.write(initial,digest(null))
  })
  function transaction(fn) {
    return store.withLock(()=>{
      const state=disk.read()
      if(!state)throw Error('HOST_STATE_INTEGRITY')
      const before=digest(state)
      const result=fn(state)
      if(result?.then)throw Error('ASYNC_IN_TRANSACTION')
      if(before!==digest(state))disk.write(state,before)
      return structuredClone(result)
    })
  }
  function ingestBatch(batch) {
    return transaction(s=>ingestFrames(s,key,batch))
  }
  return Object.freeze({store,key,transaction,ingestBatch,
    ingest:(msg,raw,at)=>ingestBatch([{msg,raw,at}])[0],
    takeSnapshot:()=>transaction(s=>s)})
}

export function sourceIndex(s) {
  const known=new Map(s.recent)
  for(const m of [...s.unread,...(s.work?.input??[])])known.set(indexKey(m),contentHash(m))
  return known
}

// Delivery sequence numbers are local to the inbox. A buffered capture does
// not consume its number until any missing inputs have been placed before it.
export function publish(s,frames) {
  if(s.wakeDirected?.at(-1)>s.last)
    s.wakeDirected=s.wakeDirected.filter(seq=>seq<=s.last)
  for(const {message:m,directed,autoSeq,fingerprint} of frames){
    if(autoSeq)m.seq=s.last+1
    if(!validSeq(m.seq)||m.seq<=s.last)throw Error('STALE_SEQUENCE')
    if(directed)(s.wakeDirected??=[]).push(m.seq)
    s.last=m.seq
    s.anchorId=m.id
    s.unread.push(m)
    s.recent.push(fingerprint??[indexKey(m),contentHash(m)])
  }
  s.recent=s.recent.slice(-2048)
}

export function ingestFrames(s,key,batch,{fromBasic=false}={}) {
  if(s.freeze)throw Error('FROZEN')
  const known=sourceIndex(s)
  for(const {message:m} of s.gap?.held??[])known.set(indexKey(m),contentHash(m))
  let last=s.gap?.held.at(-1)?.message.seq??s.last
  const ready=[]
  const returned=new Set()
  const results=batch.map(({msg,raw,at,directed,autoSeq=false,replay})=>{
    const seq=autoSeq?last+1:msg.seq
    const m={...capture(key,{...msg,seq},raw,at,s.origin),seq}
    if(fromBasic&&replay){
      if(typeof replay!=='string'||!replay.startsWith(key+':'))throw Error('BAD_BASIC_BACKLOG')
      m.id=replay
    }
    const k=indexKey(m),hash=contentHash(m)
    if(fromBasic&&replay&&Object.hasOwn(s.basicTransfers??{},k)){
      if(s.basicTransfers[k]!==hash||known.has(k)&&known.get(k)!==hash)throw Error('CONFLICTING_SOURCE')
      delete s.basicTransfers[k]
      if(!Object.keys(s.basicTransfers).length)delete s.basicTransfers
      returned.add(k)
      known.delete(k)
    }else if(fromBasic&&replay&&!known.has(k)){
      throw Error('BAD_BASIC_BACKLOG')
    }
    if(known.has(k)){
      if(known.get(k)!==hash)throw Error('CONFLICTING_SOURCE')
      return {added:false}
    }
    if(seq<=last)throw Error('STALE_SEQUENCE')
    last=seq
    known.set(k,hash)
    const frame={message:m,directed:directed===true,autoSeq}
    if(s.gap){
      s.gap.held.push(frame)
      return {added:false,held:true}
    }
    // Only the immediate path reuses these digests. Held entries are
    // rechecked when released and need no extra metadata on disk.
    ready.push({...frame,fingerprint:[k,hash]})
    return {added:true,message:m}
  })
  if(returned.size)s.recent=s.recent.filter(([id])=>!returned.has(id))
  if(ready.length)publish(s,ready)
  return results
}
