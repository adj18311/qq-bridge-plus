// A model receives labels and state only. The unforgeable offer, current
// authority and session binding stay in this process. No commands in chat.
import { z } from 'zod'
import { closesTakeoverCycle,cycleDenial } from '../takeover-graph.mjs'
export const controlActions=Object.freeze(['take','return','withdraw'])
export const controlChoice=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('keep')}),
  ...controlActions.map(action=>z.strictObject({action:z.literal(action),seat:z.string().regex(/^S[1-9]\d{0,4}$/)}))
])
const approved=(review,request)=>{
  try{
    const ok=review(request)
    if(ok?.then){Promise.resolve(ok).catch(()=>{});return false}
    return ok===true
  }catch{return false}
}
export function openControl({keys,ids,settings,allow,status,invoke,isAdmin=()=>false}){
  if(settings?.enabled!==true)throw Error('BAD_AUTONOMY')
  const {approve,cooldownMs=30000,now=Date.now,onResult=()=>{}}=settings
  if(!Number.isSafeInteger(cooldownMs)||cooldownMs<0||
    [approve,allow,status,invoke,now,onResult].some(fn=>typeof fn!=='function'))throw Error('BAD_AUTONOMY')
  const seats=new Map(keys.map((k,i)=>['S'+(i+1),k])),issued=new WeakMap(),staged=new WeakMap()
  const last=new Map(),results=new Map()
  const fresh=()=>{const n=now();if(!Number.isSafeInteger(n)||n<0)throw Error('BAD_CLOCK');return n}
  const seat=k=>'S'+(keys.indexOf(k)+1)
  const permitted=(home,source,key,action)=>{
    const actor=ids.get(home)
    const request={actor,key,target:ids.get(key)+':'+key,source,action,operation:'autonomy'}
    return settings.enabled===true&&(home===source||action==='return'&&key===source)&&
      approved(allow,{...request})&&approved(approve,{...request})
  }
  const stamp=s=>JSON.stringify([s.actor,s.pending??null,s.pendingId??null,s.epoch,s.frozen===true])
  function offer(home,source){
    const actor=ids.get(home),entries=new Map(),options=[]
    for(const [id,key] of seats){
      if(key===home)continue
      const allowed=controlActions.filter(name=>permitted(home,source,key,name))
      if(!allowed.length)continue
      const s=status(key,actor),state=s.frozen?'FROZEN':s.pending===actor?'PENDING':
        s.actor===actor?'HELD':s.pending||s.actor!==ids.get(key)?'OCCUPIED':s.busy?'BUSY':'AVAILABLE'
      const actions=allowed.filter(name=>name!=='withdraw'||state==='PENDING'&&s.pendingId)
      if(!actions.length)continue
      entries.set(id,{stamp:stamp(s),key,actions})
      options.push({seat:id,state,actions:actions.filter(a=>a==='return'?s.actor===actor:s.actor!==actor)})
    }
    const data={options},prior=results.get(home)
    if(prior&&prior.source===source&&prior.value.seat&&entries.has(prior.value.seat))data.previous={...prior.value}
    issued.set(data,{entries,home,source,epoch:status(source).epoch})
    return data
  }
  function stage(original,choice){
    const ctx=issued.get(original)
    if(!ctx)throw Error('STALE_OFFER')
    issued.delete(original)
    const token={}
    staged.set(token,{...ctx,choice:controlChoice.parse(choice)})
    return token
  }
  function cycle(actor,target){
    return closesTakeoverCycle(actor,ids.get(target),id=>{
      const key=keys.find(k=>ids.get(k)===id)
      return key&&status(key)
    })
  }
  async function commit(token){
    const data=staged.get(token)
    if(!data)throw Error('STALE_OFFER')
    staged.delete(token)
    const {home,source,epoch,choice,entries}=data
    const actor=ids.get(home),{action,seat:label}=choice,item=entries.get(label)
    function result(code,message){
      const value={code,...(item?{seat:label}:{}),...(message?{message}:{})}
      results.set(home,{source,value})
      try{Promise.resolve(onResult({...value,actor:seat(home)})).catch(()=>{})}catch{}
      return {...value}
    }
    const fail=(code,message)=>result(code,message??(action==='take'?'接管失败':undefined))
    if(action==='keep')return result('KEPT')
    if(!item)return fail('NOT_OFFERED')
    const {key}=item
    if(!item.actions.includes(action)||!permitted(home,source,key,action))return fail('FORBIDDEN')
    const current=status(key,actor),origin=status(source)
    if(origin.epoch!==epoch||current.frozen||origin.frozen)return fail('STALE')
    // An already controlled origin may itself close a chain. Keep the cycle
    // diagnosis without disclosing any information about the new holder.
    const cyclic=()=>fail(cycleDenial.reason,cycleDenial.message)
    if(origin.actor!==actor)return action==='take'&&cycle(actor,key)?cyclic():fail('STALE')
    // A peer can win while this model is still deciding. Explain the loss
    // only after checking the caller's authority, without replaying a stale
    // request against a newer owner. The tool remains the only writer.
    function conflict(){
      if(action!=='take')return
      if(isAdmin(key)===true)return '我不能接管管理员私聊'
      if(isAdmin(home)===true)return
      const other=current.pending??(current.actor===ids.get(key)?null:current.actor)
      if(!other||other===actor)return
      return keys.some(k=>ids.get(k)===other&&isAdmin(k)===true)?
        '该会话正在由管理员接管':'被其他会话抢先了'
    }
    if(item.stamp!==stamp(current))return fail('STALE',conflict())
    const pair=home+'/'+key,at=fresh()
    if(action==='take'){
      if(current.pending===actor)return result('ALREADY_PENDING')
      if(current.actor===actor)return result('ALREADY_HELD')
      if(cycle(actor,key))return cyclic()
      if(last.has(pair)&&at-last.get(pair)<cooldownMs&&
         !(isAdmin(home)===true&&(current.pending||current.actor!==ids.get(key))))return fail('COOLDOWN',conflict())
    }else if(action==='withdraw'){
      if(current.pending!==actor||!current.pendingId)return fail('STALE')
    }else if(current.actor!==actor||current.pending||!current.ready||current.busy)return result('NOT_RELEASABLE')
    // Only the host can attach the ID from the exact reservation offered above.
    const args=action==='withdraw'?{withdraw_pending_id:current.pendingId}:{release:action==='return'}
    let outcome
    try{outcome=await invoke(home,{target_session_id:ids.get(key),...args})}
    catch{return fail('FORBIDDEN')}
    if(!outcome.success)return outcome.reason===cycleDenial.reason?cyclic():fail('REJECTED',outcome.message)
    if(action!=='withdraw')last.set(pair,at)
    return result(action==='return'?'RETURNED':outcome.status)
  }
  return Object.freeze({offer,stage,commit})
}
