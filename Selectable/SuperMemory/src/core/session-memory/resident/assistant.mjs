import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { config } from '../config.mjs'
import { approveDigest } from '../policy.mjs'
import { installProjectMemory } from '../project.mjs'
import { createResidentPlan } from './launch.mjs'
import { decodePages,recentRows,mergeRows,historyGuide } from './materials.mjs'
import { privateScreen } from './privacy.mjs'
import { controlChoice,openControl } from './control.mjs'
import { openAdvice } from './memory.mjs'
import { openDelivery } from './delivery.mjs'
export { privateScreen }

const need=(ok,code='VIEW_CHANGED')=>{if(!ok)throw Error(code)}
const silent=()=>({action:'SILENT'})
const answer=z.strictObject({reply:z.string().trim().min(1).max(500).nullable()})
const hidden='[内容未提供]'
export function openAssistant(options,settings){
  const screen=privateScreen(settings)
  const {model,loadRole,revision}=settings
  need(typeof model?.ask==='function'&&typeof model.forget==='function'&&
    typeof revision==='string'&&!!revision.trim(),'BAD_MODEL')
  need(options.enabled===true&&typeof options.policy?.maySend==='function'&&
    typeof options.policy?.project==='function','BAD_PLAN')
  const cfg=config(options.settings),keys=[...options.keys]
  const delivery=openDelivery(model),lastActors=new Map()
  const advice=settings.memory?.enabled===true?openAdvice({settings:settings.memory,screen,policy:options.policy,allow:options.allow}):null
  const useControl=settings.control?.enabled===true
  const response=answer.extend({...(useControl?{control:controlChoice.optional()}:{}),
    ...(advice?{memory:z.unknown().optional()}:{})})
  const commands=new Map(),proposals=new Map()
  const seats=new Map(keys.map((key,i)=>[key,'S'+(i+1)]))
  const ids=new Map(),views=new Map(),approvals=new Map()
  const counts={requests:0,redacted:0,blocked:0,forgotten:0}
  let service,adminKey
  const controls=useControl?openControl({keys,ids,settings:settings.control,allow:options.allow,
    isAdmin:key=>adminKey===key,
    status:(key,actor)=>service.status(key,actor),invoke:(home,args)=>commands.get(home)(args)}):null
  function view(consumer){
    need(consumer&&consumer.contextId&&ids.has(consumer.key))
    const {contextId,key,actor,epoch}=consumer
    if(!views.has(key)){
      const prior=lastActors.get(key)
      const phase=actor!==ids.get(key)?'takeover':prior&&prior!==actor?'return':'normal'
      views.set(key,{key,actor,epoch,contextId,phase,history:[],pages:[],events:[],names:new Map(),nextMember:1})
      lastActors.set(key,actor)
    }
    const v=views.get(key)
    need(v.actor===actor&&v.epoch===epoch&&v.contextId===contextId)
    return v
  }
  function current(v,signal){
    if(signal.aborted||views.get(v.key)!==v)return false
    const s=service.status(v.key)
    return s.actor===v.actor&&s.epoch===v.epoch&&!s.frozen&&!service.contextBlocked(v.key)
  }
  async function discard(req){
    const {contextId,key,actor,epoch,challenge,signal,...rest}=req
    const v=views.get(key)
    if(!contextId||signal.aborted||rest.legacy||v&&(v.contextId!==contextId||v.actor!==actor||v.epoch!==epoch))return null
    approvals.delete(key)
    proposals.delete(key)
    advice?.forget(key)
    // The durable consumer record knows the old actor even after restart.
    // Forward only seat labels to the adapter, never the account identifiers.
    // A controlled target can finish preflight before the controller has
    // a provider. Resolve the old actor against the bound roster for this
    // retirement only. This must not activate a seat or grant it a turn.
    const home=keys.find(k=>(service?.superMemory?service.sessionOwner(k):ids.get(k))===actor)
    if(!home||!seats.has(key))return null
    const origin=Object.freeze({seat:seats.get(home),target:seats.get(key),kind:key.split(':')[0]})
    const receipt=await model.forget({contextId,challenge},{signal,origin})
    if(signal.aborted||receipt?.cleared!==true||receipt.contextId!==contextId||receipt.challenge!==challenge||
      views.get(key)!==v)return null
    views.delete(key)
    delivery.forget(contextId)
    counts.forgotten++
    return {contextId,key,actor,epoch,challenge,...rest,cleared:true}
  }
  const policy={
    get revision(){return JSON.stringify([revision,options.policy.revision,!!advice])},
    project(item,opts){
      const p=advice?advice.project(item,opts):options.policy.project(item,opts)
      const key=item.target.slice(item.target.indexOf(':')+1)
      if(p&&!p.then&&screen.accept('share',key,p.text))return p
      return null
    },
    maySend(d){
      const key=d.target.slice(d.target.indexOf(':')+1)
      const proof=approvals.get(key)
      return !!proof&&!d.delegate&&d.target===d.source&&proof.digest===approveDigest(d)&&
        proof.v===views.get(key)&&screen.accept('reply',key,d.text,proof.tail)&&options.policy.maySend(d)===true
    },
    maySendBatch:(d,list)=>!options.policy.maySendBatch||options.policy.maySendBatch(d,list)===true
  }
  function safe(v,text){
    if(screen.accept('input',v.key,text))return text
    counts.redacted++
    return hidden
  }
  function message(v,m,sent=false){
    const text=safe(v,m.text)
    if(sent)return {name:'我',text}
    const label=m.profile?.label
    if(m.person&&!v.names.has(m.person))v.names.set(m.person,'成员'+v.nextMember++)
    const alias=v.names.get(m.person)
    const named=alias&&label&&screen.accept('label',v.key,label)
    const name=named?label:alias??'访客'
    const relation=m.profile?.relationship
    return {name,text,...(named?{member:alias}:{}),
      ...(relation&&screen.accept('label',v.key,relation)?{relationship:relation}:{})}
  }
  function row(v,r){
    return {no:r.no,input:r.input.map(m=>message(v,m)),sent:r.sent.map(m=>message(v,m,true)),
      ...(r.omitted?{omitted:r.omitted}:{})}
  }
  function material(v,work,helper){
    const {key}=v
    // Cached incoming text can lose approval even between two restores.
    // Project it again before comparing overlapping recent rows. Never edit
    // the archive or mask accepted replies in the disclosure review trail.
    for(const row of v.history)for(const m of row.input){
      if(m.text!==hidden)m.text=safe(v,m.text)
      if(m.member&&!screen.accept('label',key,m.name)){
        m.name=m.member
        delete m.member
      }
      if(m.relationship&&!screen.accept('label',key,m.relationship))delete m.relationship
    }
    const recent=recentRows(helper.readRecent,work.target_session_id).map(r=>row(v,r))
    const pending=(recent.at(-1)?.no??0)%cfg.every
    // A longer tail can select only rows which still exist. Never resurrect
    // expired rows from the in-process cache after an archive rotation.
    v.history=service.retainedFrom?mergeRows(v.history,recent,service.retainedFrom(key),true):
      mergeRows(v.history,recent,cfg.every*cfg.keep+pending)
    const input=work.newMessages.map(m=>({...message(v,m),addressed:work.directed_seqs?.includes(m.seq)===true}))
    // Keep the member join bounded as well. Never recycle a number inside
    // this context. An approved label alone is not an identity.
    const names=new Set([...input,...v.history.flatMap(r=>r.input)].map(m=>m.member??m.name))
    for(const [handle,alias] of v.names)if(!names.has(alias))v.names.delete(handle)
    return {target:seats.get(key),kind:key.split(':')[0],input,history:structuredClone(v.history),
      ...(v.history.length?{historyGuide}:{}),
      style:v.style,...(v.reminder?{reminder:v.reminder}:{}),
      shared:service.context(key).map(m=>m.text).filter(s=>screen.accept('share',key,s))}
  }
  function provider(home,{session,runtime,takeover,admin}){
    if(admin)adminKey=home
    ids.set(home,session)
    commands.set(home,takeover)
    service=runtime
    return {turnTimeoutMs:settings.turnTimeoutMs??60000,waitMs:settings.waitMs??30000,
      async onCommitted({work_id,epoch,consumer,signal}){
        advice?.forget(consumer.key)
        const entry=proposals.get(consumer.key)
        if(!entry||entry.id!==work_id)return
        proposals.delete(consumer.key)
        if(entry.v.epoch!==epoch||entry.v.contextId!==consumer.contextId||
          !current(entry.v,signal))return
        await controls.commit(entry.token)
      },
      restore(page,{consumer,signal}){
        const v=view(consumer)
        need(current(v,signal)&&ids.get(home)===v.actor&&ids.get(v.key)===page.target_session_id&&
          page.page===v.pages.length+1)
        v.pages.push(page)
        if(page.page===page.pages){
          const {rows,events}=decodePages(v.pages,page.target_session_id)
          v.history=rows.map(r=>row(v,r))
          if(v.phase==='normal'&&rows.length)v.phase='restart'
          v.events=events
          v.pages=[]
        }
        return true
      },
      async decide(work,helper){
        const {consumer,signal}=helper,v=view(consumer),{key}=v
        need(current(v,signal)&&v.actor===ids.get(home)&&v.epoch===work.epoch&&
          work.target_session_id===ids.get(key)&&!v.pages.length)
        approvals.delete(key)
        proposals.delete(key)
        const packet=material(v,work,helper)
        if(work.can_reply===false||packet.input.every(m=>m.text===hidden))return silent()
        if(controls)packet.control=controls.offer(home,key)
        if(advice){
          packet.memory=await advice.present(v,work,helper)
          if(options.directCrossRead)packet.memory.choices=packet.memory.choices.filter(action=>action!=='public')
        }
        const tail=v.history.flatMap(r=>r.sent.map(s=>s.text)).slice(-32)
        need(current(v,signal))
        counts.requests++
        const raw=await delivery.ask(packet,{contextId:v.contextId,seat:seats.get(home),signal,
          trustedStyle:v.styleTrusted===true,
          ...(model.tracksWork?{workId:work.work_id}:{})},v.phase,()=>{
          need(current(v,signal))
          // Revalidate the original work/token even after an asynchronous cache ACK.
          if(model.needsLiveGuard===true)helper.revalidate()
          else if(model.exchange)helper.readRecent(1)
        })
        need(current(v,signal))
        if(v.phase!=='takeover')v.phase='normal'
        const parsed=response.safeParse(raw)
        if(!parsed.success){counts.blocked++;return silent()}
        const {reply,control,memory}=parsed.data
        if(reply!==null&&!screen.accept('reply',key,reply,tail,work.newMessages?.[0]?.text)){counts.blocked++;return silent()}
        if(control)proposals.set(key,{id:work.work_id,v,token:controls.stage(packet.control,control)})
        const changes=advice?.prepare(v,work,packet,memory,reply)??{}
        if(reply===null)return {...silent(),...changes}
        const digest=approveDigest({target:ids.get(key)+':'+key,actor:v.actor,workId:work.work_id,epoch:v.epoch,type:'text',text:reply})
        approvals.set(key,{v,digest,tail})
        return {action:'SEND',items:[reply],...changes}
      }}
  }
  const plan=createResidentPlan({...options,policy,discard,
    // The live Basic route authenticates its own one-chat dispatch. Reuse the
    // content, scope, disclosure and batch rules without a draft-model proof.
    async confirmNative({key,actor,epoch,signal}){
      const v=views.get(key)
      if(!v||v.actor!==actor||v.epoch!==epoch||v.pages.length||!current(v,signal)||
        typeof settings.confirmNative!=='function')return false
      const home=keys.find(k=>service.sessionOwner(k)===actor)
      if(!home)return false
      const request={contextId:v.contextId,seat:seats.get(home),target:seats.get(key),
        kind:key.split(':')[0],sessionId:actor,action:'ask',challenge:randomUUID()}
      const proof=await settings.confirmNative(request,{signal})
      return current(v,signal)&&isDeepStrictEqual(proof,{...request,authorized:true})
    },
    reviewNative(key,draft,previous,items,question){
      return screen.accept('reply',key,draft.text,previous,question)&&options.policy.maySend(draft)===true&&
        (!options.policy.maySendBatch||options.policy.maySendBatch(draft,items)===true)
    },
    suggestionFor:advice?.suggestionFor,authorizeSpecial:advice?.authorizeSpecial,
    consume(page,meta){
      const v=view(meta.consumer)
      if(!current(v,meta.signal)||!page.updates.every(e=>screen.accept('share',v.key,e.text)))return null
      return {consumed:true,token:page.token}
    },
    persona:{...(loadRole?{load:loadRole}:{}),deliver(page,meta){
      const v=view(meta.consumer)
      // With no override, openPersona obtains exactly the text selected by
      // bridge.projectRole, behind the host's persona permission. It belongs
      // only in the style field. Never feed that text to the chat reviewer.
      // An alternative loader does not inherit this source's trust.
      if(!current(v,meta.signal))return null
      if(page.clear){
        delete v.style
        delete v.reminder
        delete v.styleTrusted
        return {accepted:true,token:page.token}
      }
      // The legacy stub mentions a tool. This adapter has no tool capability.
      // Derive reminders only from the already approved full role.
      const text=page.full?page.text:'沿用已确认的人格和语气。'
      if(loadRole&&!screen.accept('persona',v.key,text))return null
      if(page.full){v.style=text;v.styleTrusted=!loadRole;delete v.reminder}
      else if(!v.style)return null
      else v.reminder=text
      return {accepted:true,token:page.token}
    }}
  },{provider,pollMs:settings.pollMs,supervision:settings.supervision,onState:settings.onState})
  return Object.freeze({plan,install:()=>installProjectMemory(plan),counts:()=>({...counts}),cost:delivery.stats})
}
