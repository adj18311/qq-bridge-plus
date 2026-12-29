import { basicCompanion } from './resident/basic-companion.mjs'
import {lifecycleAccess,openTransferGuard} from './continuity/replacement.mjs'
import { requirePreparation } from './continuity/super-start.mjs'
import { normalizeConsoleSettings,mergeConsoleSettings,toRuntimeSettings } from './console-settings.mjs'
import { openHistory } from './history.mjs'
import { openConsumerGuard } from './consumer-guard.mjs'
import { consistentReceipt } from './outbox.mjs'
import { unsafeGroupText,outboundScreen } from './policy.mjs'
import { openPersona } from './persona.mjs'
import { startSessionLoop } from './runner.mjs'
import { lstatSync, mkdirSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { assertQQ, assertSid, config, identity, normalizeTakeoverLimit } from './config.mjs'
import { openStore } from './store.mjs'
import { openSessionHost, reviewBinding } from './host.mjs'

function bindings(keys,bridge) {
  if(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length)
    throw Error('BAD_SCOPE')
  const owner='private:'+assertQQ(bridge.ownerQQ)
  if(!keys.includes(owner))throw Error('MISSING_OWNER')
  const byChat=new Map(),byActor=new Map()
  for(const key of keys) {
    if(typeof key!=='string'||!/^(group|private):[1-9]\d*$/.test(key))throw Error('BAD_CHAT')
    const [kind,qq]=key.split(':')
    const sid=assertSid(bridge.session(key))
    if(byActor.has(sid))throw Error('DUPLICATE_BINDING')
    const entry={key,sid,kind,qq}
    byChat.set(key,entry)
    byActor.set(sid,entry)
  }
  return {byChat,byActor,owner}
}

export function validateRuntime(options,bridge) {
  assertQQ(options.botQQ)
  if(options.requireDiscardProof!==undefined&&typeof options.requireDiscardProof!=='boolean'||
    options.authorizeConsumer!==undefined&&(options.requireDiscardProof!==true||typeof options.authorizeConsumer!=='function')||
    !isAbsolute(options.root)||[options.allow,options.consume,options.discard,options.policy?.project,
    options.policy?.maySend,bridge?.session,bridge?.authenticate,bridge?.active,bridge?.toolEnabled,
    bridge?.send,bridge?.onFault,bridge?.source?.on,bridge?.source?.off].some(f=>typeof f!=='function')||
    typeof options.policy.revision!=='string'||!options.policy.revision.trim())throw Error('BAD_RUNTIME')
  return config(options.settings)
}

// Only trusted startup code supplies the scope, the current session registry,
// policy and transport. No network listener or tool is created by this module.
export function openBridgeRuntime(options,bridge,preparation) {
  if(options?.enabled!==true)return null
  const startup=requirePreparation(preparation,options)
  const settings=validateRuntime(options,bridge)
  const takeoverLimit=normalizeTakeoverLimit(options.takeoverLimit)
  let writerSettings=settings
  let consoleSettings=normalizeConsoleSettings({
    takeoverLimit,every:settings.every,keep:settings.keep,crossReadEvery:settings.sync,
    takeoverTail:settings.tail,replacementTail:settings.tail,specialMaxBytes:settings.maxBytes,
    ...options.consoleSettings
  })
  function applyConsoleSettings(patch={}){
    if(closed)throw Error('CLOSED')
    const next=mergeConsoleSettings(consoleSettings,patch)
    const {every,keep,sync,tail,maxBytes}=toRuntimeSettings(next)
    const writer=config({every,keep,sync,tail,maxBytes})
    startup?.updateSettings(writer,next.replacementTail)
    consoleSettings=next
    writerSettings=writer
    options.onConsoleSettings?.(next)
    return consoleSettings
  }
  function log(event){
    try{options.onConsoleEvent?.(event)}catch{/* An unavailable audit sink must not duplicate a reply. */}
  }
  const alerts=new Set()
  function notifyFull(key){
    const allowed=()=>current(owner)&&current(key)&&bridge.ownerQQ===owner.slice(8)&&
      (!bridge.isAdminPrivate||bridge.isAdminPrivate(owner)===true)&&
      bridge.allowed(owner)===true&&bridge.allowed(key)===true&&bridge.active()===true&&
      bridge.toolEnabled('qq_send_message')===true
    const job=Promise.resolve().then(async()=>{
      const ok=allowed()&&await bridge.send({key:owner,sourceKey:owner,text:key+'，特殊记忆已满，请尽快处理。'},allowed)
      if(ok?.status!=='sent')throw Error('NOTICE_UNAVAILABLE')
      log({session:key,type:'special-notice',result:'ok'})
    }).catch(()=>log({session:key,type:'special-notice',result:'failed',reason:'NOTICE_UNAVAILABLE'}))
    alerts.add(job)
    job.finally(()=>alerts.delete(job))
  }
  const {root,botQQ,allow,policy,consume,discard,requireDiscardProof=false}=options
  const isBot=uid=>uid===botQQ||Number.isSafeInteger(uid)&&String(uid)===botQQ
  const clock=()=>{
    const now=options.clock===undefined?Date.now():options.clock()
    if(!Number.isSafeInteger(now)||now<1||now>8640000000000000)throw Error('BAD_CLOCK')
    return now
  }
  clock()
  const {byChat,byActor,owner}=bindings(options.keys,bridge)
  const persona=openPersona(options.persona,bridge.projectRole)
  const history=openHistory(options.history,botQQ)
  const revoked=new Set(),lateSources=new Map(),changing=new Set()
  let admin=byChat.get(owner).sid
  const waits=new Map(),drivers=new Map(),manual=new Map(),driverCall=Symbol()
  const supervised=new Map()
  // Bind each automatic step to the exact consumer that received it. Do not
  // look up a replacement consumer after a revoke or expose its signal in JSON.
  const stepScopes=new WeakMap()
  // One most recently exposed work or restore sequence per target. A confirmed
  // discard can reopen this same epoch, but never renews an old delivery.
  const exposed=new Map()
  let closed=false
  function current(key) {
    const entry=byChat.get(key)
    if(!entry||closed||revoked.has(key))return false
    if(bridge.session(key)!==entry.sid)revoked.add(key)
    return !revoked.has(key)
  }
  function requireChat(key) {
    if(closed)throw Error('CLOSED')
    if(!byChat.has(key))throw Error('UNKNOWN_CHAT')
    if(!current(key)||!current(owner))throw Error('STALE_BINDING')
    return byChat.get(key)
  }
  function permitted(meta) {
    const actor=byActor.get(meta.actor)
    if(actor && !['restore','check'].includes(meta.operation) &&
      (bridge.reachable?.(actor.key)===false||bridge.reachable?.(meta.key)===false))return false
    return !!actor&&current(owner)&&current(actor.key)&&current(meta.key)&&
      (!startup||startup.allowed(actor.key,meta.key,meta.operation))&&allow(meta)===true
  }
  function check(auth,name) {
    const {key,token}=auth??{}
    const entry=requireChat(key)
    if(startup?.public.status(key).paused)throw Error('SUPER_PAUSED')
    if(bridge.reachable?.(key)===false||bridge.active()!==true||typeof token!=='string'||!token||
       bridge.authenticate(key,token)!==true||bridge.toolEnabled(name)!==true)throw Error('FORBIDDEN')
    return entry.sid
  }
  function usable({key,actor}) {
    return bridge.active()===true&&current(owner)&&current(key)&&current(byActor.get(actor)?.key)
  }
  // Validate all identities before creating any directories. openStore also
  // checks the entire path and the persistent session-to-chat binding.
  mkdirSync(root,{recursive:true})
  if(lstatSync(root).isSymbolicLink())throw Error('BAD_RUNTIME_ROOT')
  const stores=[...byChat.values()].map(entry=>startup?startup.store(entry):openStore(root,entry,{settings}))
  const byTarget=new Map([...byChat.values()].map(e=>[identity(e),e]))
  function receiptRoute(receipt,{target,actor}) {
    // Audit receipts intentionally omit the optional chat key. A destination
    // outside this host cannot retire its share of a delegated delivery.
    return byTarget.has(target)&&(!Object.hasOwn(receipt,'key')||receipt.key===byTarget.get(target).key)&&
      (!Object.hasOwn(receipt,'sourceKey')||receipt.sourceKey===byActor.get(actor)?.key)&&
      (!Object.hasOwn(receipt,'uid')||isBot(receipt.uid))
  }
  const refreshing=new Map()
  const scopes=openConsumerGuard({stores,discard,policy,requireDiscardProof,timeoutMs:options.deliveryTimeoutMs,
    authorizeConsumer:options.authorizeConsumer,
    onCleared:key=>{if(!refreshing.has(key))host.contextAvailable(key)},
    permitted:({actor,key})=>permitted({actor,key,target:identity(byChat.get(key)),operation:'context'}),
    inspect:key=>host.status(key),forget:key=>{host.resetContext(key);persona?.reset(key)}})
  function validExposure(key,actor,workId) {
    const prior=exposed.get(key)
    return !!prior&&prior.actor===actor&&prior.workId===workId&&
      !prior.signal.aborted&&scopes.valid(prior)
  }
  function validateContinuation(key,actor,args) {
    const workId=args.completed_work_id??args.special_read?.work_id
    if(!validExposure(key,actor,workId))
      throw Error(args.restore_ack?'STALE_RESTORE':'STALE_WORK')
  }
  function manualArgs(actor,name,args) {
    if(!args||typeof args!=='object'||Array.isArray(args))throw Error('INVALID_ARGUMENTS')
    const {contextId,...raw}=args
    const work=raw.completed_work_id??raw.special_read?.work_id??raw.work_id
    if(work!==undefined||raw.restore_ack){
      // Delegate dispatch runs on the source actor's work. All other operations
      // use the selected target, which the host normalizes before validation.
      const target=name==='qq_delegate'?actor:raw.target_session_id??actor
      const key=typeof target==='string'&&byActor.get(target.trim())?.key
      const id=typeof work==='string'?work.trim():work
      if(!contextId||exposed.get(key)?.consumer?.contextId!==contextId||!validExposure(key,actor,id))
        throw Error(raw.restore_ack?'STALE_RESTORE':'STALE_WORK')
    }
    return raw
  }
  // A transport can queue a draft after the decision returned. Recheck the
  // permissions that authorized that decision at the actual send boundary.
  function supervisedDelivery(key,{actor,workId,epoch,attempt}) {
    const access=supervised.get(actor)
    if(!access)return true
    const work={work_id:workId,epoch,attempt,special:exposed.get(key).special}
    return check(access,'qq_check_takeover')===actor&&
      (!persona||permitted({actor,key,target:identity(byChat.get(key)),operation:'persona'}))&&
      host.modelStep(key,actor,work,'delivery')===true
  }
  const guardedPolicy={
    get revision(){return policy.revision},
    maySend:d=>{
      const key=byTarget.get(d.source)?.key
      return !!key&&validExposure(key,d.actor,d.workId)&&exposed.get(key).epoch===d.epoch&&
        supervisedDelivery(key,d)&&policy.maySend(d)===true
    },
    maySendBatch(draft,items){
      if(draft.target.includes(':group:')){
        const unsafe=outboundScreen(draft)
        if(items.some(unsafe)||unsafe(items.join('\n')))return false
      }
      return !policy.maySendBatch||policy.maySendBatch(draft,items)===true
    },
    project(item,opts){
      const from=byTarget.get(item.source)?.key,to=byTarget.get(item.target)?.key
      if(!current(from)||!current(to)||startup&&(startup.public.status(from).paused||startup.public.status(to).paused))return null
      const {record}=item
      if(record?.parts&&(record.scope!=='shareable'||record.related_memory_id||
        !['fact','behavior','preference'].includes(record.kind)))return null
      if(record?.input?.some(m=>!m.uid||m.unlinked))return null
      const result=policy.project(item,opts)
      if(!result)return null
      if(result.then||typeof result.text!=='string'||typeof result.kind!=='string')throw Error('BAD_PROJECTION')
      if(item.target.includes(':group:')&&unsafeGroupText(result.text))return null
      return {id:item.id,kind:result.kind,text:result.text}
    }
  }
  const takeoverRecovery=options.takeoverRecovery===true?{
    authorize(auth,key){
      if(auth?.key!==owner||key===owner)throw Error('FORBIDDEN')
      const actor=check({key:owner,token:auth.token},'qq_takeover')
      const target=identity(requireChat(key))
      if(!host.bind(admin).enabled('qq_takeover'))throw Error('DISABLED')
      return actor===admin&&permitted({actor,key,target,operation:'takeover'})&&
        permitted({actor,key,target,operation:'takeoverRecovery'})
    },
    canRestore(actor){
      return host.bind(actor).enabled('qq_check_takeover')&&bridge.toolEnabled('qq_check_takeover')===true
    },
    stopped(actor){
      const key=byActor.get(actor)?.key
      requireChat(key)
      return !drivers.has(key)&&!manual.has(key)
    }
  }:undefined
  const parkDeferred=actor=>(options.authorizeConsumer!==undefined||options.basicCompanion===true&&!!(bridge.basic?.native&&bridge.basic.restoreBacklog))&&supervised.has(actor)
  let basic
  const nativeBusy=key=>basic?.busy(key)===true
  const host=openSessionHost({basicBusy:nativeBusy,
    beforeReturn:(key,actor)=>basic?.beforeReturn(key,actor),
    settleWaiting:(key,allowed)=>basic?.settleWaiting(key,allowed),
    stores,admin,botQQ,reseat:!!startup,changing:key=>changing.has(key),multiWait:true,parkDeferred,allow:permitted,clock,requireResumeEpoch:true,takeoverRecovery,
    // Cooperative Basic has no history reader by default. Match its native
    // acknowledgement policy for new captures on an actual reopened socket.
    continueEmptyOnLive:key=>!!basic&&!options.history&&!options.snowHistory&&
      (startup.public.status(key).ready||bridge.basic.transportOpen?.()===true),
    takeoverLimit, currentTakeoverLimit:()=>consoleSettings.takeoverLimit,
    takeoverEnabled:()=>consoleSettings.takeoverEnabled,
    crossReadEnabled:()=>consoleSettings.crossReadEnabled,
    directCrossRead:options.directCrossRead===true?binding=>{
      const key=binding.slice(binding.indexOf(':')+1)
      return binding===byChat.get(key)?.sid+':'+key&&current(key)&&bridge.allowed(key)===true&&!changing.has(key)
    }:null,
    roundPolicy:()=>({settings:writerSettings,crossReadEnabled:consoleSettings.crossReadEnabled}),
    onSync:(key,r)=>{
      const reason=!r?'UNAVAILABLE':r.reason??(r.pending?'SYNC_PENDING':null)
      log({session:key,type:'cross-read',result:reason?(r?.injected||r?.filesRead?'partial':'failed'):'ok',
        ...(reason?{reason}:{}),...(r?.manual?{manual:true}:{}),...(r?.stage?{stage:r.stage,filesRead:r.filesRead,eventsRead:r.eventsRead,injected:r.injected}:{})})
    },
    onWriteFailure:(key,special)=>log({session:key,type:special?'special':'archive',result:'failed',reason:'WRITE_FAILED'}),
    onTakeover:(key,actor,action,r)=>log({session:key,type:'takeover',actor,action,
      result:r.success?r.status??'ok':'failed',reason:r.success?undefined:r.reason??'REJECTED'}),
    afterComplete:(r,key)=>{
      if(r.archive)log({session:key,type:'archive',result:'ok'})
      // A stale version or late authorization failure can reject the edit
      // before the writer runs. The final outcome still belongs in the audit.
      const special=r.special_result?.status??r.special
      if(special&&special!=='none'){
        log({session:key,type:'special',result:special==='updated'?'ok':'failed',
          reason:special==='limit'?'SPECIAL_LIMIT':special==='stale'?'STALE':special==='updated'?undefined:'REJECTED'})
        if(special==='limit')notifyFull(key)
      }
    },
    linkPeople:true,reviewPerson:options.reviewPerson,validateContinuation,supervising:actor=>supervised.has(actor),
    suggestionFor:options.suggestionFor,authorizeSpecial:options.authorizeSpecial,
    onChange:({key,actor})=>{
      persona?.reset(key);scopes.clear(key)
      basic?.changed(key,actor)
      log({session:key,type:'control',actor,result:actor===byChat.get(key)?.sid?'RETURNED':'CONTROLLED'})
    },
    onInvalidate:key=>{scopes.clear(key)},
    policy:guardedPolicy,tools:options.tools,limits:options.limits,batchSize:options.batchSize,
    replyQuietMs:options.replyQuietMs,timeoutMs:options.timeoutMs,deliveryTimeoutMs:options.deliveryTimeoutMs,
    releaseWake:options.releaseWake,
    nativeBacklog:key=>basic?.returnsBacklog(key)===true,
    deferred:key=>basic?.returnsBacklog(key)||basic?.deferred(key)||scopes.deferred(key)||refreshing.has(key)||requireDiscardProof&&host.contextPending(key),
    canUseContext:meta=>usable(meta)&&(!startup||startup.public.status(meta.key).ready)&&!refreshing.has(meta.key)&&!scopes.deferred(meta.key)&&
      (!requireDiscardProof||!scopes.blocked(meta.key)),
    async consume(page,meta) {
      if(!usable(meta))return null
      const scope=await scopes.enter(meta)
      const signal=AbortSignal.any([meta.signal,scope])
      if(signal.aborted||!usable(meta))return null
      const consumer=scopes.consumer(meta,scope)
      const reply=await consume(page,{...meta,signal,...(consumer?{consumer,contextId:consumer.contextId}:{})})
      return !signal.aborted&&scopes.valid(meta)&&usable(meta)?reply:null
    },
    discard:meta=>scopes.clear(meta.key),
    async send(draft,authorized) {
      const {key}=byTarget.get(draft.target)
      requireChat(key)
      const actor=byActor.get(draft.actor)
      const scope=exposed.get(byTarget.get(draft.source)?.key)?.signal
      const stillAllowed=()=>authorized(()=>!!scope&&usable({actor:draft.actor,key}),scope)
      const receipt=await bridge.send({...draft,key,sourceKey:actor.key},stillAllowed)
      if(!consistentReceipt(draft,receipt)||!receiptRoute(receipt,draft))return null
      if(receipt?.status==='failed')return {...draft,status:'failed'}
      if(receipt?.status!=='sent')return null
      return {...draft,status:'sent',uid:botQQ,name:receipt.name,at:receipt.at,messageId:receipt.messageId}
    }
  })
  try {
    host.inbound.watchConnection(bridge.source,[...byChat.keys()],bridge.onFault,
      options.basicCompanion===true&&bridge.basic?.transportOpen?.()===true)
  } catch(error) {host.close();throw error}
  function reviewContexts(){
    scopes.review()
    for(const key of byChat.keys())host.context(key)
    return scopes.drain()
  }
  async function drain(){await host.drain();await scopes.drain();await Promise.all([...alerts])}
  function injectPersona(meta,step,abort,invalidated,recheck) {
    const {key,actor,epoch}=meta
    const current=()=>{
      if(!scopes.valid(meta)||!recheck()||
         !permitted({actor,key,target:identity(byChat.get(key)),operation:'persona'}))return false
      const status=host.status(key)
      return status.actor===actor&&status.epoch===epoch&&!status.frozen
    }
    return persona.inject({...meta,step,consumer:scopes.consumer(meta,invalidated),
      signal:abort?AbortSignal.any([abort,invalidated]):invalidated,
      current,memory:()=>host.context(key)})
  }
  function start(auth,provider,supervision) {
    const access={key:auth?.key,token:auth?.token}
    const ownerId=check(access,'qq_check_takeover')
    if(drivers.has(access.key))throw Error('ALREADY_RUNNING')
    if(manual.has(access.key))throw Error('CALL_IN_PROGRESS')
    if(host.status(access.key).frozen)throw Error('FROZEN')
    function boundWork(work) {
      const actor=check(access,'qq_check_takeover')
      const key=byActor.get(work.target_session_id)?.key
      if(!key||!validExposure(key,actor,work.work_id)||
         stepScopes.get(work)?.signal!==exposed.get(key).signal)throw Error('STALE_WORK')
      return {key,actor}
    }
    // Retry a persisted, possibly interrupted retirement before multi-wait
    // can park this actor. Only the configured plan marks an attached store.
    // The normal guard still checks the original grant and a fresh receipt.
    const call=(name,args,signal)=>{
      const invoke=()=>runtime.invoke(access,name,args,signal,driverCall)
      if(name!=='qq_check_takeover'||!startup||supervision===undefined||!options.authorizeConsumer||
         !options.claimStartupScope?.(access.key)||!scopes.blocked(access.key))return invoke()
      if(check(access,name)!==ownerId||signal.aborted)throw Error('STALE_BINDING')
      return scopes.retry(access.key).then(ok=>{
        if(signal.aborted||check(access,name)!==ownerId)throw Error('STALE_BINDING')
        return ok?invoke():{action:'CONTEXT_CLEAR_REQUIRED'}
      })
    }
    const driver=startSessionLoop({...provider,drain,
      scopeFor:step=>stepScopes.get(step)?.signal??AbortSignal.abort(),
      consumerFor:step=>stepScopes.get(step)?.consumer,
      // The loop yields between receiving a page and invoking the provider.
      // Revalidate the original grant after that yield without opening a new one.
      validateStep:step=>{
        const {key}=boundWork(step)
        const prior=exposed.get(key)
        const current=scopes.consumer(prior,prior.signal)
        if(current?.contextId!==stepScopes.get(step)?.consumer?.contextId)throw Error('STALE_WORK')
      },
      modelStep:(work,stage,maxRetries)=>{
        const {key,actor}=boundWork(work)
        if(persona&&!permitted({actor,key,target:identity(byChat.get(key)),operation:'persona'}))throw Error('FORBIDDEN')
        const result=host.modelStep(key,actor,work,stage,maxRetries)
        // The reviewer may have lost authority while redacting all inputs.
        // Validate even a SILENT result before completing the held work.
        if(stage==='validate'&&options.authorizeConsumer){
          const prior=exposed.get(key)
          const current=scopes.consumer(prior,prior.signal)
          if(current.contextId!==stepScopes.get(work)?.consumer?.contextId)throw Error('STALE_WORK')
        }
        return result
      },
      refreshRole:persona?(work,signal)=>{
        const {key,actor}=boundWork(work)
        return injectPersona({key,actor,epoch:work.epoch},work,signal,stepScopes.get(work).signal,
          ()=>!signal.aborted&&check(access,'qq_check_takeover')===actor)
      }:undefined,
      readRecent:(work,page,signal)=>{
        const {key,actor}=boundWork(work)
        return host.readRecent(key,actor,work,page,signal)
      },
      call},supervision)
    try {host.recovery.reportActor(access.key,'AVAILABLE')}
    catch(error){driver.stop();throw error}
    drivers.set(access.key,driver)
    if(supervision!==undefined)supervised.set(ownerId,access)
    driver.done.then(({reason})=>{
      drivers.delete(access.key)
      supervised.delete(ownerId)
      if(!closed&&reason!=='CANCELLED'){
        try{host.recovery.reportActor(access.key,'INTERRUPTED',{onlyAvailable:true})}
        catch{bridge.onFault({key:access.key,code:'RECOVERY_RECORD_FAILED'})}
      }
    })
    return driver
  }
  if(bridge.basic&&startup&&options.basicCompanion===true){
    basic=basicCompanion({bridge,host,keys:[...byChat.keys()],startup,current,log,botQQ,clock,
      replacing:key=>changing.has(key),
      confirm:options.confirmNative,
      review:(key,draft,prior,items,question)=>guardedPolicy.maySendBatch(draft,items)&&
        options.reviewNative(key,draft,prior,items,question),
      available:key=>bridge.active()===true&&current(owner)&&!changing.has(key)&&!refreshing.has(key)&&
        !scopes.deferred(key)&&!scopes.blocked(key)&&!host.contextPending(key),
      driverIdle:key=>['WAITING','SUSPENDED'].includes(drivers.get(key)?.state().phase),
      policy:()=>({settings:writerSettings,crossReadEnabled:consoleSettings.crossReadEnabled})})
  }
  const runtime=Object.freeze({
    ...(basic?{basic,async basicControl(auth,name,args,signal,deliver){
      if(!['qq_takeover','qq_check_takeover','qq_supermemory_special','qq_supermemory_cross_read'].includes(name)||signal?.aborted)
        throw Error('FORBIDDEN')
      // The journal follows the selected QQ chat, including during a handoff.
      // Never accept a supplied target's own token or a stale/mismatched route.
      const manual=name==='qq_supermemory_cross_read'
      if(manual&&(!args||Object.keys(args).length))throw Error('FORBIDDEN')
      if((name==='qq_supermemory_special'||manual)&&basic.multi?.managed(auth.key)){
        const route=basic.multi.routeFor(auth.key)
        if(!route?.processing())throw Error('FORBIDDEN')
        const holder={key:route.home,token:auth.token}
        const allowed=()=>check(holder,name)===route.actor&&
          bridge.basic.canUse?.(holder.key,holder.token,name)===true&&route.processing()
        if(!allowed()||!await route.confirm()||signal?.aborted||!allowed())throw Error('FORBIDDEN')
        return manual?host.manualCrossRead(auth.key,deliver):basic.special(auth.key,args,route)
      }
      const actor=check(auth,name),key=auth.key
      if(bridge.basic.canUse?.(key,auth.token,name)!==true)throw Error('FORBIDDEN')
      const state=host.status(key)
      const retained=basic.multi?.controls(key)&&(name==='qq_check_takeover'||
        name==='qq_takeover'&&(args?.release===true||args?.withdraw_pending_id!==undefined))
      if(changing.has(key)||!current(key)||state.actor!==actor&&!retained||state.frozen||
        !startup.public.status(key).ready||!permitted({actor,key,target:identity(byChat.get(key)),operation:'check'}))
        throw Error('FORBIDDEN')

      const guide=controlling=>(state.actor!==actor?'本会话已被接管，只监听你直接接管的目标，不处理本会话来信。':'')+
        '接管期间仍使用自己的 DSH 会话和原令牌。继续调用 qq_wait_for_messages，普通等待会监听当前由你处理的所有会话。按返回的 key 使用原 QQ 工具，短等待 purpose=reply 用于回复前静默。不要索取其他令牌、混用各会话内容或转述私聊。直接在 DSH 输入的消息只在 DSH 回复。'+
        (basic.multi&&bridge.isAdminPrivate(key)?basic.multi.ownerSendHint:'')+
        (controlling&&basic.multi?basic.multi.returnHint:'')
      if(name==='qq_takeover'){
        const result=await runtime.invoke(auth,name,args,signal)
        return basic.multi&&result.success&&['CONTROLLED','PENDING'].includes(result.status)?
          {...result,hint:guide(result.status==='CONTROLLED')}:result
      }
      if(manual){
        if(basic.driver(key,'agent'))throw Error('FORBIDDEN')
        return host.manualCrossRead(key,deliver)
      }
      if(name==='qq_supermemory_special')return basic.special(key,args)
      if(!host.bind(actor).enabled(name)||!args||Object.keys(args).length)throw Error('FORBIDDEN')
      const status=state.pending?'PENDING':basic.controls(actor)?'CONTROLLING':'FREE'
      return {status,...(status==='CONTROLLING'?{hint:basic.multi?guide(true):'接管期间仍使用自己的 DSH 会话。直接在 DSH 输入的内容只在 DSH 回复，不代表收到 QQ 来信。宿主会按来源分别派发 QQ 消息并发送回复。不要猜测来源、切换会话凭据或自行向目标发送。'}:{}),
        enabled:consoleSettings.takeoverEnabled&&bridge.toolEnabled('qq_takeover')===true}
    }}:{}),
    ...(startup?{[lifecycleAccess]:Object.freeze({...openTransferGuard({startup,host,byChat,scopes,history,manual,drivers,refreshing,changing,current,
      // A Basic long wait may yield without losing an incoming message. Wait
      // for the real Desktop turn/end before reading the predecessor.
      nativeIdle:key=>!basic||!bridge.basic.working(key)&&!bridge.basic.native?.waiting(key)}),
      interrupted(key){
        if(!startup.interruptedSeat(key)||drivers.has(key)||manual.has(key)||changing.has(key)||
          !current(key)||!current(owner)||basic?.busy(key)||host.busyContext(key))return null
        return host.interrupted(key)
      },
      resumeInterrupted(key,id,valid){
        const ready=()=>valid()&&!drivers.has(key)&&!manual.has(key)&&current(key)&&current(owner)&&
          !basic?.busy(key)&&!host.busyContext(key)&&host.interrupted(key)?.id===id
        if(!ready())throw Error('STALE_WORK')
        return startup.resumeInterrupted(key,async()=>{
          if(!ready()||!await scopes.retry(key)||!ready())throw Error('CONTEXT_CLEAR_REQUIRED')
        },()=>{
          if(!ready())throw Error('STALE_WORK')
          const count=host.interrupted(key,id)
          if(count===null)throw Error('STALE_WORK')
          return count
        })
      }
    })}:{}),
    requireDiscardProof,
    // One argument is membership (whitelist/console). A second argument
    // asks who owns that particular operation, including during handoff.
    owns:(key,operation)=>byChat.has(key)&&(!operation||!basic||basic.driver(key,operation)),
    isBot,
    retire(key){
      if(closed||!byChat.has(key))return
      revoked.add(key)
      basic?.reset(key,byChat.get(key).sid)
      history.stop(key)
      host.withdrawSource(key)
      scopes.clear(key)
      persona?.reset(key)
      for(const [who,driver] of drivers)if(key===owner||key===who)driver.stop()
      const ownerId=byChat.get(key).sid
      let controller
      try{controller=host.status(key).actor}catch{controller=null}
      for(const [stop,actor] of waits){
        if(!controller||key===owner||actor===controller||actor===ownerId)stop.abort()
      }
    },
    capture(key,...args){
      requireChat(key)
      return host.capture(key,...args)
    },
    personaCount:key=>{requireChat(key);return persona?.count(key)??0},
    reviewContexts,contextBlocked:scopes.blocked,
    applyConsoleSettings,consoleSettings:()=>consoleSettings,sessionOwner:host.owner,
    releaseDeparted:host.releaseDeparted,
    async recoverPaused(){
      if(!startup||closed||!bridge.active())throw Error('UNAVAILABLE')
      const rows=await startup.recoverPaused()
      for(const row of rows)log({session:row.key,type:'recovery',result:row.ok?'ok':'failed',reason:row.reason,
        rounds:row.rounds,skipped:row.skipped===true})
      const recovered=rows.filter(r=>r.ok).length
      return {recovered,remaining:rows.length-recovered,rounds:rows.reduce((n,r)=>n+r.rounds,0)}
    },
    releaseAllTakeovers(){
      if(consoleSettings.takeoverEnabled)applyConsoleSettings({takeoverEnabled:false})
      return host.releaseAllTakeovers()
    },
    invalidateContext:key=>scopes.clear(key),
    backlog(key,settings){
      requireChat(key)
      const result=host.backlog(key,settings)
      if(host.inbound.inspect(key)?.phase==='UNRECORDED')result.openIntervals=1
      return result
    },
    backfill(key){
      const entry=requireChat(key)
      return history.backfill(key,{
        allowed:()=>bridge.active()===true&&permitted({key,actor:entry.sid,target:identity(entry),operation:'history'}),
        inspect:()=>{
          if(host.inbound.inspect(key)?.phase==='UNRECORDED')return {usable:false}
          return host.historyInterval(key)
        },
        recover:proof=>host.inbound.recover(key,proof)
      })
    },
    audit:host.recovery.audit,
    reviewTakeover:host.recovery.reviewTakeover,
    resolveTakeover:host.recovery.resolveTakeover,
    reportActor(key,code) {
      requireChat(key)
      host.recovery.reportActor(key,code)
      if(code!=='AVAILABLE')drivers.get(key)?.stop()
    },
    recover(auth,key,epoch) {
      const actor=check(auth,'qq_check_takeover')
      requireChat(key)
      if(drivers.has(auth.key)||manual.has(auth.key))throw Error('CALL_IN_PROGRESS')
      return host.recover(key,actor,epoch)
    },
    start:(auth,provider)=>start(auth,provider),
    supervise:(auth,provider,settings={})=>start(auth,provider,settings),
    async invoke(auth,name,args={},signal,capability){
      const actor=check(auth,name),key=auth.key
      // Resolve the exact chat in this authenticated runtime before the
      // existing startup, replacement and takeover checks. Never create a seat.
      if(name==='qq_takeover'&&args&&Object.hasOwn(args,'target_key')){
        if(Object.hasOwn(args,'target_session_id'))throw Error('INVALID_ARGUMENTS')
        const {target_key,...options}=args
        args={...options,target_session_id:requireChat(target_key).sid}
      }
      const external=capability!==driverCall&&name!=='qq_takeover'
      if(external&&drivers.has(key))throw Error('DRIVER_ACTIVE')
      if(external&&changing.has(key))throw Error('SUPER_REPLACING')
      if(external&&requireDiscardProof)args=manualArgs(actor,name,args)
      if(external)manual.set(key,(manual.get(key)??0)+1)
      const pending=name==='qq_wait_for_messages'?new AbortController():null
      if(pending)waits.set(pending,actor)
      try{
        const abort=pending&&signal?AbortSignal.any([signal,pending.signal]):pending?.signal??signal
        const recheck=()=>{
          try {return !abort?.aborted&&check(auth,name)===actor&&(!supervised.has(actor)||binding.enabled(name))}
          catch {return false}
        }
        // CHECK is synchronous. Pin its consumer before yielding so a discard
        // during delivery cannot turn an old page into a new same-epoch grant.
        if(startup){
          const target=byActor.get(args?.target_session_id?.trim?.()??actor)?.key
          if(target&&startup.public.status(target).paused)throw Error('SUPER_PAUSED')
          if(name==='qq_takeover'&&(changing.has(target)||changing.has(key))||
            name==='qq_delegate'&&changing.has(target))throw Error('SUPER_REPLACING')
          if(['qq_takeover','qq_delegate','qq_send_message','qq_reply'].includes(name)&&
            (!startup.public.status(key).ready||target&&!startup.public.status(target).ready))
            throw Error('SUPER_RESTORE_REQUIRED')
        }
        const binding=host.bind(actor,recheck)
        // A later sender's recognition may revoke an earlier sender's
        // approval in the same batch. Pin before projection, not only when
        // the consumer ledger is opened (which may adopt the newer policy).
        const guardProfiles=options.guardPeopleRevision===true
        const profilesAt=guardProfiles&&name==='qq_check_takeover'?policy.revision:null
        const response=binding.call(name,args,abort)
        const result=response?.then?await response:response
        if(startup&&name==='qq_check_takeover'&&result?.action==='PAUSED'&&
          !startup.public.status(key).ready&&(!args.target_session_id||args.target_session_id.trim()===actor)&&
          await startup.complete(key,actor,host,recheck)){
          if(!recheck())throw Error('STALE_BINDING')
          const changed=lateSources.get(key)
          if(changed){
            lateSources.delete(key)
            for(const other of byChat.keys())if(other!==key&&startup.public.status(other).ready)
              void host.supplement(other,changed.old.key,changed.store.key)?.catch(()=>bridge.onFault({key:other,code:'SUPER_SUPPLEMENT'}))
          }
          return {action:'WAIT'}
        }
        if(args?.completed_work_id)await reviewContexts()
        if(['PROCESS','RESUME','RESTORE','SPECIAL','SPECIAL_STALE'].includes(result?.action)){
          const target=byActor.get(result.target_session_id??args.target_session_id)
          if(!target)throw Error('UNKNOWN_TARGET')
          const {key}=target
          const epoch=result.epoch??host.status(key).epoch
          const meta={key,actor,epoch}
          const prior=exposed.get(key)
          const idleRestore=()=>{
            if(capability!==driverCall||!requireDiscardProof||result.action!=='RESTORE'||
               args.restore_ack||!recheck())return false
            const current=host.status(key)
            return current.actor===actor&&current.epoch===epoch&&!current.frozen&&
              !current.busy&&!current.pending&&!current.ready
          }
          if(result.action==='RESTORE'&&prior?.epoch===epoch&&prior.workId===undefined&&
             !validExposure(key,actor,undefined)){
            // A withdrawn partial restore must be replayed from page one.
            // Only the bound automatic actor may reset its own idle barrier.
            if(prior.signal.aborted&&!scopes.blocked(key)&&idleRestore()){
              host.recover(key,actor,epoch)
              return {action:'WAIT'}
            }
            throw Error('STALE_RESTORE')
          }
          const specialPage=result.action==='SPECIAL'||result.action==='RESTORE'&&
            result.items?.some(item=>item.id.startsWith('event:'))
          let invalidated
          try{
            invalidated=await scopes.enter(meta,{special:specialPage,
              version:result.action==='SPECIAL'?result.version:undefined})
          }catch(error){
            // A failed startup disposal isolates just this idle target. Do not
            // interrupt an active claim or skip the restore on later recovery.
            if(error?.message==='CONTEXT_CLEAR_REQUIRED'&&scopes.deferred(key)&&idleRestore()&&
               (parkDeferred(actor)||[...byChat.keys()].some(k=>k!==key&&!scopes.deferred(k)&&host.status(k).actor===actor)))
              return {action:'WAIT'}
            throw error
          }
          if(invalidated.aborted)throw Error('CONTEXT_INVALIDATED')
          if(persona)await injectPersona(meta,result,abort,invalidated,recheck)
          // A final credential check may synchronously withdraw this context.
          // Publish the grant only after that check and the original scope pass.
          if(check(auth,name)!==actor)throw Error('STALE_BINDING')
          if(invalidated.aborted||!scopes.valid(meta))throw Error('CONTEXT_CLEAR_REQUIRED')
          const consumer=scopes.consumer(meta,invalidated)
          if(invalidated.aborted||abort?.aborted)throw Error('CONTEXT_INVALIDATED')
          if(guardProfiles&&result.newMessages?.some(m=>m.profile)&&
             (profilesAt===null||profilesAt!==policy.revision)){
            // The independently authorized messages and local person handles
            // are still valid. No old display fields may cross this boundary.
            for(const message of result.newMessages)delete message.profile
          }
          if(['PROCESS','RESUME','RESTORE'].includes(result.action)){
            const special=supervised.has(actor)&&result.special?
              {version:result.special.version,editable:result.special.editable}:undefined
            exposed.set(key,{...meta,workId:result.work_id,signal:invalidated,special,consumer})
          }
          if(capability===driverCall)stepScopes.set(result,{signal:invalidated,consumer})
          else if(consumer)Object.defineProperty(result,'consumer',{value:consumer})
        }else if(check(auth,name)!==actor)throw Error('STALE_BINDING')
        return result
      }finally{
        if(pending)waits.delete(pending)
        if(external){
          if(manual.get(key)===1)manual.delete(key)
          else manual.set(key,manual.get(key)-1)
        }
      }
    },
    ...(startup?{superMemory:startup.public,[reviewBinding]:host[reviewBinding],
      retainedFrom:key=>startup.store(requireChat(key)).manifest().archives[0]?.start??1}:{}),
    inbound:host.inbound,status:host.status,
    context:key=>scopes.blocked(key)?[]:host.context(key),
    crossRead:host.crossRead,
    async drain(){
      if(closed){
        await Promise.allSettled([...drivers.values()].map(driver=>driver.done))
        await startup?.drain()
      }
      await drain()
    },
    async retry(key){
      requireChat(key)
      if(refreshing.has(key))return refreshing.get(key)
      const retry=async()=>{
        if(!await scopes.retry(key))return {pending:1}
        return host.retry(key)
      }
      if(!requireDiscardProof&&!scopes.deferred(key))return retry()
      // A discard receipt only closes the old consumer. Pending sync pages
      // must also be accepted before a fresh decision can use this target.
      const task=Promise.resolve().then(retry)
      refreshing.set(key,task)
      try{return await task}
      finally{
        refreshing.delete(key)
        if(!closed&&!scopes.blocked(key)&&!host.contextPending(key))host.contextAvailable(key)
      }
    },
    reconcile(key,receipt){
      if(receipt&&(!receiptRoute(receipt,receipt)||receipt.status==='sent'&&!isBot(receipt.uid)))
        throw Error('RECEIPT_MISMATCH')
      return host.reconcile(key,receipt?.status==='sent'?{...receipt,uid:botQQ}:receipt)
    },
    resume:host.resume,
    freeze(){
      for(const driver of drivers.values())driver.stop()
      persona?.stop()
      history.stop()
      host.freeze()
    },canRollback:host.canRollback,
    close(){
      if(closed)return
      closed=true
      history.stop()
      scopes.close()
      persona?.stop()
      for(const driver of drivers.values())driver.stop()
      try{host.close()}finally{startup?.close()}
    }
  })
  startup?.connect({change(event){
    const {key,store,next,index}=event
    const previous=event.fromHolding?next:event.previous
    const old=byChat.get(key)
    if(closed||old?.sid!==previous||drivers.has(key)||manual.has(key)||
      bridge.session(key)!==next||bridge.allowed(key)!==true)throw Error('STALE_BINDING')
    const entry={...old,sid:next}
    byActor.delete(previous)
    byTarget.delete(identity(old))
    byChat.set(key,entry)
    byActor.set(next,entry)
    byTarget.set(identity(entry),entry)
    if(key===owner)admin=next
    stores[index]=store
    exposed.delete(key)
    persona?.reset(key)
    scopes.rebind(key,store)
    host.replaceSeat({...event,previous})
    // Publishing the real store after a slow start retains the same owner.
    // Its deferred Basic timer or mention must survive until refresh().
    if(previous!==next)basic?.reset(key,previous)
    if(event.recovery)basic?.restoreDesktop(key,next,event.recovery.history)
    if(!event.holding&&basic){
      const actor=host.status(key).actor
      if(actor!==next){
        // Publishing a saved handoff registers a route without issuing a
        // new takeover. Rebind the companion and wake any parked controller.
        basic.changed(key,actor)
        host.contextAvailable(key)
      }
    }
    if(!event.holding)lateSources.set(key,event)
  }})
  return runtime
}
