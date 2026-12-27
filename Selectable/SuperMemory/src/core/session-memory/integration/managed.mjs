// A bounded turn runs above the existing, separately verified Desktop model.
// The host still owns the work, send decision and final receipt. The model
// never returns a host receipt or selects the context/target.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../archive.mjs'
import { openMaterialReceiver } from '../resident/delivery.mjs'
import { openAssistant } from '../resident/assistant.mjs'
import {deferDesktop,needsStores} from '../continuity/super-desktop.mjs'
import { openDesktopModel } from '../continuity/desktop.mjs'
import { projectDesktopIO } from '../continuity/desktop-io.mjs'
import { checkedPacket } from '../continuity/desktop-prompt.mjs'
import { screenedPolicy,screenedScope,checkMaterial } from '../continuity/screened.mjs'
import { planInput,deliverPlan } from './budget.mjs'
import { openPublicReceipts } from './public-receipts.mjs'
import { openContinuity } from './continuity.mjs'
import { openRecallTurn,hasMarker } from './recall.mjs'

const check=(ok,code='MANAGED_SCOPE')=>{if(!ok)throw Error(code)}
const index=slot=>Number(slot.slice(1))-1
const digest=value=>sha256(JSON.stringify(value))
const budgetStats=()=>({turns:0,lookups:0,plannedBytes:0,omitted:0,restoreRequests:0,restored:0,
  finalRequests:0,verifiedBytes:0,peakBytes:0,fields:{},rebuilds:0})

export async function openManaged(options,settings){
  check(settings?.isolation?.enabled===true&&!settings.desktop?.synthetic)
  if(needsStores(options))return deferDesktop(options,settings,openManaged,['evict','budgetStats'])
  return managed(options,settings)
}

// Lab-only: hardcoded dummy destinations and an in-process sink. Never expose
// an install hook, a substitutable send method, or a provider erasure claim.
export async function startFiction(options,settings,bridge,getToken){
  check(settings?.desktop?.synthetic===true&&settings.isolation===undefined&&
    typeof settings.review==='function'&&bridge.ownerQQ==='900001'&&
    isDeepStrictEqual(options.keys,['private:900001','group:900002','group:900003','group:900004'])&&
    settings.stores?.length===4&&options.botQQ==='998877'&&!options.snowHistory&&!options.history)
  const {review,...rest}=settings
  const receipts=[]
  const plan=await managed(options,rest,{review,current:()=>true})
  const runtime=await plan.openResident({...bridge,async send(draft,allowed){
    if(!allowed()||draft.delegate||!options.keys.includes(draft.key))return {status:'failed'}
    receipts.push({...draft})
    return {status:'sent',name:'助手',at:Date.now(),messageId:String(85000+receipts.length)}
  }},getToken)
  const {openResident,...stats}=plan
  return Object.freeze({runtime,receipts,...stats})
}

