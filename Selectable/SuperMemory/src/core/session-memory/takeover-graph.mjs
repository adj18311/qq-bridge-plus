// A takeover by X of Y adds the dependency Y -> X. Follow all current
// and reserved controllers from X; reaching Y would close a loop. Resolve
// each session at most once, even with long chains or pre-existing cycles.
export function closesTakeoverCycle(actor,target,lookup) {
  const pending=[actor],seen=new Set()
  while(pending.length){
    const id=pending.pop()
    if(id===target)return true
    if(seen.has(id))continue
    seen.add(id)
    const state=lookup(id)
    if(!state)return true // an unresolved dependency cannot prove a safe path
    for(const next of [state.actor,state.pending]){
      if(next&&next!==id)pending.push(next)
    }
  }
  return false
}

export const cycleDenial=Object.freeze({
  success:false,reason:'TAKEOVER_CYCLE',message:'接管失败，会形成循环接管'
})
