// Per-turn cost evidence. Byte counts describe the local prompt envelope.
// Provider token fields are accepted only when the provider reports them.
const names=['input','history','shared','personality','special','recovery','control','guide','envelope']
const tokenNames=['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','totalTokens']
const integer=value=>Number.isSafeInteger(value)&&value>=0
const jsonBytes=value=>value===undefined?0:Buffer.byteLength(JSON.stringify(value))
const digest=value=>{
  const text=JSON.stringify(value)
  let hash=2166136261
  for(let i=0;i<text.length;i++){hash^=text.charCodeAt(i);hash=Math.imul(hash,16777619)}
  return (hash>>>0).toString(16).padStart(8,'0')
}
function usageOf(value){
  if(value===null||value===undefined)return null
  if(!value||typeof value!=='object'||!tokenNames.every(name=>integer(value[name])))throw Error('UNKNOWN_USAGE')
  return Object.freeze(Object.fromEntries(tokenNames.map(name=>[name,value[name]])))
}

export function capturePromptAudit(metrics,{usage=null,cache='miss',restored=false}={}){
  const fields=metrics?.fields
  if(!metrics||!fields||typeof fields!=='object'||!integer(metrics.bytes)||metrics.bytes<=0||
    !['hit','miss','unknown'].includes(cache)||typeof restored!=='boolean')throw Error('BAD_COST_METRICS')
  const row={input:fields.input??0,history:fields.history??0,shared:fields.shared??0,
    personality:(fields.style??0)+(fields.reminder??0),special:fields.memory??0,
    recovery:fields.extra??0,control:fields.control??0,guide:fields.guide??0,envelope:fields.envelope??0}
  if(!names.every(name=>integer(row[name])))throw Error('BAD_COST_FIELDS')
  if(names.reduce((sum,name)=>sum+row[name],0)!==metrics.bytes)throw Error('COST_BYTES_MISMATCH')
  return Object.freeze({bytes:metrics.bytes,fields:Object.freeze(row),cache,restored,
    usage:usageOf(usage),digest:digest({bytes:metrics.bytes,fields:row})})
}

export function openPromptAudit({maxTurns=10000}={}){
  if(!integer(maxTurns)||maxTurns<1||maxTurns>1000000)throw Error('BAD_AUDIT_LIMIT')
  const rows=[],seen=new Set()
  function add(metrics,options){
    if(rows.length>=maxTurns)throw Error('AUDIT_LIMIT')
    const row=capturePromptAudit(metrics,options),duplicate=seen.has(row.digest)
    seen.add(row.digest)
    rows.push(Object.freeze({...row,duplicate}))
    return rows.at(-1)
  }
  function summary(){
    const totals=Object.fromEntries(names.map(name=>[name,rows.reduce((sum,row)=>sum+row.fields[name],0)]))
    const usageRows=rows.map(row=>row.usage).filter(Boolean)
    const usage=usageRows.length===rows.length&&rows.length?Object.fromEntries(tokenNames.map(name=>[
      name,usageRows.reduce((sum,row)=>sum+row[name],0)])):null
    return Object.freeze({turns:rows.length,bytes:rows.reduce((sum,row)=>sum+row.bytes,0),fields:Object.freeze(totals),
      duplicates:rows.filter(row=>row.duplicate).length,cacheHits:rows.filter(row=>row.cache==='hit').length,
      cacheMisses:rows.filter(row=>row.cache==='miss').length,cacheUnknown:rows.filter(row=>row.cache==='unknown').length,
      restored:rows.filter(row=>row.restored).length,usage})
  }
  function list(){return rows.slice()}
  return Object.freeze({add,summary,list})
}
