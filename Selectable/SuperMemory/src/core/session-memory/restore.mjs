import { cfg, assertSid } from './config.mjs'
import { openRestoreSource } from './index.mjs'
import { describeEvents } from './special.mjs'
import { sha256 } from './archive.mjs'
import { cell } from './state.mjs'

export function restore(files,pending,mode,p=cfg) {
  if(!['take','release','restart'].includes(mode)) throw Error('BAD_MODE')
  const all=[...files.flat(),...pending]
  if(all.some((r,i)=>!Number.isSafeInteger(r.no)||r.no<1||(i>0&&r.no!==all[i-1].no+1)))
    throw Error('ROUND_GAP')
  const selected=mode==='take'?files.slice(-1).flat():files.flat()
  const byNo=new Map()
  const tail=p.tail>0?all.slice(-p.tail):[]
  for(const r of [...selected,...tail,...(mode==='take'?[]:pending)]) {
    if(byNo.has(r.no)&&JSON.stringify(byNo.get(r.no))!==JSON.stringify(r))
      throw Error('ROUND_CONFLICT')
    byNo.set(r.no,r)
  }
  return [...byNo.values()].sort((a,b)=>a.no-b.no)
}

const limited=()=>{throw Error('RESTORE_LIMIT')}

export function fitsRestorePage(page,{maxBytes=24576,maxUnits=maxBytes,measure=Buffer.byteLength}={}) {
  const json=JSON.stringify(page)
  const bytes=Buffer.byteLength(json)
  if(bytes>maxBytes)return false
  const units=measure===Buffer.byteLength?bytes:measure(json)
  if(!Number.isSafeInteger(units)||units<0)limited()
  return units<=maxUnits
}

// Count a JSON string's UTF-8 bytes without cutting a surrogate pair.
// The empty quotes are already included in the fragment's reserved size.
function byteChunks(data,budget,maxPages) {
  const chunks=[]
  let start=0,bytes=0
  for(let i=0;i<data.length;){
    const cp=data.codePointAt(i)
    let n
    if(cp===34||cp===92||cp===8||cp===9||cp===10||cp===12||cp===13)n=2
    else if(cp<32||cp>=0xD800&&cp<=0xDFFF)n=6
    else n=cp<128?1:cp<2048?2:cp<65536?3:4
    if(n>budget)limited()
    if(bytes+n>budget){
      if(chunks.length+1>=maxPages)limited()
      chunks.push(data.slice(start,i))
      start=i
      bytes=0
    }
    bytes+=n
    i+=cp>65535?2:1
  }
  if(!bytes)limited()
  chunks.push(data.slice(start))
  return chunks
}

// Size the serialized payload (including JSON escaping) using conservative
// integer widths. A token counter may impose a second, model-specific budget.
export function paginate(items,{maxBytes=24576,maxPages=4096,maxUnits=maxBytes,measure=Buffer.byteLength}={},targetSessionId) {
  if(![maxBytes,maxPages,maxUnits].every(n=>Number.isSafeInteger(n)&&n>0)) limited()
  // Route labels must be part of both the estimated envelope and the exact
  // page authenticated and measured by the handoff gate before delivery.
  const target=targetSessionId===undefined?{}:{target_session_id:assertSid(targetSessionId)}
  const envelope=items=>({action:'RESTORE',page:maxPages,pages:maxPages,items,...target,token:'0'.repeat(64)})
  const fits=items=>fitsRestorePage(envelope(items),{maxBytes,maxUnits,measure})
  if(!fits([]))limited()
  const pages=[[]]
  const bytes=value=>Buffer.byteLength(JSON.stringify(value))
  // Only UTF-8 costs are additive. A custom tokenizer still measures each
  // actual candidate, including its surrounding JSON punctuation.
  const additive=measure===Buffer.byteLength
  const capacity=additive?Math.min(maxBytes,maxUnits)-bytes(envelope([])):0
  let used=0
  function place(fragment,cost) {
    if(additive){
      cost??=bytes(fragment)
      if(cost>capacity)limited()
      if(used&&used+1+cost>capacity){
        if(pages.length>=maxPages)limited()
        pages.push([])
        used=0
      }
      used+=cost+(used?1:0)
      pages.at(-1).push(fragment)
      return
    }
    if(!fits([...pages.at(-1),fragment])) {
      if(pages.length>=maxPages||!fits([fragment]))limited()
      pages.push([])
    }
    pages.at(-1).push(fragment)
  }
  for(const {id,data} of items) {
    const whole={id,part:1,parts:1,data}
    if(additive){
      const cost=bytes(whole)
      if(cost<=capacity){place(whole,cost);continue}
      const overhead=bytes({id,part:maxPages,parts:maxPages,data:''})
      const chunks=byteChunks(data,capacity-overhead,maxPages)
      chunks.forEach((data,i)=>place({id,data,part:i+1,parts:chunks.length}))
      continue
    }
    if(fits([whole])) {place(whole);continue}
    const chunks=[]
    for(let start=0;start<data.length;) {
      let low=start+1,high=Math.min(start+maxBytes,data.length),last=start
      while(low<=high) {
        const middle=Math.floor((low+high)/2)
        const end=middle<data.length&&/[\uD800-\uDBFF]/.test(data[middle-1])?middle-1:middle
        if(end===start||fits([{id,part:maxPages,parts:maxPages,data:data.slice(start,end)}])){
          last=end
          low=middle+1
        } else high=middle-1
      }
      if(last===start||chunks.length>=maxPages)limited()
      chunks.push(data.slice(start,last))
      start=last
    }
    chunks.forEach((data,i)=>place({id,data,part:i+1,parts:chunks.length}))
  }
  if(additive&&pages.some(page=>!fits(page)))limited()
  return pages.map((items,i)=>({page:i+1,pages:pages.length,items,...target}))
}

