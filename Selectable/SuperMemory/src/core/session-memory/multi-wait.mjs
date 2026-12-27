import { assertQQ,assertSid } from './config.mjs'

const isBot=(value,bot)=>value===bot||Number.isSafeInteger(value)&&String(value)===bot
const addressed=(msg,bot)=>msg.quoteTargetIsSelf===true||
  (msg.sub_type==='poke'&&isBot(msg.target_id,bot))||
  (Array.isArray(msg.message)&&msg.message.some(p=>p?.type==='at'&&isBot(p.data?.qq,bot)))
const present=(route,step)=>step.action==='RESTORE'?step:{...step,target_session_id:route.channel.owner}

const positive=n=>Number.isSafeInteger(n)&&n>0
const newer=(next,prev)=>!prev||next.epoch>prev.epoch||next.epoch===prev.epoch&&next.order>prev.order

// One scheduler per host. Only scheduling metadata is cached here. The
// channel remains the authority for control and claims.
export function openMultiWait({botQQ,admin,allow,deferred,parkDeferred,changing,basicBusy}) {
  const bot=assertQQ(botQQ)
  const routes=new Map(),waiting=new Map(),tickets=new Map(),lastServed=new Map()
  const homes=new Map(),claiming=new Map(),repairs=new Set(),uncertain=new Map()
  let closed=false
  // Each target records only its latest committed turn per actor. The actor's
  // own handoff epoch increases on every host restart, even if a previous
  // target is temporarily absent. No shared cursor file or wall clock is needed.
  function remember(actor,owner,stamp) {
    if(actor===owner||!positive(stamp?.epoch)||!positive(stamp?.order)||
       Object.keys(stamp).length!==2)throw Error('BAD_SERVICE_ORDER')
    assertSid(actor)
    const prev=lastServed.get(actor)
    if(prev?.epoch===stamp.epoch&&prev.order===stamp.order&&prev.owner!==owner)
      throw Error('BAD_SERVICE_ORDER')
    if(newer(stamp,prev))lastServed.set(actor,{owner,...stamp})
  }
  function restoreCheckpoint(actor,value) {
    if(!value||typeof value!=='object')throw Error('BAD_SERVICE_ORDER')
    const {owner,...stamp}=value
    remember(actor,assertSid(owner),stamp)
  }
  function checkpoint(actor,repair=false) {
    // The target has already committed and released its lock. Mirror only
    // that committed position so a later registry can omit the target.
    const latest=lastServed.get(actor),home=homes.get(actor)
    if(!home||!latest||closed)return
    try{
      if(repair){
        const source=homes.get(latest.owner)
        // Never recover a missing target from an unregistered directory or
        // from a handle superseded by another host. Verify the durable claim
        // again, including the exact actor, before copying its position.
        if(!source||latest.epoch>home.epoch||!source.channel.current())return
        const stamp=source.inbox.transaction(s=>s.serviceOrder?.[actor])
        if(stamp?.epoch!==latest.epoch||stamp.order!==latest.order)return
      }
      home.inbox.transaction(s=>{
        // status() also checks restore permission and may synchronously
        // admit another message. Only the pure generation fence belongs
        // inside a writable inbox transaction.
        if(!home.channel.current())throw Error('STALE_HANDOFF')
        if(s.serviceCheckpoint!==undefined){
          restoreCheckpoint(actor,s.serviceCheckpoint)
          if(!newer(latest,s.serviceCheckpoint))return
        }
        s.serviceCheckpoint=latest
      })
      repairs.delete(actor)
    }catch{
      // Never retry the work. Retry only its auxiliary copy at a later
      // control boundary, on close, or when all routes are registered.
      repairs.add(actor)
    }
  }
  function recoverPositions() {
    for(const [actor,home] of homes){
      const latest=lastServed.get(actor)
      if(latest&&newer(latest,home.mirror))checkpoint(actor,true)
    }
  }
  function repairPosition(actor) {
    const attempt=uncertain.get(actor)
    if(attempt){
      // A final journal write can fail after the target was replaced but
      // before claimed() ran. A proposed order alone is never evidence.
      // Re-open only this registered target and accept an exact durable stamp.
      const source=homes.get(attempt.owner)
      try{
        if(!source?.channel.current())return
        const stamp=source.inbox.transaction(s=>s.serviceOrder?.[actor])
        if(stamp?.epoch===attempt.epoch&&stamp.order===attempt.order){
          remember(actor,attempt.owner,stamp)
          repairs.add(actor)
        }
        uncertain.delete(actor)
      }catch{return}
    }
    if(repairs.has(actor))checkpoint(actor,true)
  }
  function nextOrder(actor) {
    const epoch=homes.get(actor)?.epoch,prev=lastServed.get(actor)
    const order=prev&&prev.epoch===epoch?prev.order+1:1
    if(!positive(epoch)||prev?.epoch>epoch||!positive(order))throw Error('BAD_SERVICE_ORDER')
    return {epoch,order}
  }
  function register(inbox,channel) {
    const {actor,epoch}=channel.status()
    const home={inbox,channel,epoch}
    homes.set(channel.owner,home)
    const privateAdmin=channel.owner===admin&&channel.key.startsWith('private:')
    const reload=()=>inbox.transaction(s=>{
      if(s.serviceCheckpoint!==undefined)restoreCheckpoint(channel.owner,s.serviceCheckpoint)
      home.mirror=s.serviceCheckpoint
      if(s.serviceOrder!==undefined){
        if(!s.serviceOrder||Object.getPrototypeOf(s.serviceOrder)!==Object.prototype)throw Error('BAD_SERVICE_ORDER')
        for(const [who,stamp] of Object.entries(s.serviceOrder))remember(who,channel.owner,stamp)
      }
      const marked=new Set(s.wakeDirected),time=Date.now()
      return s.unread.map(m=>({seq:m.seq,direct:privateAdmin||marked.has(m.seq),time}))
    })
    routes.set(channel.key,{channel,actor,queue:reload(),reload,privateAdmin,storeKey:inbox.store.key})
  }
  function statusOf(r) {
    const status=r.channel.status()
    // A file replacement can survive a failed commit marker and lose its
    // notification. Rebuild only scheduling metadata after the inbox verifies.
    if(r.queue.length!==status.queued)r.queue=r.reload()
    return status
  }
  function assigned(actor) {
    return [...routes.values()].filter(r=>r.actor===actor)
  }
  // Do not let one isolated, idle consumer block another assignment. Keep
  // control membership intact: a deferred delegation still silences ordinary
  // home traffic, and an unfinished claim must still reach its own boundary.
  // A screened resident can wait for a missing erasure receipt even when
  // this is its only assignment. Manual clients retain their PAUSED signal.
  const parkedByPolicy=actor=>parkDeferred?.(actor)===true
  const paused=(route,count)=>(count>1||parkedByPolicy(route.actor))&&deferred?.(route.channel.key)===true
  function contextAvailable(key) {
    const route=routes.get(key)
    if(!closed&&route&&(assigned(route.actor).length>1||parkedByPolicy(route.actor)))
      waiting.get(route.actor)?.finish('CONTROL_CHANGED')
  }
  // A reply pause belongs to an unfinished claim on its own channel and
  // does not appear in the actor's normal multi-wait slot.
  function busyElsewhere(actor) {
    return assigned(actor).some(r=>r.channel.owner!==actor&&r.channel.status().busy)
  }
  function interrupt(actor,reason) {
    tickets.delete(actor)
    const active=claiming.get(actor)
    if(active)active.cancelled=true
    waiting.get(actor)?.finish(reason)
  }
  function changed({key,actor}) {
    const r=routes.get(key)
    const ownerWaiting=waiting.has(r.channel.owner)
    repairPosition(r.actor)
    interrupt(r.actor,'CONTROL_CHANGED')
    r.actor=actor
    interrupt(actor,'CONTROL_CHANGED')
    return {ownerWaiting}
  }
  function claimed({key,through,actor},serviceOrder) {
    const r=routes.get(key)
    r.queue=r.queue.filter(m=>m.seq>through)
    if(serviceOrder){
      remember(actor,r.channel.owner,serviceOrder)
      uncertain.delete(actor)
      checkpoint(actor)
    }
    claiming.delete(actor)
  }
  function classify(r,msg) {
    if(msg.isSelf===true||isBot(msg.userId,bot))return null
    return r.privateAdmin||addressed(msg,bot)
  }
  function notify(r,arrivals) {
    if(!arrivals.length)return
    const time=Date.now()
    for(const {seq,direct} of arrivals)r.queue.push({seq,direct,time})
    waiting.get(r.actor)?.evaluate()
  }
  function append(channel,msg,raw,at,autoSeq=false,live=false) {
    if(closed)throw Error('CLOSED')
    const r=routes.get(channel.key)
    const direct=classify(r,msg)
    if(direct===null)return {added:false}
    const [result]=channel.ingest([{msg,raw,at,directed:direct,autoSeq}],live)
    if(result.added)notify(r,[{seq:result.message.seq,direct}])
    return result
  }
  function resolve(channel,id,proof) {
    if(closed)throw Error('CLOSED')
    const r=routes.get(channel.key)
    const {arrivals,result}=channel.inbound.resolve(id,proof,msg=>classify(r,msg))
    // Do not wake on a partially validated page or an uncommitted write.
    notify(r,arrivals)
    return result
  }
  function select(actor,settings,expired=false) {
    const all=assigned(actor)
    const home=all.find(r=>r.channel.owner===actor)
    const others=all.filter(r=>r!==home)
    if(home&&others.length&&!paused(home,all.length)&&home.queue.some(m=>m.direct))return {route:home}
    // Session IDs keep a stable ring across registration order changes. The
    // last owner need not still be controlled to find its successor.
    others.sort((a,b)=>a.channel.owner<b.channel.owner?-1:1)
    const last=lastServed.get(actor)?.owner??''
    const after=others.findIndex(r=>r.channel.owner>last)
    const candidates=after>0?[...others.slice(after),...others.slice(0,after)]:others.length?others:all
    let delay=Infinity
    const now=Date.now()
    for(const r of candidates) {
      if(changing?.(r.channel.key)||paused(r,all.length)||r.queue.length<settings.minNewMessages)continue
      const until=r.queue.at(-1).time+settings.quietMs
      const cap=r.channel.key.startsWith('group:')?r.queue[0].time+6000:Infinity
      const left=Math.min(until,cap)-now
      if(expired||left<=0)return {route:r}
      delay=Math.min(delay,left)
    }
    return {delay}
  }
  function wait(actor,channel,args,signal) {
    if(args.work_id!==undefined)throw Error('INVALID_ARGUMENTS')
    if(signal?.aborted)return {reason:'CANCELLED'}
    if(claiming.has(actor))return {reason:'BUSY'}
    if(waiting.has(actor))return {reason:'ALREADY_WAITING'}
    const all=assigned(actor)
    const selected=routes.get(channel.key)
    if(selected.actor!==actor&&channel.owner!==actor)
      return channel.wait(actor,{...args,signal})
    // A suspended owner can acquire a new target before its own release.
    // Register its parked wait in the same actor slot as a combined wait.
    const parked=!all.length
    const watched=parked?[selected]:all
    for(const r of watched){
      if(allow({actor,operation:'wait',key:r.channel.key,target:r.storeKey})!==true)throw Error('FORBIDDEN')
    }
    if(args.completed_work_id!==undefined){
      const done=channel.check(actor,args)
      if(done.action!=='WAIT')return {reason:['STOP','SUSPEND'].includes(done.action)?'CONTROL_CHANGED':done.action}
    }
    const list=watched.map(statusOf)
    if(list.some(s=>s.frozen))return {reason:'FROZEN'}
    if(!parked){
      if(list.some(s=>s.busy&&s.ready))return {reason:'BUSY'}
      if(list.some((s,i)=>!s.ready&&(s.busy||!paused(watched[i],watched.length))))return {reason:'RESTORE'}
      if(list.some((s,i)=>s.pending&&(s.busy||!parkedByPolicy(actor)||!paused(watched[i],watched.length))))
        return {reason:'CONTROL_CHANGED'}
    }
    if(tickets.has(actor))return {reason:'AVAILABLE'}
    const {quietMs=0,minNewMessages=1,timeoutMs=30000}=args
    const settings={quietMs,minNewMessages}
    return new Promise(resolve=>{
      let timer,quiet
      const cancel=()=>finish('CANCELLED')
      const finish=(reason,route)=>{
        if(!waiting.delete(actor))return
        clearTimeout(timer)
        clearTimeout(quiet)
        signal?.removeEventListener('abort',cancel)
        if(route)tickets.set(actor,{route,settings})
        resolve({reason})
      }
      const evaluate=(expired=false)=>{
        clearTimeout(quiet)
        const {route,delay}=select(actor,settings,expired)
        if(route)return finish('AVAILABLE',route)
        if(expired)return finish('TIMEOUT')
        if(Number.isFinite(delay))quiet=setTimeout(evaluate,delay)
      }
      waiting.set(actor,{finish,evaluate,parked})
      signal?.addEventListener('abort',cancel,{once:true})
      timer=setTimeout(()=>evaluate(true),timeoutMs)
      if(signal?.aborted)cancel()
      else evaluate()
    })
  }
  function check(actor,channel,args) {
    if(claiming.has(actor))return {action:'BUSY'}
    if(waiting.get(actor)?.parked)return channel.check(actor,args)
    if(waiting.has(actor))return {action:'BUSY'}
    const selected=routes.get(channel.key)
    if(args.completed_work_id!==undefined||args.restore_ack!==undefined){
      const step=channel.check(actor,args)
      return step.action==='RESUME'?present(selected,step):step
    }
    if(args.target_session_id&&selected.actor!==actor)return channel.check(actor,args)
    const list=assigned(actor).map(r=>({r,...statusOf(r)}))
    // The last restore ACK may have passed the handoff gate while the
    // context was paused. Let the channel distinguish RESUME from BUSY.
    const busy=list.find(s=>s.busy&&s.ready)
    if(busy){
      const step=busy.r.channel.check(actor)
      return step.action==='RESUME'?present(busy.r,step):step
    }
    const usable=list.filter(s=>s.busy||!paused(s.r,list.length))
    const transition=list.find(s=>s.pending&&!s.busy&&!basicBusy?.(s.r.channel.key))??usable.find(s=>s.r===selected&&!s.ready)??usable.find(s=>!s.ready)
    if(transition)return present(transition.r,transition.r.channel.check(actor))
    if(list.length&&!usable.length){
      if(!parkedByPolicy(actor))return {action:'PAUSED'}
      // A notification obtained before invalidation is not a reservation.
      // Keep its message unread and wait for contextAvailable to wake us.
      tickets.delete(actor)
      return {action:'WAIT'}
    }
    const ticket=tickets.get(actor)
    if(!ticket){
      // Losing home does not suspend an actor that still controls a target.
      // An explicit check of the inactive home already returned above.
      const active=usable.length&&!usable.some(s=>s.r===selected)?usable[0].r.channel:channel
      return active.check(actor,args)
    }
    // A new directed arrival can outrank the original notification until
    // CHECK. Consume the ticket before entering the synchronous claim.
    tickets.delete(actor)
    const choose=()=>select(actor,ticket.settings).route??
      (paused(ticket.route,list.length)?null:ticket.route)
    // Authorization can synchronously reenter WAIT/CHECK before the inbox
    // commits. Only this invocation may spend the selected turn.
    claiming.set(actor,ticket)
    try{
      const tried=new Set()
      for(let route=choose();!tried.has(route);route=choose()){
        if(!route)return {action:'WAIT'}
        tried.add(route)
        const state=list.find(s=>s.r===route)
        if(!state||route.actor!==actor||state.actor!==actor)return {action:'STOP'}
        const home=route.channel.owner===actor&&list.length>1
        const serviceOrder=route.channel.owner===actor?undefined:nextOrder(actor)
        let step
        try{
          step=route.channel.check(actor,{},{epoch:state.epoch,home,serviceOrder,
            selected:()=>!ticket.cancelled&&choose()===route})
        }catch(error){
          if(serviceOrder)uncertain.set(actor,{owner:route.channel.owner,...serviceOrder})
          throw error
        }
        if(step.action!=='RESELECT')return present(route,step)
        if(ticket.cancelled)return {action:'WAIT'}
      }
      return {action:'WAIT'}
    }finally{claiming.delete(actor)}
  }
  function stop(reason) {
    if(!closed)for(const actor of new Set([...repairs,...uncertain.keys()]))repairPosition(actor)
    if(reason==='CLOSED')closed=true
    for(const actor of new Set([...waiting.keys(),...tickets.keys(),...claiming.keys()]))interrupt(actor,reason)
  }
  function unregister(channel,next){
    const id=channel.owner
    if(closed||routes.get(channel.key)?.channel!==channel||claiming.has(id))throw Error('STALE_BINDING')
    interrupt(id,'CONTROL_CHANGED')
    homes.delete(id)
    routes.delete(channel.key)
    for(const [actor,who] of lastServed)if(actor===id||who.owner===id)lastServed.delete(actor)
    uncertain.delete(id)
    repairs.delete(id)
    if(admin===id)admin=next
  }
  return Object.freeze({register,unregister,recoverPositions,changed,claimed,append,resolve,wait,check,stop,busyElsewhere,contextAvailable,
    repairPending:actor=>repairs.has(actor),
    matchesBot:value=>isBot(value,bot),
    recheck:key=>waiting.get(routes.get(key)?.actor)?.evaluate(),
    pendingWait:actor=>waiting.get(actor)?.parked===false,
    parked:actor=>waiting.get(actor)?.parked===true,get closed(){return closed}})
}
