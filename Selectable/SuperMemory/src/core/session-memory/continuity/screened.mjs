// Only trusted host wiring may provision this boundary. Native DSH history
// is retained. Every bridge projection and outbound draft is still reviewed.
import { randomUUID } from 'node:crypto'
import { sha256 } from '../archive.mjs'
import { identity } from '../config.mjs'
import { openDesktopAssistant } from './start.mjs'
import { openBridgeScope } from './isolation.mjs'
const check=ok=>{if(!ok)throw Error('ISOLATION_BINDING')}
function route(value,owners){
  const [sid,kind,qq]=value.split(':')
  const key=kind+':'+qq
  check(identity({sid,kind,qq})===value&&(!owners||owners.get(key)===sid))
  return key
}
function sync(value){
  if(value?.then){Promise.resolve(value).catch(()=>{});throw Error('ISOLATION_ASYNC')}
  return value
}

// A reviewer makes a semantic decision; the hash gives that decision an
// exact scope. A copied approval or a blanket boolean cannot confirm a new
// request. Neither the challenge nor the digest goes into a model packet.
export function boundReviewer(decide){
  check(typeof decide==='function')
  return event=>{
    try{
      const {kind,key,source,text,previous,version,binding,sourceBinding}=event
      const digest=sha256(JSON.stringify([kind,key,source,text,previous,version,binding,sourceBinding]))
      const challenge=randomUUID()
      const ack=sync(decide(Object.freeze({...event,challenge,digest})))
      const expected={approved:true,challenge,digest}
      return !!ack&&Object.getPrototypeOf(ack)===Object.prototype&&Reflect.ownKeys(ack).length===3&&
        Object.entries(expected).every(([name,value])=>{
          const d=Object.getOwnPropertyDescriptor(ack,name)
          return d?.enumerable===true&&d.value===value
        })
    }catch{return false}
  }
}

// A projection is the last point with both native identities. The downstream
// prompt carries only the approved projection. Hold both reviews to one revision.
export function screenedPolicy(base,gate,owners){
  check(typeof base?.project==='function'&&typeof base.maySend==='function'&&typeof gate?.review==='function')
  return Object.freeze({
    get revision(){return base.revision},
    project(item,opts){
      try{
        const version=base.revision
        const source=route(item.source,owners),key=route(item.target,owners)
        if(!version||source===key)return null
        const p=sync(base.project(structuredClone(item),opts))
        if(!p||p.id!==item.id||typeof p.text!=='string')return null
        const text=p.text
        if(sync(gate.review({kind:'share',source,key,text}))!==true||base.revision!==version)return null
        return {id:p.id,kind:p.kind,text}
      }catch{
        if(opts?.strict)throw Error('REVIEW_UNAVAILABLE')
        return null
      }
    },
    maySend(draft){
      try{
        const version=base.revision
        const key=route(draft.target,owners)
        return !!version&&draft.source===draft.target&&draft.delegate===false&&
          sync(base.maySend(structuredClone(draft)))===true&&
          sync(gate.review({kind:'reply',key,source:key,text:draft.text}))===true&&version===base.revision
      }catch{return false}
    },
    maySendBatch(draft,items){
      try{return base.maySendBatch===undefined||sync(base.maySendBatch(structuredClone(draft),[...items]))===true}
      catch{return false}
    }
  })
}

