import { interval,pendingStats } from './history.mjs'
import { edits } from './maintenance.mjs'
import { openPeople } from './people.mjs'
import { openRecovery } from './recovery.mjs'
import { openDelegateMarkers } from './takeover-review.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { activateOffline,contentHash,indexKey,openInbox } from './adapter.mjs'
import { openContexts } from './context.mjs'
import { openChannel } from './claim.mjs'
import { closesTakeoverCycle } from './takeover-graph.mjs'
import { assertSid,normalizeTakeoverLimit } from './config.mjs'
import { openMultiWait } from './multi-wait.mjs'
import { openInboundTransport } from './inbound-transport.mjs'
import { openReleaseWake } from './release-wake.mjs'

// No config key, environment variable, HTTP request or model parameter enables
// this harness. Only the local test process can supply the bound capability.
const context=new AsyncLocalStorage()
const hosts=new WeakMap()
// Host-only lookup. Not exported to any agent or tool registry.
export const reviewBinding=Symbol('SuperMemory material review')
export const currentOffline=()=>context.getStore()??null

const id=z.string().trim().min(1)
const seq=z.number().int().positive()
const target={target_session_id:id.optional()}
const event=z.strictObject({id,at:id,scope:z.enum(['private','origin','shareable']),
  kind:z.enum(['fact','preference','behavior','emotion','hypothesis','opinion']),
  people:z.array(z.strictObject({qq:id,name:z.string()})),parts:z.array(z.string()).length(5),
  related_memory_id:z.strictObject({source:id,id}).optional()})
const boundary={...target,completed_work_id:id.optional(),completed_epoch:seq.optional(),special_version:seq.optional(),
  events:z.array(z.union([z.strictObject({put:event}),z.strictObject({remove:id})])).optional()}
const outbound={...target,work_id:id,epoch:seq,request_id:id,items:z.array(z.string().refine(s=>s.trim().length>0)).min(1).max(32)}
const selectedWork='请沿用 qq_check_takeover 选定的 target_session_id、epoch 和 work_id。can_reply=false 时禁止发言。'
const multiWaitHelp={
  qq_wait_for_messages:'同时等待本会话和已接管会话。只返回状态，不返回正文，也不移动已读位置。reply 仅等待当前任务所在的会话。',
  qq_check_takeover:'由本工具选择本轮目标并返回 target_session_id。directed_seqs 标明唤醒本会话的消息序号。can_reply=false 的页面只供阅读，禁止发言或代发。完成时沿用本轮目标，把 work_id 作为 completed_work_id 提交。RESUME 工作还必须提交 completed_epoch，值为刚收到的 epoch。工作含 special 时，可用 special_read 逐页读取。完成时可附 special_version 和 special_edits，新增、修订或移除单条事件。只用本轮 person 标识，不传入来源、文件名或 QQ 号。',
  qq_send_message:selectedWork,
  qq_reply:selectedWork,
  qq_delegate:'can_reply=false 时禁止代发。'
}
const tools={
  qq_send_message:{flag:'sendMessage',description:'在当前任务内模拟发言，每条均复核身份和隐私，重试沿用 request_id。',schema:z.strictObject(outbound)},
  qq_reply:{flag:'reply',description:'只可引用本轮已领取的来信。',schema:z.strictObject({...outbound,reply_to_seq:seq})},
  qq_delegate:{flag:'delegate',description:'经审核向另一会话代发，不接管目标。',schema:z.strictObject({...outbound,target_session_id:id})},
  qq_takeover:{flag:'takeover',description:'申请接管目标。禁止循环接管，已有控制及待接管预约均参与检查。PENDING 已占名额，返回 pending_id。撤回自己的预约时，向同一目标传 withdraw_pending_id，值为本次 pending_id。WITHDRAWN 表示已释放名额。release 为真仅解除已生效的接管，不能与撤回同时使用。',
    schema:z.strictObject({target_session_id:id,release:z.boolean().optional(),withdraw_pending_id:z.uuidv4().exactOptional()})},
  qq_check_takeover:{flag:'checkTakeover',description:'等待前后都要检查。逐页阅读 RESTORE 的历史资料后确认页号和 token。仅在处理完当前来信时提交 completed_work_id。',
    schema:z.strictObject({...boundary,special_edits:edits.optional(),
      special_read:z.strictObject({work_id:id,epoch:seq,version:seq,page:seq}).optional(),restore_ack:z.strictObject({page:seq,token:id,consumed:z.literal(true)}).optional()})},
  qq_wait_for_messages:{flag:'waitMessages',description:'只等唤醒，随后调 qq_check_takeover。reply 只用于本轮短暂停顿。',
    schema:z.strictObject({...boundary,timeoutMs:seq.max(600000).optional(),work_id:id.optional(),
      quietMs:z.number().int().min(0).max(600000).optional(),minNewMessages:seq.optional(),
      purpose:z.enum(['reply','messages']).optional()})}
}

