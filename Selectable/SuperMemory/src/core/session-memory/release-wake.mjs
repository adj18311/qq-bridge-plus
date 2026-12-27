// One volatile delivery slot per released channel. Only an explicit negative
// receipt authorizes a retry. A steer never acknowledges a RESTORE page.
export function openReleaseWake({releaseWake,deliveryTimeoutMs=15000,tools={}},scheduler) {
  const {isIdle,steer}=releaseWake??{}
  if(typeof isIdle!=='function'||typeof steer!=='function')throw Error('BAD_RELEASE_WAKE')
  const slots=new Map(),running=new Set()
  let paused=false
  function cancel(key) {
    const slot=slots.get(key)
    slots.delete(key)
    // The host calls us outside the transaction in a clean binding. Fence
    // cooperative transports before the control operation returns.
    slot?.abort?.()
  }
  function current(slot) {
    const {channel,epoch}=slot
    if(slots.get(channel.key)!==slot||tools.checkTakeover===false||
       !channel.canRestoreOwner()||scheduler.busyElsewhere(channel.owner))return false
    const s=channel.status()
    return s.actor===channel.owner&&s.epoch===epoch&&!s.ready&&!s.frozen&&!s.busy&&!s.pending
  }
  function eligible(slot) {
    try{
      if(!current(slot))return false
      const idle=isIdle(slot.channel.owner)
      if(idle!==true){
        // The probe must be synchronous. Ignore a malformed promise safely.
        if(idle?.then)Promise.resolve(idle).catch(()=>{})
        return false
      }
      return current(slot)
    }catch{
      // A replacement host can revoke this handle while delivery is pending.
      return false
    }
  }
  async function deliver(slot) {
    const {channel,epoch}=slot
    let timer,active=true
    try{
      if(!eligible(slot))return false
      const controller=new AbortController()
      const cancelled=new Promise(resolve=>{
        slot.abort=()=>{resolve();controller.abort()}
        timer=setTimeout(slot.abort,deliveryTimeoutMs)
      })
      // Async transports must check again at enqueue, after their last await.
      // This callback belongs to this attempt only and never enters the payload.
      const canEnqueue=()=>active&&!controller.signal.aborted&&eligible(slot)
      const receipt=await Promise.race([cancelled,steer({
        sessionId:channel.owner,epoch,mode:'steer',signal:controller.signal
      },canEnqueue)])
      if(controller.signal.aborted||slots.get(channel.key)!==slot)return false
      slot.retryable=receipt===false
      return receipt===true
    }catch{
      // A stale handle, failed probe or ambiguous transport result must not
      // affect the handoff or trigger another delivery.
      return false
    }finally{
      active=false
      clearTimeout(timer)
      slot.abort=null
    }
  }
  function schedule(slot) {
    slot.retryable=false
    const job=Promise.resolve().then(()=>deliver(slot))
    running.add(job)
    job.finally(()=>running.delete(job))
    return job
  }
  function changed(channel,{actor,epoch},{ownerWaiting},frozen) {
    if(slots.get(channel.key)?.epoch>=epoch)return
    cancel(channel.key)
    if(paused||frozen||actor!==channel.owner||ownerWaiting)return
    const slot={channel,epoch}
    slots.set(channel.key,slot)
    schedule(slot)
  }
  function retry(key) {
    const slot=slots.get(key)
    return slot?.retryable?schedule(slot):Promise.resolve(false)
  }
  return Object.freeze({changed,retry,
    stop(){paused=true;for(const key of slots.keys())cancel(key)},
    resume(){paused=false},
    async drain(drainContexts){
      do {
        while(running.size)await Promise.all([...running])
        await drainContexts()
      }while(running.size)
    }})
}