async function managed(options,settings,fiction){
  const {isolation,desktop:d,budget={},recall,continuity,stores,...assistant}=settings
  if(recall?.enabled)check(typeof recall.authorize==='function'&&typeof recall.project==='function')
  const {keys}=options,ids=[...d.ids]
  const synthetic=!!fiction
  check(Boolean(d.io)!==Boolean(d.client)&&!!d.synthetic===synthetic)
  const owners=new Map(keys.map((key,i)=>[key,ids[i]]))
  const gate=fiction??screenedScope(isolation,d,keys,ids)
  const knowledge=openContinuity(screenedPolicy(options.policy,gate,owners),stores,continuity)
  const base=knowledge.policy,lookups=new Map()
  const recovered=new Map()
  const receipts=continuity?.enabled?openPublicReceipts({stores,knowledge,review:gate.review,
    protectedPhrases:assistant.protectedPhrases}):null
  d.register?.(({index,key,previous,next,old,store})=>{
    check(!pending.has('S'+(index+1))&&owners.get(key)===previous&&stores[index]===old)
    return ()=>{
      owners.set(key,next)
      ids[index]=next
      stores[index]=store
      lookups.delete(old.key)
      recovered.delete(old.key)
      knowledge.rebind?.(old,store)
      receipts?.rebind(old,store)
    }
  })
  const policy={get revision(){return base.revision},project:base.project,maySendBatch:base.maySendBatch,
    maySend(draft){
      const proof=lookups.get(draft.target)
      try{return base.maySend(draft)&&(!proof||proof.verifySend(draft))&&
        (!recovered.has(draft.target)||recovered.get(draft.target)()===true)}
      catch{return false}
    }}
  const receiver=openMaterialReceiver(),prepared=new Map(),warmed=new Set(),pending=new Set(),contexts=new Map()
  const totals=budgetStats()
  const maxBytes=budget.maxBytes??65536
  let host
  function current(scope){
    const k=keys[index(scope.target)]
    if(!host||host.lifecycle().phase!=='RUNNING'||!k?.startsWith(scope.kind+':')||host.contextBlocked(k))return false
    const status=host.status(k)
    return !status.frozen&&!!status.actor&&status.actor===ids[index(scope.seat)]&&gate.current(scope)===true
  }
  function authorizeConsumer({key,actor,contextId}){
    return owners.has(key)&&ids.includes(actor)&&gate.current({contextId,kind:key.split(':')[0],
      target:'S'+(keys.indexOf(key)+1),seat:'S'+(ids.indexOf(actor)+1)})
  }
  const backend=await openDesktopModel({...d,enabled:true,io:d.io??projectDesktopIO(d),current,synthetic,
    confirmScope:gate.confirmScope,
    prepare(packet,scope){
      const item=prepared.get(scope.seat)
      check(item&&item.packet.target===scope.target&&isDeepStrictEqual(item.packet,packet))
      checkMaterial(gate,keys[index(scope.target)],packet,item.extra)
      return item.extra
    },
    observe(metrics){
      const item=prepared.get(metrics.seat)
      if(item)item.observed=metrics
      d.observe?.(structuredClone(metrics))
    }})
  const model={needsLiveGuard:true,tracksWork:backend.tracksWork,
    exchange(frame,meta){
      const scope={contextId:meta.contextId,seat:meta.seat,target:frame.target,kind:frame.kind}
      if(!current(scope))return {accepted:false}
      const reply=receiver.receive(frame,meta)
      if(reply.accepted)contexts.set(keys[index(frame.target)],meta.contextId)
      if(!reply.accepted){warmed.delete(meta.contextId);totals.rebuilds++}
      return current(scope)?reply:{accepted:false}
    },
    async ask(input,meta){
      const {contextId,seat,signal,recheck}=meta
      check(meta.proof&&typeof recheck==='function'&&!pending.has(seat))
      pending.add(seat)
      let started=false
      try{
        let packet=checkedPacket(receiver.take(input,meta))
        const {target,kind}=packet,key=keys[index(target)],scope={contextId,seat,target,kind}
        const version=policy.revision,forced=!warmed.has(contextId)
        const store=stores[index(target)]
        lookups.delete(store.key)
        recovered.delete(store.key)
        let checking,restored
        function scopeGuard(){
          check(!signal.aborted&&current(scope)&&policy.revision===version)
          check(recheck()===undefined&&current(scope)&&policy.revision===version)
          if(restored)check(restored()===true)
          return true
        }
        const guard=()=>checking?checking.fresh():scopeGuard()
        guard()
        // Also check the original order across page boundaries. Pages must
        // never become a way to split an otherwise protected disclosure.
        const content=receipts?.present(store,host,contextId,packet)
        const annotations=content?.annotations
        if(content?.fresh){
          restored=content.fresh
          recovered.set(store.key,restored)
          packet=checkedPacket(content.packet)
          guard()
        }
        checkMaterial(gate,key,packet)
        const recallTurn=openRecallTurn({enabled:recall?.enabled,store,key,actor:ids[index(seat)],
          version,epoch:host.status(key).epoch,first:packet.history[0]?.no??1,guard:scopeGuard,
          authorize:q=>options.allow(q)===true&&recall.authorize(q),project:recall?.project,
          review:e=>gate.review({key,kind:'input',text:e.text,previous:e.previous})})
        const configure=(supplement,remaining)=>{
          const limits={...budget,seat,sessionId:ids[index(seat)],forced,synthetic,prepare:d.prepare}
          if(remaining!==undefined)limits.maxContextBytes=remaining
          if(supplement||annotations)limits.prepare=(p,s)=>{
            const data=d.prepare?.(p,s)
            check(!data?.then&&!data?.recall&&!data?.continuity)
            return {...data,...(annotations?{continuity:annotations}:{}),...(supplement?{recall:supplement}:{})}
          }
          return planInput(packet,limits)
        }
        const plan=configure(recallTurn?.offer)
        async function run(plan){
          guard()
          if(plan.pages.length>1){
            const request=Object.freeze({...scope,version,bytes:plan.bytes,pages:plan.pages.length,
              digest:digest(plan),challenge:randomUUID()})
            const proof=await budget.retain?.(request,{signal})
            check(isDeepStrictEqual(proof,{...request,available:true}),'CAPACITY_UNCONFIRMED')
            guard()
          }
          totals.plannedBytes+=plan.bytes
          totals.omitted+=plan.omitted
          // Only acknowledged pages may supply the predecessor for a split history.
          let previousNo
          const answer=await deliverPlan(plan,{contextId,version,guard,send:async (page,ack)=>{
            const item={packet:checkedPacket(page.packet,previousNo),extra:page.extra}
            prepared.set(seat,item)
            const live=()=>{
              guard()
              // Desktop's last synchronous guard runs after serialization and
              // before the request. Recheck the exact, observed envelope size.
              if(item.observed)check(item.observed.bytes<=page.bytes&&item.observed.bytes<=maxBytes,'INPUT_CAPACITY')
            }
            const result=await backend.ask(item.packet,{contextId,seat,signal,recheck:live,previousNo,
              ...(page.final&&backend.tracksWork?{workId:meta.workId}:{})})
            started=true
            check(item.observed&&item.observed.bytes<=page.bytes)
            live()
            const {bytes,fields}=item.observed
            totals.peakBytes=Math.max(totals.peakBytes,bytes)
            totals.verifiedBytes+=bytes
            for(const [name,n] of Object.entries(fields))totals.fields[name]=(totals.fields[name]??0)+n
            prepared.delete(seat)
            if(page.final)return result
            totals.restoreRequests++
            check(isDeepStrictEqual(result,{reply:page.extra.restore.ack}),'RESTORE_UNCONFIRMED')
            previousNo=item.packet.history.at(-1)?.no??previousNo
            totals.restored++
            return ack
          }})
          guard()
          return answer
        }
        totals.turns++
        let answer=await run(plan)
        if(recallTurn?.contains(answer)){
          const receipt=recallTurn.read(answer)
          checking=recallTurn
          totals.lookups++
          lookups.set(store.key,recallTurn)
          const next=configure(receipt,(budget.maxContextBytes??2097152)-plan.bytes)
          answer=await run(next)
          check(!recallTurn.contains(answer),'RECALL_LOOP')
        }
        check(!hasMarker(answer),'RECALL_UNOFFERED')
        totals.finalRequests++
        warmed.add(contextId)
        return answer
      }catch(error){
        // Once any page was accepted a later refusal is not permission to
        // replay a multi-request job, even if the final draft never arrived.
        warmed.delete(contextId)
        if(started)throw Error('MANAGED_REVIEW')
        throw error
      }finally{pending.delete(seat);prepared.delete(seat)}
    },
    async forget(req,meta){
      warmed.delete(req.contextId)
      for(const [k,id] of contexts)if(id===req.contextId){
        const store=stores[keys.indexOf(k)]
        receipts?.discard(store)
        contexts.delete(k)
        lookups.delete(store.key)
        recovered.delete(store.key)
      }
      const local=receiver.forget(req,meta)
      return local?backend.forget(req,meta):null
    }}
  const app=openAssistant({...options,policy,authorizeConsumer,async onReady(ready){
    check(!host)
    const rows=ready.audit().sessions
    check(rows.length===keys.length&&keys.every(k=>rows.some(r=>r.key===k&&r.owner===owners.get(k))))
    host=ready
    receipts?.initialize()
    await options.onReady?.(host)
    await backend.verifyStartup()
  }},{...assistant,review:gate.review,model,confirmNative:gate.confirmScope})
  async function openResident(...args){
    const runtime=await app.plan.openResident(...args)
    if(!receipts)return runtime
    let before=policy.revision
    return Object.freeze({...runtime,capture(...event){
      // Mark stale scopes deferred before waking an unrelated waiter. A
      // promise from reviewContexts only settles after discard receipts;
      // the existing scheduler will wake those consumers when ready.
      const now=policy.revision
      if(now!==before){
        const pending=runtime.reviewContexts()
        before=now
        pending.catch(()=>runtime.close())
      }
      return runtime.capture(...event)
    }})
  }
  return Object.freeze({openResident,verify:backend.verify,stats:backend.stats,
    counts:app.counts,cost:app.cost,budgetStats:()=>structuredClone(totals),
    evict(key){
      check(owners.has(key)&&!pending.size)
      // Do not attest external erasure. Only the local delta cache is evicted.
      const consumer=host?.status(key)
      check(consumer&&!consumer.busy)
      const id=contexts.get(key)
      if(!id)return false
      receiver.reset(id)
      warmed.delete(id)
      return true
    }})
}