export function createOfflineHost(options) {
  return activateOffline({...options,open:()=>createHost(options,true)})
}

// Both entry points share the same inbox, checks and scheduling. Only the
// test harness receives the capability accepted by usingOffline().
export function openSessionHost(options) {
  return createHost(options,false)
}

function createHost(options,offline) {
    let {admin}=options
    const {stores,allow,policy,send,timeoutMs,tools:flags={},onClaim,limits,batchSize,canUseContext,onChange,
      afterComplete,fault}=options
    const takeoverLimit=normalizeTakeoverLimit(options.takeoverLimit)
    const scheduler=options.multiWait===true?openMultiWait(options):null
    const wake=scheduler&&options.releaseWake!==undefined?openReleaseWake(options,scheduler):null
    const actors=stores.map(s=>assertSid(s.key.split(':')[0]))
    const keys=stores.map(s=>s.key.split(':').slice(1).join(':'))
    if(!actors.includes(admin)||new Set(actors).size!==actors.length||
       new Set(keys).size!==keys.length||typeof allow!=='function')throw Error('BAD_HOST_BINDINGS')
    const contexts=openContexts(options)
    const inboxes=stores.map(openInbox)
    // Check every chat before revoking any previous controller. Legacy wait
    // cannot reconcile a held batch and must not silently strand it on boot.
    if(!scheduler&&inboxes.some(inbox=>inbox.transaction(s=>!!s.gap)))
      throw Error('INBOUND_RECOVERY_REQUIRED')
    const delegates=openDelegateMarkers(inboxes)
    const channels=new Map(),byKey=new Map()
    const wouldCycle=(actor,target)=>closesTakeoverCycle(actor,target,
      id=>channels.get(id)?.controlLink())
    const takeoverCount=(actor,targetKey)=>{
      let count=0
      for(const {channel} of byKey.values()){
        if(channel.key===targetKey)continue
        const state=channel.controlLink()
        if(state.pending===actor||state.actor===actor&&state.actor!==channel.owner)count++
      }
      return count
    }
    function register(inbox) {
      const {store}=inbox
      let control
      const channel=openChannel(inbox,{actors,admin,allow,policy,send,timeoutMs,replyQuietMs:options.replyQuietMs,limits,batchSize,delegates,
        nativeBacklog:options.nativeBacklog,
        takeoverLimit,currentTakeoverLimit:options.currentTakeoverLimit,takeoverCount,wouldCycle,changing:options.changing,basicBusy:options.basicBusy,settleWaiting:options.settleWaiting,
        roundPolicy:options.roundPolicy,crossReadEnabled:options.crossReadEnabled,onWriteFailure:options.onWriteFailure,
        registerRecovery:options.takeoverRecovery?capability=>{control=capability}:undefined,
        people:options.linkPeople?openPeople(store,options):undefined,
        suggestionFor:options.suggestionFor,authorizeSpecial:options.authorizeSpecial,
        multiWait:!!scheduler,clock:options.clock,requireResumeEpoch:options.requireResumeEpoch,supervising:options.supervising,
        canUseContext:meta=>contexts.ready(meta)&&(!canUseContext||canUseContext(meta)===true),
        onClaim:(claim,serviceOrder)=>{scheduler?.claimed(claim,serviceOrder);onClaim?.(claim)},
        onChange:(change,frozen)=>context.exit(()=>{
          contexts.reset(inbox.key)
          if(!scheduler)return onChange?.(change)
          const detail=scheduler.changed(change)
          if(!change.recovery)wake?.changed(channel,change,detail,frozen)
          onChange?.(change,detail)
        }),
        afterSpecial:status=>afterComplete?.({special:status},inbox.key),
        afterComplete:result=>{
          if(result.scheduled||channel.syncDue())contexts.schedule(inbox.key,store,channel,result.syncEnabled)
          afterComplete?.(result,inbox.key)
        },fault})
      channels.set(channel.owner,channel)
      byKey.set(channel.key,{inbox,channel,control})
      scheduler?.register(inbox,channel)
    }
    for(const inbox of inboxes)register(inbox)
    scheduler?.recoverPositions()
    function lookup(key){
      const group=byKey.get(key)
      if(!group)throw Error('UNKNOWN_CHAT')
      return group
    }
    const enabled=name=>Object.hasOwn(tools,name)&&flags[tools[name].flag]!==false
    function bind(actor,recheck=()=>true) {
      if(!channels.has(actor))throw Error('UNKNOWN_ACTOR')
      function call(name,raw={},signal) {
        if(scheduler?.closed)throw Error('CLOSED')
        if(!enabled(name))throw Error('DISABLED')
        const parsed=tools[name].schema.safeParse(raw)
        if(!parsed.success)throw Error('INVALID_ARGUMENTS')
        const args=parsed.data
        if((args.events||args.special_version||args.completed_epoch)&&!args.completed_work_id||
           args.restore_ack&&args.completed_work_id||options.linkPeople&&args.events||
           args.special_edits&&(!args.completed_work_id||!args.special_version||!options.linkPeople)||
           args.special_read&&(!args.target_session_id||!options.linkPeople||args.completed_work_id||args.restore_ack))
          throw Error('INVALID_BOUNDARY')
        const channel=channels.get(args.target_session_id??actor)
        if(!channel)throw Error('UNKNOWN_TARGET')
        // Check the normalized route, including WAIT's optional completion,
        // before any acknowledgement can move a cursor or commit a round.
        if(args.completed_work_id||args.special_read||args.restore_ack)
          options.validateContinuation?.(channel.key,actor,args)
        if(args.events)args.events=args.events.map(c=>c.put?{put:{...c.put,
          source:lookup(channel.key).inbox.store.key,recordedAt:new Date().toISOString()}}:c)
        switch(name) {
          case 'qq_send_message':case 'qq_reply':
            return channel.dispatch(actor,args,{operation:name==='qq_reply'?'reply':'send',recheck,signal})
          case 'qq_delegate': {
            if(actor===channel.owner)throw Error('INVALID_DELEGATE')
            const destination=lookup(channel.key).inbox.store.key
            return channels.get(actor).dispatch(actor,args,{operation:'delegate',delegate:destination,recheck,signal,
              checkTarget:()=>!channel.status().frozen&&allow({actor,key:channel.key,target:destination,operation:'receiveDelegate'})===true})
          }
          case 'qq_takeover': {
            const action=args.withdraw_pending_id!==undefined?'withdraw':args.release?'release':'take'
            if(action==='withdraw'&&args.release)throw Error('INVALID_ARGUMENTS')
            if(action==='release')options.beforeReturn?.(channel.key,actor)
            const result=action==='withdraw'?channel.withdraw(actor,args.withdraw_pending_id):
              action==='release'?channel.release(actor):
              options.takeoverEnabled?.()===false?{success:false,reason:'DISABLED',message:'接管已关闭'}:
                channel.takeover(actor)
            options.onTakeover?.(channel.key,actor,action,result)
            return result
          }
          case 'qq_check_takeover':
            if(args.special_read)return channel.readSpecial(actor,args.special_read)
            return scheduler?scheduler.check(actor,channel,args):channel.check(actor,args)
          case 'qq_wait_for_messages':
            if(!scheduler||args.purpose==='reply')return channel.wait(actor,{...args,signal})
            if(args.completed_work_id&&!enabled('qq_check_takeover'))throw Error('DISABLED')
            return scheduler.wait(actor,channel,args,signal)
          default:throw Error('DISABLED')
        }
      }
      return Object.freeze({actor,call,enabled,...(scheduler?{multiWait:true}:{})})
    }
    // A transport capability, deliberately absent from bindings, MCP and usingOffline.
    const transport=scheduler&&openInboundTransport(lookup,scheduler)
    const inputChannel=key=>transport?transport.requireRecorded(key):lookup(key).channel
    const recovery=openRecovery({keys,lookup,admin,clock:options.clock??Date.now,takeoverRecovery:options.takeoverRecovery})
    function replaceSeat({key,previous,next,store,index}){
      const old=lookup(key),status=old.channel.status()
      if(!scheduler||old.channel.owner!==previous||actors[index]!==previous||keys[index]!==key||
        store.key!==next+':'+key||status.busy||status.frozen||status.pending||status.actor!==previous||
        old.channel.inFlight()||contexts.running(key))throw Error('SEAT_BUSY')
      const inbox=openInbox(store)
      scheduler.unregister(old.channel,next)
      channels.delete(previous)
      if(previous===admin)admin=next
      actors[index]=next
      for(const channel of channels.values())channel.roster(previous,next)
      old.channel.close()
      delegates.rebind(old.inbox.store.key,inbox)
      contexts.rebind(key,old.inbox.store.key,store)
      inboxes[index]=inbox
      register(inbox)
      transport.rebind(key)
      recovery.rebind?.(key,previous,next)
    }
    function supplement(key,previous,next){
      const {inbox,channel}=lookup(key),status=channel.status()
      channel.supplement(previous,next)
      if(!status.busy&&!status.frozen&&status.ready&&!status.pending){
        // A waiting actor may have skipped its queued input while another
        // seat joined. Re-evaluate the original wait after the last read.
        return contexts.schedule(key,inbox.store,channel).then(result=>{
          if(result?.pending===0&&!contexts.running(key)&&!contexts.blocked(key)&&
            scheduler&&!scheduler.closed&&lookup(key).channel===channel)scheduler.recheck(key)
          return result
        })
      }
    }
    const host=Object.freeze({bind,recovery,
      ...(options.reseat?{replaceSeat,supplement,busyContext:contexts.running}:{}),
      ...(scheduler?{pendingWait:scheduler.pendingWait,inbound:transport.api}:{}),
      ...(wake?{retryRelease:key=>context.exit(()=>wake.retry(lookup(key).channel.key))}:{}),
      append(key,msg,raw,at){
        const channel=inputChannel(key)
        return scheduler?scheduler.append(channel,msg,raw,at):channel.ingest([{msg,raw,at}])[0]
      },
      capture(key,sender,raw,messageId,userId,facts,observedAt) {
        const channel=inputChannel(key)
        const msg={sender,userId,messageId}
        if(scheduler&&facts){
          const {message,sub_type,target_id,quoteTargetIsSelf,isSelf}=facts
          Object.assign(msg,{message,sub_type,target_id,quoteTargetIsSelf,isSelf})
        }
        const at=observedAt??(options.clock??Date.now)()
        const live=transport?.observedOpen(key)&&options.continueEmptyOnLive?.(key)===true
        return scheduler?scheduler.append(channel,msg,raw,at,true,live):channel.ingest([{msg,raw,at,autoSeq:true}])[0]
      },
      handoffBasic(key,deliver){
        const channel=inputChannel(key)
        const moved=channel.handoffBasic(deliver,transport?.observedOpen(key)&&options.continueEmptyOnLive?.(key)===true)
        if(moved)scheduler?.contextAvailable(key)
        return moved
      },
      seenInbound(key,id,uid,raw){
        const fingerprint=indexKey({id}),hash=contentHash({uid,text:raw})
        return lookup(key).inbox.transaction(s=>s.recent.some(([known,value])=>known===fingerprint&&value===hash)||
          s.basicTransfers?.[fingerprint]===hash)
      },
      backlog:(key,settings)=>lookup(key).inbox.transaction(s=>pendingStats(s,(options.clock??Date.now)(),settings)),
      historyInterval:key=>lookup(key).inbox.transaction(s=>interval(s,key)),
      modelStep(key,actor,work,stage,maxRetries){
        if(!enabled('qq_check_takeover'))throw Error('DISABLED')
        return lookup(key).channel.modelStep(actor,work,stage,maxRetries)
      },
      readRecent(key,actor,work,page,signal){
        if(!enabled('qq_check_takeover'))throw Error('DISABLED')
        return lookup(key).channel.readRecent(actor,work,page,signal)
      },
      recover:(key,actor,epoch)=>lookup(key).channel.recover(actor,epoch),
      interrupted:(key,workId)=>lookup(key).channel.interrupted(workId),
      reconcile:(key,result)=>lookup(key).channel.reconcile(result),
      // Lifecycle signals are diagnostic. Only explicit completion at CHECK/WAIT counts.
      writeBasicSpecial:(key,...args)=>lookup(key).channel.writeBasicSpecial(...args),
      observeBasic:(key,...args)=>lookup(key).channel.observeBasic(...args),
      basicBoundary:key=>lookup(key).channel.basicBoundary(),
      observe:(key,event)=>{lookup(key);return false},
      manualCrossRead:(key,deliver)=>contexts.manual(key,lookup(key).channel,deliver),
      context:contexts.view,resetContext:contexts.reset,crossRead:contexts.offer,
      contextPending:contexts.blocked,
      contextAvailable:key=>scheduler?.contextAvailable(key),
      withdrawSource:key=>contexts.withdrawSource(lookup(key).inbox.store.key),
      drain:wake?()=>wake.drain(contexts.drain):contexts.drain,
      retry:key=>{const {inbox,channel}=lookup(key);return contexts.schedule(key,inbox.store,channel)},
      owner:key=>lookup(key).channel.owner,
      freeze(){
        scheduler?.stop('FROZEN')
        // Abort listeners run synchronously and can enter any bound channel.
        // Freeze every inbox before giving the transport a chance to reenter.
        try{for(const channel of channels.values())channel.freeze()}
        finally{if(wake)context.exit(wake.stop)}
      },
      resume:()=>{for(const c of channels.values())c.resume();wake?.resume()},
      canRollback:()=>(!transport||transport.canRollback())&&[...channels.values()].every(c=>c.canRollback()),
      resumeClaims:key=>scheduler?.recheck(key),
      [reviewBinding]:key=>lookup(key).channel.reviewBinding(),
      status:(key,requester)=>{
        const {channel}=lookup(key)
        const status=channel.status(requester)
        const warning=transport?.unrecordedStatus(key)
        if(warning)status.inbound=warning
        if(scheduler?.repairPending(channel.owner))status.rotationRepairPending=true
        if(scheduler?.parked(channel.owner))status.waiting++
        return status
      },
      releaseDeparted(nextKeys){
        const kept=new Set(nextKeys.map(k=>byKey.get(k)?.channel.owner).filter(Boolean))
        // A busy target keeps its claim until reconciliation. Other targets
        // must still be returned even when they occur later in roster order.
        let deferred=false
        for(const {channel} of byKey.values()){
          const {actor,pending}=channel.controlLink()
          const removed=!kept.has(channel.owner)||channel.key===nextKeys[0]
          if(removed||actor!==channel.owner&&!kept.has(actor)){
            if((actor!==channel.owner||pending)&&channel.returnToOwner().deferred)deferred=true
          }else if(pending&&!kept.has(pending)){
            // A departing applicant cannot cancel the current controller.
            if(!channel.cancelDeparted(pending,channel.status(pending).pendingId))deferred=true
          }
        }
        if(deferred)throw Error('HOST_WORK_CONFLICT')
      },
      releaseAllTakeovers(){
        let released=0, withdrawn=0, blocked=0, deferred=0
        for(const {channel} of byKey.values()){
          try{
            options.beforeReturn?.(channel.key)
            const result=channel.returnToOwner()
            if(result.withdrawn)withdrawn++
            if(result.released)released++
            if(result.deferred)deferred++
          }catch{blocked++}
        }
        return {released,withdrawn,blocked,deferred}
      },
      close(){
        scheduler?.stop('CLOSED')
        transport?.close()
        if(wake)context.exit(wake.stop)
        contexts.close()
        for(const channel of channels.values())channel.close()
      }
    })
    if(offline)hosts.set(host,scheduler?.matchesBot)
    return host
}

