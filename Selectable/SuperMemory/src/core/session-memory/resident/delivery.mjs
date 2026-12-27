import { randomUUID } from 'node:crypto'
import { sha256 } from '../archive.mjs'
import { follows } from './materials.mjs'

// Trusted adapter protocol. A model never supplies an ACK or a cache key.
// Account UTF-8 bytes at the host boundary, not estimated provider tokens.
const bytes=x=>Buffer.byteLength(JSON.stringify(x))
const hash=x=>sha256(JSON.stringify(x))
const route=(p,m)=>({contextId:m.contextId,seat:m.seat,target:p.target,kind:p.kind})
const check=v=>{if(!v)throw Error('MATERIAL_MISMATCH')}
const reusable=['style','shared','events','historyGuide']
// JSON omits undefined properties. Reserve their positions on a full
// receive so a later delta hashes in the sender's order, even after a reset.
const slots=Object.fromEntries(['history',...reusable].map(key=>[key,undefined]))
function separate(packet){
  const {history,style,shared,historyGuide,...input}=packet
  const events=input.memory?.events
  if(events!==undefined){
    input.memory={...input.memory}
    delete input.memory.events
  }
  return {input,material:{history,style,shared,events,historyGuide}}
}
function describe(binding,material){
  const info={digest:hash([binding,material]),rows:material.history.map(r=>[r.no,hash(r)])}
  for(const key of reusable)info[key]=hash([material[key]])
  return info
}
function difference(prior,next,material){
  // Keep only an unchanged suffix of the old view which is also a prefix
  // of the new view. Never infer equality from the round number alone.
  const first=prior.rows.findIndex(([n])=>n===next.rows[0]?.[0])
  let keep=first===-1?0:prior.rows.length-first
  if(keep>next.rows.length||prior.rows.slice(first<0?prior.rows.length:first)
    .some(([n,h],i)=>next.rows[i]?.[0]!==n||next.rows[i]?.[1]!==h))keep=0
  const delta={keep,append:material.history.slice(keep)}
  for(const key of reusable){
    if(prior[key]!==next[key])delta[key]=material[key]??null
  }
  return delta
}
const empty=()=>({calls:0,full:0,delta:0,rebuilds:0,unconfirmed:0,fullBytes:0,sentBytes:0})
export function openDelivery(model){
  const records=new Map()
  const counters={normal:empty(),takeover:empty(),return:empty(),restart:empty()}
  async function ask(packet,meta,phase,guard){
    const stats=counters[phase]
    const {contextId,seat,signal}=meta
    const binding=route(packet,meta)
    check(!!stats&&!!contextId&&!signal.aborted)
    const baseline=bytes({contextId,seat,packet})
    const current=()=>{check(!signal.aborted);guard()}
    current()
    if(!model.exchange){
      stats.fullBytes+=baseline
      stats.sentBytes+=baseline
      stats.calls++
      stats.full++
      return model.ask(structuredClone(packet),meta)
    }
    const key=hash(binding)
    let slot=records.get(contextId)
    if(!slot){slot={key,seq:0};records.set(contextId,slot)}
    check(slot.key===key&&!slot.busy)
    const {input,material}=separate(packet)
    const info=describe(binding,material)
    let previous=slot.confirmed
    const live=()=>{current();check(records.get(contextId)===slot)}
    delete slot.confirmed
    slot.busy=true
    try{
      for(;;){
        const seq=++slot.seq,challenge=randomUUID()
        const patch=previous?{mode:'delta',base:previous.digest,...difference(previous,info,material)}:
          {mode:'full',material}
        const frame={...binding,seq,challenge,...patch}
        stats.sentBytes+=bytes(frame)
        stats[patch.mode]++
        let confirmed=false
        try{
          const receipt=await model.exchange(structuredClone(frame),{contextId,seat,signal})
          live()
          confirmed=receipt?.accepted===true&&receipt.contextId===contextId&&receipt.challenge===challenge&&
            receipt.digest===info.digest&&receipt.seq===seq
        }finally{
          // A rejected exchange or a revoked grant settles the frame without
          // a usable receipt. Do not leave it looking permanently in flight.
          if(!confirmed)stats.unconfirmed++
        }
        if(confirmed){
          const proof={seq,challenge,digest:info.digest}
          slot.confirmed=info
          stats.fullBytes+=baseline
          stats.sentBytes+=bytes({contextId,seat,packet:input,proof})
          stats.calls++
          // A trusted adapter may have to await a second system after the
          // ACK. Keep this live guard local and outside the wire protocol.
          const options={contextId,seat,signal,proof}
          // Keep this capability local to the adapter. Neither an exchanged
          // material frame nor a user message may grant it to itself.
          if(meta.trustedStyle===true)options.trustedStyle=true
          if(model.tracksWork)options.workId=meta.workId
          if(model.needsLiveGuard===true)options.recheck=live
          return await model.ask(structuredClone(input),options)
        }
        if(!previous)throw Error('MATERIAL_UNCONFIRMED')
        // A receiver may have evicted the cache. A new full replacement
        // supersedes any late old frame and never repeats inference.
        previous=undefined
        stats.rebuilds++
      }
    }finally{slot.busy=false}
  }
  function stats(){
    const total=empty()
    for(const group of Object.values(counters))for(const key of Object.keys(total))total[key]+=group[key]
    return structuredClone({total,...counters})
  }
  return Object.freeze({ask,stats,forget:contextId=>records.delete(contextId),
    reset(contextId){const s=records.get(contextId);if(s){check(!s.busy);delete s.confirmed}}})
}