function projected(key,rounds,events,personHandle) {
  const [,kind,qq]=key.split(':')
  const person=personHandle??(uid=>uid?sha256(JSON.stringify([key,uid])).slice(0,16):null)
  const message=({at,uid,name,text})=>({at,person:person(uid),name,text})
  const items=rounds.map(({no,input,sent,target},i)=>{
    if(target!==key||kind==='private'&&input.some(m=>m.uid!==qq))throw Error('WRONG_PARTICIPANT')
    const omitted=i?no-rounds[i-1].no-1:0
    const value={no,input:input.map(message),sent:sent.map(message),...(omitted>0?{omitted}:{})}
    return {id:'round:'+no,data:JSON.stringify(value)}
  })
  for(const e of describeEvents(events)){
    // Only same-scene recovery can carry the full event. A cross-scene
    // reference never grants permission to fetch the referenced source.
    const {id,at,kind:eventKind,parts,people,related_memory_id:ref}=e
    if(e.source!==key || (e.scope==='private'&&kind!=='private'))throw Error('WRONG_PARTICIPANT')
    const value={id,at,kind:eventKind,parts,people:people.map(p=>({name:p.name,person:person(p.qq)}))}
    if(ref)value.related=e.relatedAvailable&&ref.source===key?ref.id:'原事件不可用'
    items.push({id:'event:'+id,data:JSON.stringify(value)})
  }
  return items
}

// A decision can look back at the committed tail of its own target. It
// never sees pending sends, storage metadata or the full special-event book.
export function recentPages(store,completed,personHandle,limits,tail=store.settings.tail) {
  const {files,pending,total}=store.snapshot()
  if(total!==completed||cell(store,'JOBS.json',null).read())throw Error('INCOMPLETE_CYCLE')
  const rows=tail>0?[...files.flat(),...pending].slice(-tail):[]
  const items=projected(store.key,rows,[],personHandle)
  const pages=paginate(items,limits,store.key.split(':')[0])
  if(pages.some(page=>!fitsRestorePage(page,limits)))limited()
  return pages
}

// Host-only manifest. Authority comes from the control channel, never from
// a chat argument. Only an individual page may cross the model boundary.
function buildManifest(store,{actor,mode,authorize,includeTarget,personHandle,...limits},source) {
  const owner=store.key.split(':')[0]
  assertSid(actor)
  if((mode==='take')===(actor===owner)||authorize?.({actor,target:store.key,mode})!==true)
    throw Error('RESTORE_FORBIDDEN')
  const {files,pending,events,...version}=source.snapshot(mode!=='take')
  // Older non-SuperMemory hosts promise the full unpublished suffix.
  const settings=!store.superBot&&mode==='take'&&store.settings.tail>0?
    {...store.settings,tail:Math.max(pending.length,store.settings.tail)}:store.settings
  const rounds=restore(files,pending,mode,settings)
  const items=projected(store.key,rounds,events,personHandle)
  return {...version,pages:paginate(items,limits,includeTarget?owner:undefined)}
}

export function openRestoreReader(store) {
  const source=openRestoreSource(store)
  return Object.freeze({position:source.position,manifest:opts=>buildManifest(store,opts,source)})
}

export function restoreManifest(store,options) {
  // A one-shot caller must still obtain permission before even opening the book.
  return buildManifest(store,options,{snapshot:includeEvents=>store.withLock(()=>{
    if(cell(store,'JOBS.json',null).read())throw Error('INCOMPLETE_CYCLE')
    return openRestoreSource(store).snapshot(includeEvents)
  })})
}
