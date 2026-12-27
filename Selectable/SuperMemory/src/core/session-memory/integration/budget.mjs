import { randomBytes,randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { assertSid } from '../config.mjs'
import { sha256 } from '../archive.mjs'
import { checkedPacket,compose } from '../continuity/desktop-prompt.mjs'
import { optionalEventFormat } from './format.mjs'
import { historyGuide } from '../resident/materials.mjs'
const check=(ok,code='INPUT_CAPACITY')=>{if(!ok)throw Error(code)}
const positive=n=>Number.isSafeInteger(n)&&n>0
const hash=v=>sha256(JSON.stringify(v))
const planned=new WeakMap()
const marker=()=>Array.from(randomBytes(20),b=>String.fromCharCode(65+b%26)).join('')
const grams=s=>{
  const normalized=s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'')
  const result=new Set()
  // Never match a prefix/suffix of a number. Keep ordinal units in the
  // token so an episode and a page with the same number are not a match.
  for(const part of normalized.replace(/第(?=\p{Nd})/gu,'').match(/\p{Nd}+[轮期次页号册集卷章节]?|[^\p{Nd}]+/gu)??[]){
    if(/\p{Nd}/u.test(part)){result.add(part);continue}
    for(let i=1;i<part.length;i++)result.add(part.slice(i-1,i+1))
  }
  return result
}
function rank(events,input,limit){
  if(!limit)return []
  const queries=input.map(m=>grams(m.text))
  const recent=input.some(m=>/还记得|记得吗|回忆|最近那件|刚才那件|上次的事/u.test(m.text))
  return events.map((e,i)=>{
    const words=grams(e.parts.join(' '))
    let score=0
    for(const query of queries)for(const pair of query)if(words.has(pair))score++
    return {i,score}
  }).sort((a,b)=>b.score-a.score||b.i-a.i).slice(0,limit)
    .filter((x,i)=>x.score>0||recent&&i===0).map(x=>x.i)
}
const canonical=(p,ids)=>p.memory?.events?{...p,memory:{...p.memory,
  events:ids.toSorted((a,b)=>a-b).map(i=>p.memory.events[i])}}:p