export function usingOffline(host,actor,run) {
  if(!hosts.has(host))throw Error('NOT_OFFLINE_HOST')
  const binding=host.bind(actor)
  const isBot=hosts.get(host)
  const scope=Object.freeze({binding,capture:host.capture,
    ...(isBot?{isBot}:{}),
    sendBatch:(key,items,replyTo,mention,work)=>{
      if(mention!=null||!work)throw Error('UNSUPPORTED_SEND')
      const target_session_id=host.owner(key)
      const args={...work,items,target_session_id}
      if(replyTo!=null)return binding.call('qq_reply',{...args,reply_to_seq:replyTo})
      return binding.call('qq_send_message',args)
    },
    attachBridge:({appendSocialV2Message,appendSocialV2Poke,sendMessagesV2})=>
      Object.freeze({appendSocialV2Message,appendSocialV2Poke,sendMessagesV2,binding})})
  return context.run(scope,run)
}

export function superMemoryTools() {
  return Object.entries(tools).map(([name,tool])=>({name,...tool,guidance:multiWaitHelp[name]??''}))
}

export function registerSuperMemoryTools(server,binding) {
  if(!binding)return false
  for(const [name,{schema,description}] of Object.entries(tools)){
    if(!binding.enabled(name))continue
    const guidance=binding.multiWait===true?multiWaitHelp[name]??'':''
    server.registerTool(name,{description:description+guidance,inputSchema:schema},async(args,extra)=>{
      try {
        const data=await binding.call(name,args,extra.signal)
        return {content:[{type:'text',text:JSON.stringify(data)}]}
      } catch {
        return {isError:true,content:[{type:'text',text:'当前请求未通过校验，请重新检查会话状态。'}]}
      }
    })
  }
  return true
}
