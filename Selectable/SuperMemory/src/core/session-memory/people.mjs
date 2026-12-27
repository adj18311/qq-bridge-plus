import { createHmac, randomBytes } from 'node:crypto'
import { cell } from './state.mjs'
import { personKey,unsafeProfile } from './policy.mjs'

// QQ is the host's join key. A different secret is retained in each target
// folder. Public handles cannot be compared across chats or guessed by number.
export function openPeople(store,{allow,reviewPerson}) {
  const target=store.key,key=target.slice(target.indexOf(':')+1)
  const scope=cell(store,'PERSON_SCOPE.json',null)
  const secret=store.withLock(()=>{
    let value=scope.read()
    if(value===null){
      value=randomBytes(32).toString('hex')
      scope.write(value)
    }
    if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value))throw Error('BAD_PERSON_SCOPE')
    return Buffer.from(value,'hex')
  })
  function handle(uid) {
    if(uid==null)return null
    return createHmac('sha256',secret).update(JSON.stringify([target,personKey({uid})])).digest('hex').slice(0,24)
  }
  function profile(uid,actor) {
    if(uid==null||!reviewPerson)return
    try{
      if(allow({actor,key,target,operation:'recognize'})!==true)return
      const decision=reviewPerson({actor,target,personKey:personKey({uid})})
      if(decision?.then){Promise.resolve(decision).catch(()=>{});return}
      if(decision?.risk!=='public'||!Array.isArray(decision.allow)||!decision.allow.includes(target))return
      const result={}
      for(const [field,limit] of [['label',32],['relationship',96]]){
        const value=decision[field]
        if(value===undefined)continue
        if(typeof value!=='string'||!value.trim()||value.length>limit||unsafeProfile(value,uid))return
        result[field]=value.trim()
      }
      if(Object.keys(result).length)return result
    }catch{return}
  }
  function project(message,actor) {
    const {uid}=message
    const details=profile(uid,actor)
    return {person:handle(uid),...(details?{profile:details}:{})}
  }
  return Object.freeze({handle,project})
}