// Plan an entire turn before the first request. A page never splits a
// message, event or reply pair. Size both persona variants with the real
// serializer. A new trial ID has the same UTF-8 length as this placeholder.
export function planInput(raw,{maxBytes=65536,maxContextBytes=2097152,limitEvents=6,forced=true,
  seat,sessionId,synthetic=false,prepare}={}){
  check(positive(maxBytes)&&maxBytes<=2097152&&positive(maxContextBytes)&&
    Number.isSafeInteger(limitEvents)&&limitEvents>=0&&typeof forced==='boolean'&&
    /^S[1-9]\d{0,4}$/.test(seat)&&assertSid(sessionId)&&typeof synthetic==='boolean')
  const p=checkedPacket(raw),events=p.memory?.events??[],scope={target:p.target,kind:p.kind,seat}
  const indices=forced?events.map((_,i)=>i):rank(events,p.input,limitEvents)
  let omitted=events.length-indices.length
  const base={seat,sessionId,trial:'D52-'+'0'.repeat(32),synthetic}
  const extra=prepare?.(structuredClone(p),Object.freeze(scope))
  if(extra?.then){Promise.resolve(extra).catch(()=>{});check(false)}
  check(extra===undefined||extra&&Object.getPrototypeOf(extra)===Object.prototype&&
    !Object.hasOwn(extra,'restore')&&!Object.hasOwn(extra,'selection'))
  function measure(packet,extra,final,number){
    if(Buffer.byteLength(JSON.stringify(packet))>2097152)return null
    const request={...base,prepare:()=>extra}
    const full=compose(packet,{...request,sameRole:false}).metrics
    const warm=packet.reminder?compose(packet,{...request,sameRole:true}).metrics:full
    const bytes=Math.max(full.bytes,warm.bytes)
    return bytes<=maxBytes?{packet,extra,bytes,final,number}:null
  }
  function finish(pages){
    const bytes=pages.reduce((n,page)=>n+page.bytes,0)
    check(bytes<=maxContextBytes&&pages.length<=4096)
    const result={pages,bytes,omitted,forced,seat,target:p.target}
    planned.set(result,hash(result))
    return result
  }
  const notes=()=>({...extra,...(omitted?{selection:{omitted,partial:true}}:{})})
  function final(packet,restore,available=maxContextBytes){
    const info=restore?{...notes(),restore}:omitted?notes():extra
    const n=(restore?.count??0)+1
    const full=measure(packet,info,true,n)
    if(full&&full.bytes<=available)return full
    // Only omit our own constant schema note. No role, history, current
    // message, evidence, disclosure check or arbitrary prepare hook is lost.
    if(optionalEventFormat(info?.eventFormat)){
      const {eventFormat,...rest}=info
      const reduced=measure(packet,rest,true,n)
      if(reduced&&reduced.bytes<=available)return reduced
    }
    return null
  }
  let chosen=canonical(p,indices)
  for(;;){
    const single=final(chosen)
    if(single)return finish([single])
    if(forced||!indices.length)break
    // Keep the best matches, never discard required history or a new message.
    indices.length=Math.floor(indices.length/2)
    omitted=events.length-indices.length
    chosen=canonical(p,indices)
  }
  const pages=[],batch=marker()
  const entries=[...p.history.map(value=>['history',value]),...p.shared.map(value=>['shared',value]),
    ...(chosen.memory?.events??[]).map(value=>['events',value])]
  check(entries.length>0)
  const assemble=(items,ack)=>{
    const history=[],shared=[],events=[],by={history,shared,events}
    for(const [key,value] of items)by[key].push(value)
    const packet={target:p.target,kind:p.kind,input:[{name:'资料恢复',addressed:false,text:
      '本页只供恢复上下文。请将本页 extra.restore.ack 原样填入 reply，不发言、不提出其他建议。'}],
      history,shared,...(history.length?{historyGuide}:{}),
      ...(events.length?{memory:{choices:['ordinary'],events}}:{})}
    const number=pages.length+1
    return measure(packet,{restore:{batch,number,ack}},false,number)
  }
  let offset=0
  while(offset<entries.length){
    check(pages.length<4095)
    const ack=marker()
    // Use a bounded prefix before binary search. A very large file must
    // not be encoded once for every single row.
    let upper=offset,rough=0
    while(upper<entries.length&&rough<maxBytes){
      rough+=Buffer.byteLength(JSON.stringify(entries[upper][1]))
      upper++
    }
    let lo=1,hi=upper-offset,best
    while(lo<=hi){
      const count=(lo+hi)>>1
      const part=assemble(entries.slice(offset,offset+count),ack)
      if(part){best=part;lo=count+1}else hi=count-1
    }
    check(best&&hi>0)
    pages.push(best)
    offset+=hi
  }
  const tail={...canonical(chosen,[]),history:[],shared:[]}
  delete tail.historyGuide
  const last=final(tail,{batch,count:pages.length,complete:true},maxContextBytes-pages.reduce((n,x)=>n+x.bytes,0))
  check(last)
  pages.push(last)
  return finish(pages)
}

// Only the trusted transport can turn a verified page result into an ACK.
// The model does not see the authorization, context ID or host receipt.
export async function deliverPlan(plan,{contextId,version,guard,send}){
  check(planned.has(plan)&&planned.get(plan)===hash(plan)&&typeof contextId==='string'&&contextId&&
    (typeof version==='string'&&version.length||Number.isSafeInteger(version)&&version>=0),'STALE_PLAN')
  const pages=structuredClone(plan.pages)
  let prior=planned.get(plan)
  for(const page of pages){
    check(guard()===true,'STALE_PLAN')
    const data=structuredClone(page)
    const claim=Object.freeze({contextId,version,number:page.number,challenge:randomUUID(),digest:hash([prior,page])})
    const response=await send(data,claim)
    check(guard()===true&&isDeepStrictEqual(data,page),'STALE_PLAN')
    if(page.final)return response
    check(isDeepStrictEqual(response,claim),'RESTORE_UNCONFIRMED')
    prior=claim.digest
  }
  throw Error('RESTORE_UNCONFIRMED')
}