// In-process reference receiver. Reconstruct and hash the material locally.
// Plain models use the original full-packet path. Use the delta protocol only
// when the receiver can replace/evict a context and independently confirm it.
export function openMaterialReceiver(){
  const entries=new Map()
  function receive(frame,meta){
    try{
      const {contextId,seq,challenge,mode}=frame
      const binding=route(frame,meta),key=hash(binding)
      check(!meta.signal.aborted&&contextId===meta.contextId&&frame.seat===meta.seat&&
        typeof challenge==='string'&&!!challenge&&Number.isSafeInteger(seq)&&seq>0)
      const old=entries.get(contextId)
      if(old)check(old.key===key&&seq>old.seq)
      let material
      if(mode==='full')material={...slots,...structuredClone(frame.material)}
      else{
        check(mode==='delta'&&old&&old.digest===frame.base&&seq===old.seq+1)
        const {keep,append}=frame
        check(Number.isSafeInteger(keep)&&keep>=0&&keep<=old.material.history.length&&Array.isArray(append))
        const rows=old.material.history
        material={...old.material,history:[...rows.slice(rows.length-keep),...structuredClone(append)]}
        for(const name of reusable)
          if(Object.hasOwn(frame,name))material[name]=structuredClone(frame[name]??undefined)
      }
      check(Array.isArray(material.history)&&Array.isArray(material.shared)&&
        material.history.every((r,i,rows)=>Number.isSafeInteger(r.no)&&r.no>0&&follows(r,rows[i-1])))
      const digest=hash([binding,material])
      entries.set(contextId,{seq,key,digest,material,challenge})
      return {accepted:true,contextId,seq,challenge,digest}
    }catch{return {accepted:false}}
  }
  function take(packet,meta){
    const entry=entries.get(meta.contextId)
    const {proof}=meta
    check(!meta.signal.aborted&&entry&&entry.key===hash(route(packet,meta))&&
      entry.challenge&&entry.challenge===proof?.challenge&&entry.seq===proof.seq&&entry.digest===proof.digest)
    delete entry.challenge
    const {history,style,shared,events,historyGuide}=entry.material
    const full={...packet,history,style,shared}
    if(historyGuide!==undefined)full.historyGuide=historyGuide
    if(events!==undefined)full.memory={...packet.memory,events}
    return structuredClone(full)
  }
  function forget({contextId,challenge},{signal}){
    if(signal.aborted)return null
    entries.delete(contextId)
    return {cleared:true,contextId,challenge}
  }
  return Object.freeze({receive,take,forget,reset:id=>entries.delete(id),size:()=>entries.size})
}
