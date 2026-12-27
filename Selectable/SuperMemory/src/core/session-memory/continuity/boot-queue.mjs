// Admission is FIFO. The history deadline starts after admission so another
// source's blocked transport does not use up this chat's recovery budget.
export function openBootQueue(capacity=3){
  if(!Number.isSafeInteger(capacity)||capacity<1||capacity>32)throw Error('SUPER_BAD_CONCURRENCY')
  const pending=[]
  let active=0,closed=false
  function pump(){
    while(!closed&&pending.length&&active<capacity){
      const {task,resolve,reject,detach}=pending.shift()
      detach()
      active++
      Promise.resolve().then(task).then(resolve,reject).finally(()=>{active--;pump()})
    }
  }
  function run(task,signal){
    if(closed||signal?.aborted)return Promise.reject(Error('SUPER_CLOSED'))
    return new Promise((resolve,reject)=>{
      const entry={task,resolve,reject,detach:()=>signal?.removeEventListener('abort',abort)}
      const abort=()=>{
        const index=pending.indexOf(entry)
        if(index>=0){pending.splice(index,1);reject(signal.reason)}
      }
      pending.push(entry)
      if(active>=capacity)signal?.addEventListener('abort',abort,{once:true})
      pump()
    })
  }
  function close(){
    closed=true
    for(const entry of pending.splice(0)){entry.detach();entry.reject(Error('SUPER_CLOSED'))}
  }
  return {run,close}
}

// A non-cooperative preflight cannot re-enter the seat after timeout/close.
export async function withinBoot(timeoutMs=30000,parent,fn){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>3600000)throw Error('SUPER_BAD_TIMEOUT')
  if(parent.aborted)throw Error('SUPER_CLOSED')
  const ctrl=new AbortController()
  const stop=()=>ctrl.abort(Error('SUPER_CLOSED'))
  const timer=setTimeout(()=>ctrl.abort(Error('SUPER_DESKTOP_TIMEOUT')),timeoutMs)
  parent.addEventListener('abort',stop,{once:true})
  try{
    const interrupted=new Promise((_,reject)=>{
      ctrl.signal.addEventListener('abort',()=>reject(ctrl.signal.reason),{once:true})
    })
    await Promise.race([fn(ctrl.signal),interrupted])
    if(ctrl.signal.aborted)throw ctrl.signal.reason
  }finally{
    clearTimeout(timer)
    parent.removeEventListener('abort',stop)
    ctrl.abort()
  }
}

// The hooks are private to the process-local plan. All async checks precede
// publication. Commit callbacks only replace prevalidated in-memory entries.
export function openSeatChanges(){
  const listeners=new Set(),retire=new Set(),mounted=Promise.withResolvers()
  let live,closed=false
  return {
    register(fn,onHold){
      if(closed||typeof fn!=='function')throw Error('SUPER_STALE')
      listeners.add(fn)
      if(onHold)retire.add(onHold)
    },
    connect(hooks){
      if(closed||live||!hooks)throw Error('SUPER_STALE')
      live=hooks
      mounted.resolve(hooks)
    },
    hold(event){
      if(!live||closed)throw Error('SUPER_STALE')
      live.change(event)
      for(const fn of retire)fn(event)
    },
    async stage(event,valid){
      const hooks=await mounted.promise
      const check=()=>{if(closed||!hooks||!valid())throw Error('SUPER_STALE')}
      check()
      const commits=[]
      for(const listener of listeners){
        const apply=await listener(event)
        check()
        if(apply)commits.push(apply)
      }
      return ()=>{
        check()
        for(const fn of commits)fn()
        hooks.change(event)
      }
    },
    close(){closed=true;listeners.clear();retire.clear();mounted.resolve(null)}
  }
}
