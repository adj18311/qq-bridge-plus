import { randomUUID } from 'node:crypto'
import { capture, contentHash, indexKey, publish, sourceIndex } from './adapter.mjs'

// Only the transport owner gets the ticket. A previous unverified interval
// stays visible even after a later interval has been reconciled successfully.
export function inboundStatus(s,withTicket=false) {
  const g=s.gap
  const warning=s.unverifiedGaps?{unverifiedGaps:s.unverifiedGaps}:{}
  if(!g)return s.unverifiedGaps?{phase:'UNVERIFIED_HISTORY',...warning}:undefined
  return {phase:g.phase,afterSeq:s.last,held:g.held.length,...warning,...(withTicket?{id:g.id}:{})}
}

function requireGap(s,id) {
  if(s.freeze)throw Error('FROZEN')
  if(!s.gap||s.gap.id!==id)throw Error('STALE_GAP')
  return s.gap
}

function startGap(s) {
  s.gap={id:randomUUID(),phase:'DISCONNECTED',held:s.gap?.held??[]}
}

// A new process cannot inherit an open connection, including on frozen boot.
export function restartInbound(s) {
  if(s.gap?.phase==='UNVERIFIED')startGap(s)
}

export function disconnect(s) {
  if(s.freeze)throw Error('FROZEN')
  if(s.gap?.phase!=='DISCONNECTED')startGap(s)
  return inboundStatus(s,true)
}

export function reconnect(s,id) {
  const g=requireGap(s,id)
  if(g.phase==='DISCONNECTED'){
    g.phase='UNVERIFIED'
    // A frame saved before this reconnect cannot prove its right boundary.
    g.firstLive=g.held.length
  }
  return inboundStatus(s,true)
}

function project(e,key,classify) {
  if(e?.key!==key)throw Error('WRONG_CHAT')
  const {msg,raw,at}=e
  const directed=classify(msg)
  if(directed===null)return null // robot echo, never an inbound anchor
  const mid=msg.messageId
  if(!(Number.isSafeInteger(mid)||typeof mid==='string'&&mid.trim()))throw Error('MISSING_SOURCE')
  // No fallback origin here. History must have a stable transport identity.
  const message=capture(key,{...msg,seq:1},raw,at)
  return {message,directed,autoSeq:true}
}

// The provider attests coverage and chronological order, including both ends.
// IDs are opaque, possibly negative and non-monotonic. Matching endpoints alone
// cannot establish that the provider supplied everything between them.
function merge(s,key,proof,classify) {
  const {held,firstLive}=s.gap
  if(proof.complete!==true||!Array.isArray(proof.events)||!proof.events.length)
    throw Error('INCOMPLETE_HISTORY')
  const left=s.recent.at(-1),fromStart=s.last===0
  if((fromStart&&proof.fromStart!==true)||(!fromStart&&!left))throw Error('GAP_BOUNDARY')
  const known=sourceIndex(s),seen=new Map()
  const positions=new Map(held.map((f,i)=>[indexKey(f.message),i]))
  const ordered=[]
  let started=fromStart,cursor=0,atRight=false
  for(const e of proof.events) {
    const frame=project(e,key,classify)
    if(!frame)continue
    const k=indexKey(frame.message),hash=contentHash(frame.message)
    if(seen.has(k)){
      if(seen.get(k)!==hash)throw Error('CONFLICTING_SOURCE')
      continue
    }
    seen.set(k,hash)
    if(!started) {
      if(k!==left[0]||hash!==left[1])throw Error('GAP_BOUNDARY')
      started=true
      continue
    }
    if(known.has(k))throw Error('GAP_BOUNDARY')
    const index=positions.get(k)
    if(index===undefined){
      ordered.push(frame)
      atRight=false
    }else{
      if(index!==cursor)throw Error('GAP_BOUNDARY')
      if(contentHash(held[index].message)!==hash)throw Error('CONFLICTING_SOURCE')
      ordered.push(held[cursor++]) // prefer the original live wake facts
      atRight=index>=firstLive
    }
  }
  if(!atRight)throw Error('GAP_BOUNDARY')
  return ordered.concat(held.slice(cursor))
}

export function resolveGap(s,key,id,proof,classify) {
  const g=requireGap(s,id)
  if(g.phase!=='UNVERIFIED')throw Error('NOT_RECONNECTED')
  const verified=proof!==null
  const frames=verified?merge(s,key,proof,classify):g.held
  const released=g.held.length
  publish(s,frames)
  if(!verified)s.unverifiedGaps=(s.unverifiedGaps??0)+1
  delete s.gap
  return {result:{verified,recovered:frames.length-released,released},
    arrivals:frames.map(f=>({seq:f.message.seq,direct:f.directed}))}
}
