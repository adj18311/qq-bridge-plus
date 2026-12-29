// Host-only capability. No chat message, proposed edit, model output or
// persisted approval can replace a fresh decision by the independent host.
import { randomUUID } from 'node:crypto'
import { types } from 'node:util'
import { sha256 } from '../archive.mjs'
import { assertSid,identity } from '../config.mjs'
import { compactGroupText,disclosureText,personKey,unsafeProfile } from '../policy.mjs'
import { openPeopleFile } from './people-store.mjs'

const check=ok=>{if(!ok)throw Error('PEOPLE_DENIED')}
const natural=n=>Number.isSafeInteger(n)&&n>=0
const token=(s,n=256)=>typeof s==='string'&&s.length>0&&s.length<=n&&s.trim()===s&&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)
const display=['label','relationship','impression']
const facts=['personKey','source','round','basis','allow','expiresAt']
const hash=value=>sha256(JSON.stringify(value))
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
function route(target){
  check(typeof target==='string')
  const [sid,kind,qq]=target.split(':')
  check(identity({sid,kind,qq})===target)
  return {sid,kind,qq}
}
function relation(record){
  return [record.relationship,record.impression].filter(Boolean).join('，')
}
function recordFor(target){
  const destination=route(target)
  return item=>{
    fields(item,[...facts,'approvedVersion'],display)
    const {source,round,basis,expiresAt,allow,approvedVersion}=item
    const origin=route(source),uid=personKey({uid:item.personKey})
    check(natural(round)&&round>0&&token(basis)&&natural(expiresAt)&&expiresAt>0&&
      (natural(approvedVersion)||token(approvedVersion)))
    check(Array.isArray(allow)&&!types.isProxy(allow)&&Object.getPrototypeOf(allow)===Array.prototype&&
      allow.length===1&&Reflect.ownKeys(allow).length===2&&Object.getOwnPropertyDescriptor(allow,'0')?.value===target)
    // A group may supply independently reviewed public information. A
    // private source is confined to its own chat, including during takeover.
    check((source===target||origin.kind==='group'&&origin.sid!==destination.sid)&&
      (destination.kind!=='private'||destination.qq===uid))
    const parts=display.filter(k=>Object.hasOwn(item,k)).map(k=>{
      check(token(item[k],k==='label'?32:96))
      return item[k]
    })
    check(parts.length&&relation(item).length<=96)
    // Fragments can hide a restricted phrase or identifier across fields.
    for(const text of new Set([...parts,parts.join('')])){
      const plain=compactGroupText(disclosureText(text))
      check(!unsafeProfile(text,uid)&&!unsafeProfile(plain,uid)&&
        !plain.includes(origin.qq)&&!plain.includes(destination.qq)&&
        !/(?:session[-_]|(?:private|group):\d)/iu.test(text.normalize('NFKC')))
    }
    return Object.freeze({...item,allow:Object.freeze([target])})
  }
}

// The trust provider advances revision for ANY change in authority, basis
// or source validity, also across restarts. It verifies the exact claims,
// native sender, source round, current actor and target on every review.
// A withdrawal can still be authorized after the prior grant has expired.
export function openPeopleRegistry(store,options){
  if(options?.enabled!==true)return null
  const {review,revision,now=Date.now}=options
  check([review,revision,now].every(f=>typeof f==='function'))
  const target=store.key,validate=recordFor(target)
  const {read,commit}=openPeopleFile(store,validate)
  function permission(){
    check(!options.current||sync(options.current())===true)
    const value=sync(revision())
    check(natural(value)||token(value))
    return value
  }
  let last=0
  function time(){
    const at=sync(now())
    // Wall clocks can move backwards during NTP correction, VM resume or
    // daylight-independent system repairs. Keep policy time monotonic so a
    // transient clock rollback cannot stop an otherwise healthy session.
    check(natural(at))
    return last=Math.max(last,at)
  }
  function authorize(operation,actor,before,record,authorityVersion){
    const expires=operation!=='withdraw'
    if(expires)check(time()<record.expiresAt)
    const event={operation,actor,target,version:before.version,authorityVersion,...record}
    const digest=hash(event),challenge=randomUUID()
    const ack=sync(review(Object.freeze({...event,digest,challenge})))
    fields(ack,['approved','challenge','digest'])
    check(ack.approved===true&&ack.challenge===challenge&&ack.digest===digest&&
      permission()===authorityVersion&&(!expires||time()<record.expiresAt))
  }
  function change(operation,input){
    const put=operation==='put'
    fields(input,['actor','expected',...(put?facts:['personKey'])],put?display:[])
    const {actor,expected,...body}=input
    assertSid(actor)
    const uid=personKey({uid:body.personKey})
    const before=read()
    if(expected!==before.version)throw Error('STALE_PEOPLE')
    const grant=permission()
    const record=put?validate({...body,approvedVersion:grant}):before.people.get(uid)
    check(record)
    authorize(operation,actor,before,record,grant)
    const next=new Map(before.people)
    if(put)next.set(uid,record)
    else next.delete(uid)
    return commit(before,next)
  }
  function reviewPerson(query){
    try{
      fields(query,['actor','target','personKey'])
      check(query.target===target&&assertSid(query.actor))
      const uid=personKey({uid:query.personKey})
      const before=read(),record=before.people.get(uid)
      check(record&&permission()===record.approvedVersion)
      authorize('recognize',query.actor,before,record,record.approvedVersion)
      check(read().checksum===before.checksum)
      const {label}=record,relationship=relation(record)
      return {risk:'public',allow:[target],...(label?{label}:{}),...(relationship?{relationship}:{})}
    }catch{return undefined}
  }
  function policyRevision(){
    const grant=permission(),at=time()
    const {checksum,expiries}=read()
    // Only crossing an expiry changes the revision. No per-message scans,
    // new approvals, profile text or wall-clock values enter the cache key.
    let low=0,high=expiries.length
    while(low<high){
      const mid=(low+high)>>>1
      if(expiries[mid]<=at)low=mid+1
      else high=mid
    }
    return hash([target,checksum,grant,low])
  }
  return Object.freeze({target,get version(){return read().version},get revision(){return policyRevision()},
    put:input=>change('put',input),withdraw:input=>change('withdraw',input),reviewPerson})
}
