// Model and desktop failures are treated as evidence states. The caller must
// never turn an unknown delivery into a retry or a successful receipt.
const token=value=>typeof value==='string'&&value.length>0&&value.length<=128
const codes=new Set([
  'BAD_REPORT','TRIAL_MISMATCH','MODEL_SOURCE','MODEL_MISMATCH',
  'UNEXPECTED_TOOL','UNEXPECTED_OUTPUT','DESKTOP_TIMEOUT','DESKTOP_CANCELLED',
  'DESKTOP_RPC_FAILED','DESKTOP_FAILED','QUOTA_EXHAUSTED','MODEL_NOT_ACCEPTED',
  'STEER_REFUSED','UNCERTAIN_STEER','PROMPT_MISMATCH','ANSWER_MISMATCH',
  'TURN_MISMATCH','DESKTOP_TURN_CHANGED','DESKTOP_NO_SNAPSHOT'
])
const aliases=new Map([
  ['TRIAL_ID_MISMATCH','TRIAL_MISMATCH'],
  ['TRIAL_MISMATCH','TRIAL_MISMATCH'],
  ['MODEL_SOURCE_ERROR','MODEL_SOURCE'],
  ['MODEL_PROVIDER_MISMATCH','MODEL_SOURCE'],
  ['TOOL_CALL','UNEXPECTED_TOOL'],
  ['TOOL_CALL_UNEXPECTED','UNEXPECTED_TOOL'],
  ['TIMEOUT','DESKTOP_TIMEOUT'],
  ['QUOTA','QUOTA_EXHAUSTED'],
  ['QUOTA_LIMIT','QUOTA_EXHAUSTED'],
  ['UNKNOWN','RESULT_UNKNOWN']
])
const normalize=value=>{
  const raw=String(value??'').trim().toUpperCase().replace(/[^A-Z0-9_]+/g,'_')
  const code=aliases.get(raw)??raw
  return codes.has(code)?code:code==='RESULT_UNKNOWN'?'RESULT_UNKNOWN':'DESKTOP_FAILED'
}
function rawCode(error){
  if(error&&typeof error.code==='string')return error.code
  if(error&&typeof error.message==='string'){
    const text=error.message.toUpperCase()
    if(/TOOL.*CALL|CALL.*TOOL/u.test(text))return 'TOOL_CALL'
    if(/QUOTA/u.test(text))return 'QUOTA'
    if(/TIMEOUT|TIMED_OUT/u.test(text))return 'TIMEOUT'
    if(/TRIAL.*(?:ID|MISMATCH)|(?:ID|MISMATCH).*TRIAL/u.test(text))return 'TRIAL_ID_MISMATCH'
    if(/MODEL.*(?:SOURCE|PROVIDER)|(?:SOURCE|PROVIDER).*MODEL/u.test(text))return 'MODEL_SOURCE_ERROR'
    if(/UNKNOWN|UNRECOGNIZED/u.test(text))return 'UNKNOWN'
    return error.message.split(/\s+/u,1)[0]
  }
  return 'RESULT_UNKNOWN'
}

// `attempted` means a provider call may already have reached the session.
// `accepted` means the provider explicitly accepted that call. Neither state
// can be retried without an explicit operator resolution.
export function classifyDesktopFault(error,{attempted=false,accepted=false,verified=false}={}){
  if(typeof attempted!=='boolean'||typeof accepted!=='boolean'||typeof verified!=='boolean')
    throw Error('BAD_FAULT_CONTEXT')
  const code=normalize(rawCode(error))
  const explicitRefusal=code==='MODEL_NOT_ACCEPTED'||code==='STEER_REFUSED'
  const delivery=verified?'verified':accepted||attempted&&!explicitRefusal?'unknown':'none'
  const retry=delivery==='none'&&explicitRefusal
  const state=delivery==='unknown'?'REVIEW':retry?'RETRYABLE':verified?'VERIFIED':'FAILED'
  return Object.freeze({code,delivery,state,retry,automaticRetry:false,
    preserveWork:delivery!=='none',preserveReceipt:delivery!=='none',
    isolate:true})
}

export function canRetryDesktopFault(fault){
  return !!fault&&fault.retry===true&&fault.automaticRetry===false&&
    fault.delivery==='none'&&fault.state==='RETRYABLE'
}

export function openFaultLedger({sessions}={}){
  if(!Array.isArray(sessions)||!sessions.length||sessions.length>256||
    !sessions.every(token)||new Set(sessions).size!==sessions.length)throw Error('BAD_FAULT_SESSIONS')
  const rows=new Map(sessions.map(sessionId=>[sessionId,{sessionId,state:'HEALTHY',faults:0,last:null}]))
  const get=sessionId=>{
    const row=rows.get(sessionId)
    if(!row)throw Error('UNKNOWN_FAULT_SESSION')
    return row
  }
  function record({sessionId,error,attempted=false,accepted=false,verified=false}={}){
    const row=get(sessionId),fault=classifyDesktopFault(error,{attempted,accepted,verified})
    row.faults++
    row.last=fault
    if(fault.state==='REVIEW')row.state='REVIEW'
    else if(fault.state==='FAILED'&&attempted)row.state='FAILED'
    return Object.freeze({...fault,sessionId})
  }
  function snapshot(){
    return Object.freeze(Object.fromEntries([...rows].map(([id,row])=>[id,Object.freeze({
      sessionId:id,state:row.state,faults:row.faults,last:row.last
    })])))
  }
  function continueSession(sessionId){return get(sessionId).state==='HEALTHY'}
  function resolve(sessionId,{evidence,operator=false}={}){
    const row=get(sessionId)
    if(row.state==='HEALTHY')return true
    if(operator!==true||evidence?.verified!==true)throw Error('FAULT_REVIEW_REQUIRED')
    row.state='HEALTHY'
    row.last=null
    return true
  }
  function replace(previous,next){
    if(!token(next)||rows.has(next)||!continueSession(previous))throw Error('FAULT_REVIEW_REQUIRED')
    rows.delete(previous)
    rows.set(next,{sessionId:next,state:'HEALTHY',faults:0,last:null})
  }
  return Object.freeze({record,snapshot,continueSession,resolve,replace})
}
