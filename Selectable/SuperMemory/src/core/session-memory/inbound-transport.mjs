// An offline host can observe a supplied EventEmitter. This module does not
// open sockets, request history, send data or own the emitter's lifetime.
export function openInboundTransport(lookup,scheduler) {
  const watchers=new Map(),unrecorded=new Set(),connected=new Set(),observed=new Set()
  const state=key=>lookup(key).channel.inbound
  function disconnect(key) {
    const target=state(key)
    connected.delete(key)
    observed.delete(key)
    try{
      const gap=target.disconnect()
      unrecorded.delete(key)
      return gap
    }catch(error){
      // A second loss also invalidates the previous interval's ticket, even
      // when recording the new marker failed. Retrying disconnect is safe.
      unrecorded.add(key)
      throw error
    }
  }
  function requireRecorded(key) {
    if(unrecorded.has(key))throw Error('INBOUND_STATE_UNAVAILABLE')
    return lookup(key).channel
  }
  const unrecordedStatus=key=>unrecorded.has(key)?{phase:'UNRECORDED'}:undefined
  function reconnect(key,id){
    const result=requireRecorded(key).inbound.reconnect(id)
    connected.add(key)
    return result
  }
  function opened(key){
    // Retry a failed close marker before accepting more input.
    const gap=unrecorded.has(key)?disconnect(key):state(key).inspect()
    if(gap?.phase==='DISCONNECTED')reconnect(key,gap.id)
    else connected.add(key)
  }
  // An open during preflight belongs to the live transport, even when
  // the temporary inbox had no gap. Never infer it from a previous process.
  function rebind(key){
    if(connected.has(key))opened(key)
  }
  function watchConnection(source,keys,onFault,alreadyOpen=false) {
    if(scheduler.closed)throw Error('CLOSED')
    if(typeof source?.on!=='function'||typeof source.off!=='function'||typeof onFault!=='function'||
       !Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length)throw Error('BAD_CONNECTION')
    const scope=[...keys]
    for(const key of scope) {
      lookup(key)
      if(watchers.has(key))throw Error('ALREADY_WATCHED')
    }
    let active=true
    function signal(event) {
      if(!active||scheduler.closed)return
      const faults=[]
      for(const key of scope) {
        try {
          if(event==='close')disconnect(key)
          else {
            opened(key)
            // Only the bound source can attest a live connection. A manual
            // reconnect ticket still needs its explicit recovery decision.
            observed.add(key)
          }
        } catch {
          faults.push({key,event,code:'INBOUND_STATE_UNAVAILABLE'})
        }
      }
      for(const fault of faults)onFault(fault)
    }
    const onOpen=()=>signal('open'),onClose=()=>signal('close')
    function stop() {
      if(!active)return
      active=false
      for(const key of scope){watchers.delete(key);connected.delete(key);observed.delete(key)}
      source.off('open',onOpen)
      source.off('close',onClose)
    }
    for(const key of scope)watchers.set(key,stop)
    try{
      source.on('close',onClose)
      source.on('open',onOpen)
      if(alreadyOpen===true)onOpen()
    }catch(error){stop();throw error}
    return stop
  }
  const api=Object.freeze({
    inspect:key=>unrecordedStatus(key)??state(key).inspect(),
    disconnect,
    reconnect,
    recover(key,proof){
      // Resolve provider accessors before opening a writable inbox. An
      // arrival or a second disconnect in that code must win over old proof.
      const data=structuredClone(proof)
      return scheduler.resolve(requireRecorded(key),data?.id,data)
    },
    continueUnverified:(key,id)=>scheduler.resolve(requireRecorded(key),id,null),
    watchConnection
  })
  return {api,requireRecorded,unrecordedStatus,rebind,observedOpen:key=>observed.has(key),canRollback:()=>!unrecorded.size,
    close(){for(const stop of new Set(watchers.values()))stop()}}
}
