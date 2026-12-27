import { randomUUID } from 'node:crypto'
import { commitRoleInject,createRoleInjectCounters,roleForWake,roleInjectWakeCount } from '../role-inject.mjs'
import { sha256 } from './archive.mjs'

const digest=value=>sha256(JSON.stringify(value))
const fail=()=>{throw Error('PERSONA_NOT_ACCEPTED')}

export function openPersona(settings,projectRole) {
  if(settings===undefined)return null
  const {load=projectRole,deliver,maxBytes=65536,maxUnits=maxBytes,measure=Buffer.byteLength,timeoutMs=15000}=settings??{}
  if([load,deliver,measure].some(f=>typeof f!=='function')||
    [maxBytes,maxUnits,timeoutMs].some(n=>!Number.isSafeInteger(n)||n<=0)||timeoutMs>600000)
    throw Error('BAD_PERSONA')
  let counters=createRoleInjectCounters()
  const accepted=new Map(),pending=new Map()
  function forgetRole(key) {
    accepted.delete(key)
    const sessions={...counters.sessions}
    delete sessions[key]
    counters={...counters,sessions}
  }
  function reset(key) {
    forgetRole(key)
    pending.get(key)?.abort()
  }
  function stop(){for(const task of pending.values())task.abort()}
  async function inject({key,actor,epoch,step,memory,current,signal,consumer}) {
    const recovery=step.action==='RESTORE'
    if(recovery&&step.page!==1)return
    if(!recovery&&!['PROCESS','RESUME'].includes(step.action))return
    if(!current()||signal?.aborted||pending.has(key))fail()
    const scope=digest([key,actor,epoch])
    const meta={key,actor,epoch,scope}
    const wakeId=recovery?'restore/'+step.token:step.work_id
    const record=()=>{
      const card=load({...meta})
      if(card?.then){Promise.resolve(card).catch(()=>{});fail()}
      if(!card||typeof card.role!=='string'||typeof card.fullText!=='string')fail()
      return roleForWake({key,role:card.role,config:card.config,
        cardSignature:digest([card.role,card.cardSignature]),sessionId:scope,wakeId,counters,
        fullText:card.fullText,forceFull:recovery})
    }
    const decision=record()
    // The transition to an empty role must reach a receiver that cached
    // the preceding one. An initially empty channel has nothing to clear.
    const clear=!decision.text
    if(clear&&!accepted.has(key))return
    const identity=digest([scope,wakeId,decision.signature])
    if(accepted.get(key)===identity)return
    // Reference only projections that were already confirmed in this context.
    // History pages follow via the restore barrier and unchanged text is not
    // repeatedly copied into every role prompt.
    const page={token:randomUUID(),text:decision.text,full:decision.full,...(clear?{clear:true}:{}),
      memory_refs:memory().map(item=>digest(item)),
      ...(recovery?{restore:{page:step.page,pages:step.pages}}:{})}
    const serialized=JSON.stringify(page),units=measure(serialized)
    if(Buffer.byteLength(serialized)>maxBytes||!Number.isSafeInteger(units)||units<0||units>maxUnits)
      throw Error('PERSONA_LIMIT')
    const control=new AbortController()
    pending.set(key,control)
    const cancel=()=>control.abort()
    signal?.addEventListener('abort',cancel,{once:true})
    const timer=setTimeout(cancel,timeoutMs)
    try{
      if(!current()||signal?.aborted)fail()
      const stopped=new Promise(resolve=>control.signal.addEventListener('abort',()=>resolve(null),{once:true}))
      const delivery={...meta,signal:control.signal,...(consumer?{consumer,contextId:consumer.contextId}:{})}
      const reply=await Promise.race([stopped,deliver(structuredClone(page),delivery)])
      if(control.signal.aborted||reply?.accepted!==true||reply.token!==page.token||!current()||
         record().signature!==decision.signature||digest(memory().map(item=>digest(item)))!==digest(page.memory_refs))fail()
      if(clear){forgetRole(key);return}
      counters=commitRoleInject(counters,decision.record,{accepted:true})
      accepted.set(key,identity)
    }catch{fail()}
    finally{
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      pending.delete(key)
      control.abort()
    }
  }
  return Object.freeze({inject,reset,stop,count:key=>roleInjectWakeCount(counters,key)})
}
