// A host-only reviewer for the resident's existing optional suggestions.
// No ownership, approval, timestamp, private reasoning, tool result or
// participant list is accepted from a model. Existing memory/advice still
// performs visibility checks, preserves quoted text and waits for delivery.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../archive.mjs'
import { identity } from '../config.mjs'
import { cell } from '../state.mjs'
import { openPeople } from '../people.mjs'
import { openSpecial } from '../edit.mjs'
import { describeEvents } from '../special.mjs'
const check=v=>{if(!v)throw Error('SPECIAL_EVIDENCE')}
const hash=v=>sha256(JSON.stringify(v))
const sync=v=>{
  if(v?.then){Promise.resolve(v).catch(()=>{});throw Error('SPECIAL_ASYNC')}
  return v
}
function route(key){
  const [sid,kind,qq]=key.split(':')
  check(identity({sid,kind,qq})===key)
  return kind+':'+qq
}
function sealed(value){
  if(value&&typeof value==='object'){
    for(const child of Object.values(value))sealed(child)
    Object.freeze(value)
  }
  return value
}
function exactReceipt(value,expected){
  return !!value&&Object.getPrototypeOf(value)===Object.prototype&&
    Reflect.ownKeys(value).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>{
      const d=Object.getOwnPropertyDescriptor(value,k)
      return d?.enumerable===true&&d.value===v
    })
}
function current(store,{actor,target,key}){
  // Inspect an existing committed inbox. A review never creates a pending
  // job, repairs an interrupted turn or bootstraps an absent Special.md.
  const read=name=>cell(store,name,null).read()
  const state=read('HOST_STATE.json'),handoff=read('HANDOFF.json'),w=state?.work
  check(store.key===target&&route(target)===key&&w&&w.actor===actor&&handoff?.actor===actor&&
    handoff.epoch===w.epoch&&!state.freeze&&!w.finishing&&!w.sending&&w.receipts.length===0&&
    state.schema===1&&hash(state)===read('HOST_TX.json')?.committed&&read('JOBS.json')===null)
  const pos=store.position()
  check(pos.total===state.completed&&pos.index.special&&store.readText('Special.md')!==null&&
    typeof read('PERSON_SCOPE.json')==='string')
  const book=openSpecial(store).read()
  return {w,book,round:state.completed+1,
    stamp:hash([target,handoff,w,state.completed,book.version,book.hash,read('PERSON_SCOPE.json')])}
}
function classify(e){
  if(e.action==='add')return e.request.related?'followup':'event'
  if(e.action==='revise')return 'correct'
  if(e.action==='remove')return 'withdraw'
  if(e.action==='public')return 'summary'
  throw Error('SPECIAL_ACTION')
}
function examine(store,e){
  const {actor,key,target,action,request,input,existing,reply}=e
  check(action===request.action&&(reply===null||typeof reply==='string'))
  const classification=classify(e)
  const {w,book,round,stamp}=current(store,e)
  const privateChat=key.startsWith('private:')
  // Only the host's default private scope may apply to a private add.
  // The separately reviewed public-summary path has no scope selector.
  check(!privateChat||request.scope===undefined)
  let selected
  const matches=[]
  if(action==='add'||action==='public'){
    const index=request.index
    check(Number.isSafeInteger(index)&&index>=1)
    selected=w.input[index-1]
    check(selected?.uid&&input?.seq===selected.seq&&input.at===selected.at&&input.name===selected.name&&
      input.text===selected.text&&input.person===openPeople(store,{}).handle(selected.uid))
    if(action==='add'){
      for(const item of book.entries){
        if(item.parts[0]!==selected.text)continue
        const samePerson=item.people.some(p=>p.qq===selected.uid)
        // A source clock can cover distinct messages. Give the reviewer all
        // matching IDs in this bounded book and the active message ID.
        matches.push({id:item.id,samePerson,sameTime:Date.parse(item.at)===selected.at})
      }
    }
  }else check(request.version===book.version&&input===undefined)
  const id=request.id??request.related
  const reference=id?describeEvents(book.entries).find(item=>item.id===id):undefined
  if(id)check(reference?.source===target)
  if(action==='revise'||action==='remove'){
    check(reference&&existing?.id===id&&existing.kind===reference.kind&&existing.scope===reference.scope&&
      existing.at===reference.at&&isDeepStrictEqual(existing.parts,reference.parts))
  }
  // Reviewers get the exact source in the active target, never other chats'
  // histories. Edits without an input index are tied to the current batch.
  const messages=(selected?[selected]:w.input).map(({id,seq,uid,at,name,text})=>({id,seq,uid,at,name,text}))
  check(messages.length>0&&messages.every(m=>!!m.uid))
  return {stamp,body:{classification,actor,key,target,epoch:w.epoch,workId:w.work_id,
    round,version:book.version,bookHash:book.hash,action,request,messages,reference,matches,reply}}
}

export function bindSpecial(options,settings){
  if(options?.enabled!==true||settings?.enabled!==true)return {options}
  const {stores,review,revision}=settings,{policy:base,allow,keys}=options
  check(Array.isArray(keys)&&Array.isArray(stores)&&stores.length&&
    [allow,review,revision,base?.project,base?.maySend].every(fn=>typeof fn==='function'))
  const registry=new Map(),chats=new Set()
  for(const store of stores){
    const k=route(store.key)
    check(keys.includes(k)&&!chats.has(k)&&typeof store.withLock==='function')
    registry.set(store.key,store)
    chats.add(k)
  }
  function version(){
    const approval=sync(revision()),policy=sync(base.revision)
    check(typeof policy==='string'&&!!policy.trim()&&(typeof approval==='string'&&
      !!approval.trim()&&approval.length<=256||Number.isSafeInteger(approval)&&approval>=0))
    return hash(['special-approval-1',policy,approval])
  }
  version()
  const active=new Set()
  settings.register?.(({old,store,key})=>{
    check(registry.get(old.key)===old&&route(store.key)===key&&!active.has(old.key))
    return ()=>{registry.delete(old.key);registry.set(store.key,store)}
  })
  function approve(proposal){
    try{
      const e=structuredClone(proposal)
      const {actor,key,target}=e,store=registry.get(target)
      check(store&&!active.has(target))
      active.add(target)
      try{
        const before=version()
        const allowed=()=>sync(allow({actor,key,target,operation:'proposeMemory'}))===true
        check(allowed())
        const {body,stamp}=store.withLock(()=>examine(store,e))
        const classification=body.classification,challenge=randomUUID(),digest=hash([before,stamp,body])
        const receipt=sync(review(sealed({...body,authority:before,challenge,digest})))
        check(exactReceipt(receipt,{approved:true,classification,challenge,digest}))
        check(allowed()&&version()===before)
        return store.withLock(()=>current(store,e).stamp===stamp)
      }finally{active.delete(target)}
    }catch{return false}
  }
  // A withdrawal between draft and commit also invalidates the runtime's
  // consumer proof. Stale or unknown sends stay subject to outbox recovery.
  const policy=Object.freeze({get revision(){return version()},
    project:(...args)=>base.project(...args),maySend:(...args)=>base.maySend(...args),
    ...(base.maySendBatch?{maySendBatch:(...args)=>base.maySendBatch(...args)}:{})})
  return {options:{...options,policy},memory:Object.freeze({enabled:true,sourceBound:true,approve})}
}
