// Explicit trusted entry. Merely importing this module does not open a client,
// install a plan, alter the old bridge or enable exposure to a shared seat.
import {deferDesktop,needsStores} from './super-desktop.mjs'
import { openAssistant } from '../resident/assistant.mjs'
import { projectDesktopIO } from './desktop-io.mjs'
import { openDesktopModel } from './desktop.mjs'
const check=(ok,tag='DESKTOP_BINDING')=>{if(!ok)throw Error(tag)}

export async function openDesktopAssistant(options,settings){
  if(options?.enabled!==true)return null
  const {desktop:d,...assistant}=settings??{}
  check(Array.isArray(options.keys)&&options.keys.length>0&&
    Array.isArray(d?.ids)&&d.ids.length===options.keys.length&&
    new Set(options.keys).size===options.keys.length&&new Set(d.ids).size===d.ids.length)
  const synthetic=d.synthetic===true
  check(synthetic||typeof d.confirmScope==='function'&&typeof d.current==='function'&&
    d.confirmIsolation===undefined,'DESKTOP_SCOPE_REQUIRED')
  check(Boolean(d.client)!==Boolean(d.io)&&(d.current===undefined||typeof d.current==='function')&&
    typeof assistant.review==='function'&&typeof options.allow==='function')
  if(needsStores(options))return deferDesktop(options,settings,openDesktopAssistant)
  const keys=Object.freeze([...options.keys]),ids=Object.freeze([...d.ids])
  const routes=new Map(keys.map((key,i)=>['S'+(i+1),{key,id:ids[i]}]))
  d.register?.(({index,key,next})=>()=>{routes.set('S'+(index+1),{key,id:next})})
  const io=d.io??projectDesktopIO({...d,ids})
  let host
  const {current:permitted}=d
  function current(scope){
    const route=routes.get(scope.target),seat=routes.get(scope.seat)
    if(!host||host.lifecycle().phase!=='RUNNING'||!route||!seat||
      !route.key.startsWith(scope.kind+':')||host.contextBlocked(route.key))return false
    const state=host.status(route.key)
    if(state.frozen||state.actor!==seat.id)return false
    return permitted?permitted(scope):true
  }
  const model=await openDesktopModel({...d,enabled:true,ids,io,current,synthetic})
  const {onReady}=options
  const app=openAssistant({...options,keys,async onReady(ready){
    check(!host,'DESKTOP_REOPEN_REQUIRES_NEW_PLAN')
    const sessions=ready.audit().sessions
    check(sessions.length===keys.length&&keys.every((key,i)=>
      sessions.some(row=>row.key===key&&row.owner===ids[i])))
    host=ready
    await onReady?.(ready)
    await model.verifyStartup()
  }},{...assistant,model})
  // Synthetic runs can be opened on an explicit local substitute, never
  // through the regular bridge's process-wide startup hook.
  return Object.freeze({openResident:app.plan.openResident,verify:model.verify,stats:model.stats,
    counts:app.counts,cost:app.cost,...(synthetic?{}:{install:app.install})})
}