// Re-check data that might have been reconstructed from a prior cache ACK.
// The trusted style was already checked by the persona grant. Never send its
// body to a chat reviewer. Supplementary annotations have no such privilege.
export function checkMaterial(gate,key,packet,extra){
  // The model sees input before history. Keep the chronological check as
  // well, with independent bounded trails in each order, including the
  // boundary with shared summaries, event parts and hook annotations.
  checkInOrder(gate,key,packet,extra,true)
  if(packet.history.length&&packet.input.length)checkInOrder(gate,key,packet,extra,false)
}
function checkInOrder(gate,key,packet,extra,inputFirst){
  // Keep receipt-bounded groups separate from display labels. A header or
  // sender name between two messages must not interrupt their joint check.
  const messages=[],labels=[],summaries=[],events=[],ordered=[],contents=[],keys=[],values=[]
  function append(trail,text){
    trail.push(text.slice(-8192))
    let n=0
    for(let i=trail.length-1;i>=0;i--){
      n+=trail[i].length
      if(trail.length-i>32){trail.splice(0,i+1);break}
      if(n>8192){
        const cut=n-8192
        const tail=trail[i].slice(cut)
        trail.splice(0,i+1,...(tail?[tail]:[]))
        break
      }
    }
  }
  function accept(text,kind,trail){
    const tracks=trail===labels||trail===keys?[trail,ordered]:[trail,ordered,contents]
    const seen=new Set()
    for(const path of tracks){
      const signature=JSON.stringify(path)
      if(!seen.has(signature))check(gate.review({kind,key,text,previous:[...path]})===true)
      seen.add(signature)
      append(path,text)
    }
  }
  const message=m=>{
    if(m.name)accept(m.name,'label',labels)
    accept(m.text,'input',messages)
    for(const label of [m.member,m.relationship])if(label)accept(label,'label',labels)
  }
  if(inputFirst)for(const m of packet.input)message(m)
  for(const row of packet.history)for(const m of [...row.input,...row.sent])message(m)
  if(!inputFirst)for(const m of packet.input)message(m)
  for(const text of packet.shared)accept(text,'share',summaries)
  for(const event of packet.memory?.events??[])for(const part of event.parts)if(part)accept(part,'event',events)
  if(packet.control?.previous?.message)accept(packet.control.previous.message,'input',messages)
  // Hook-provided annotations can split the same disclosure over fields.
  // Review keys as well as values, with separate short trails so object
  // labels cannot break up a match. Never retain a draft across deliveries.
  let visited=0,size=0
  function token(text,trail){
    check((size+=Buffer.byteLength(text))<=65536)
    accept(text,'input',trail)
  }
  function visit(item,depth){
    check(depth<=12&&++visited<=4096)
    if(typeof item==='string'&&item.length)token(item,values)
    if(item===null||typeof item==='number'||typeof item==='boolean')token(JSON.stringify(item),values)
    if(Array.isArray(item)){
      check(item.length<=4096-visited)
      for(let i=0;i<item.length;i++)check(Object.hasOwn(item,i))
    }
    if(item&&typeof item==='object')for(const [name,value] of Object.entries(item)){
      if(!Array.isArray(item))token(name,keys)
      visit(value,depth+1)
    }
  }
  visit(extra,0)
}

// Both the budgeted and the direct resident use exactly the same checks.
export function screenedScope(isolation,desktop,keys,ids){
  check(isolation?.enabled===true&&typeof isolation.resolve==='function'&&typeof isolation.reviewer==='function'&&
    (isolation.retire===undefined||typeof isolation.retire==='function')&&
    !['current','confirmScope','confirmIsolation'].some(k=>k in desktop))
  const resolve=isolation.resolve
  return openBridgeScope({enabled:true,facts:isolation.facts,retire:isolation.retire,
    reviewer:boundReviewer(isolation.reviewer),resolve(query,purpose){
      const row=sync(resolve(query,purpose))
      if(!row)return null
      check(keys[Number(row.target?.slice(1))-1]===row.key&&ids[Number(row.seat?.slice(1))-1]===row.sessionId)
      return row
    }})
}
export async function openScreenedDesktop(options,settings){
  if(options?.enabled!==true||settings?.isolation?.enabled!==true)return null
  const {isolation,desktop,...rest}=settings
  check(desktop&&desktop.synthetic!==true&&Array.isArray(options.keys)&&Array.isArray(desktop.ids)&&rest.review===undefined)
  const keys=[...options.keys],ids=[...desktop.ids]
  const owners=new Map(keys.map((k,i)=>[k,ids[i]]))
  desktop.register?.(({index,key,next})=>()=>{ids[index]=next;owners.set(key,next)})
  const gate=screenedScope(isolation,desktop,keys,ids)
  const policy=screenedPolicy(options.policy,gate,owners)
  const prepare=desktop.prepare
  // Restoration and fully redacted work can create a durable context
  // without a Desktop ask. Bind it to the original seat on allocation.
  function authorizeConsumer({key,actor,contextId}){
    const who=ids.indexOf(actor),where=keys.indexOf(key)
    return who>=0&&where>=0&&gate.current({contextId,seat:'S'+(who+1),
      target:'S'+(where+1),kind:key.split(':')[0]})
  }
  return openDesktopAssistant({...options,keys,policy,authorizeConsumer},{...rest,review:gate.review,confirmNative:gate.confirmScope,
    desktop:{...desktop,ids,synthetic:false,confirmScope:gate.confirmScope,current:gate.current,
      prepare(packet,scope){
        const key=keys[Number(scope.target.slice(1))-1]
        const raw=sync(prepare?.(structuredClone(packet),Object.freeze({...scope})))
        const extra=raw===undefined?undefined:structuredClone(raw)
        checkMaterial(gate,key,packet,extra)
        return extra
      }}})
}
