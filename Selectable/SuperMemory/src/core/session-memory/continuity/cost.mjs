import { openDesktopModel } from './desktop.mjs'
import { historyGuide } from '../resident/materials.mjs'
import { openPromptAudit } from './cost-audit.mjs'

const check=ok=>{if(!ok)throw Error('COST_MISMATCH')}
const phases=['normal','takeover','return','restart']
const counters=['calls','full','delta','rebuilds','unconfirmed','fullBytes','sentBytes']
const bytes=value=>value===undefined?0:Buffer.byteLength(
  JSON.stringify(value).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029'))

// Measure the actual Desktop data line. Field values include JSON quoting.
// The events key and punctuation stay in memory. The envelope is the rest.
function measure(prompt){
  const promptBytes=Buffer.byteLength(prompt)
  check(promptBytes>0&&promptBytes<=2*1024*1024)
  const lines=prompt.split('\n'),prefix='本轮资料 '
  const data=JSON.parse(lines.find(s=>s.startsWith(prefix)).slice(prefix.length))
  const fields={guide:lines.includes(historyGuide)?Buffer.byteLength(historyGuide):0}
  for(const key of ['input','history','style','reminder','shared','control','extra'])fields[key]=bytes(data[key])
  fields.events=bytes(data.memory?.events)
  fields.memory=bytes(data.memory)-fields.events
  fields.envelope=promptBytes-Object.values(fields).reduce((a,b)=>a+b,0)
  check(fields.envelope>0)
  return {fields,promptBytes}
}

// Keep a fixed-size copy of just the delivery counters. A reset or more
// than one phase in a window makes per-turn attribution ambiguous.
function snapshot(stats){
  const result={}
  for(const name of [...phases,'total']){
    result[name]={}
    for(const key of counters){
      const n=stats?.[name]?.[key]
      check(Number.isSafeInteger(n)&&n>=0)
      result[name][key]=n
    }
  }
  for(const key of counters)check(result.total[key]===phases.reduce((s,p)=>s+result[p][key],0))
  // Every outbound frame is resolved by one ask or one failed receipt.
  // Even a synchronous receiver yields to await before either counter is
  // incremented. A snapshot in that gap cannot start or finish a turn.
  for(const phase of phases){
    const {full,delta,calls,unconfirmed}=result[phase]
    check(full-calls===unconfirmed-delta)
  }
  return result
}
function transfer(before,after){
  const bridge={}
  let phase=null
  for(const key of counters){
    bridge[key]=after.total[key]-before.total[key]
    for(const p of phases){
      const diff=after[p][key]-before[p][key]
      check(diff>=0)
      if(!diff)continue
      check(!phase||phase===p)
      phase=p
    }
  }
  const {calls,full,delta,rebuilds,unconfirmed,fullBytes,sentBytes}=bridge
  check(calls<=1&&full<=1&&delta<=1&&calls<=full+delta&&
    rebuilds<=delta&&rebuilds<=unconfirmed&&unconfirmed<=full+delta&&
    (!full||!delta||rebuilds===1)&&!!fullBytes===!!calls&&!!sentBytes===!!(full+delta))
  return {phase,bridge}
}

// One explicitly selected, sequential resident turn at a time.
export function openCostMeter({enabled}={}){
  if(enabled!==true)throw Error('COST_DISABLED')
  let turn,pending=0
  const audit=openPromptAudit()
  function begin(stats){
    check(!turn&&!pending)
    turn={before:snapshot(stats),asked:false,composed:false,dispatched:false,accepted:false,verified:false,
      refused:false,uncertain:false,promptBytes:0,fields:null}
  }
  function mark(key){
    if(!turn)return
    if(turn[key])turn.invalid=true
    turn[key]=true
  }
  async function open({io,onEvent,observe,...options}={}){
    const adapter={
      read:io.read.bind(io),wait:io.wait.bind(io),
      call(method,request,signal){
        if(turn&&method==='session.prompt'){
          mark('dispatched')
          try{Object.assign(turn,measure(request.content[0].text))}catch{turn.invalid=true}
        }
        return io.call(method,request,signal)
      }
    }
    const model=await openDesktopModel({...options,io:adapter,
      observe(metrics){
        // The compose metrics are the authoritative local byte envelope.
        // Provider cache and token usage remain unknown until reported.
        audit.add(metrics,{cache:'unknown'})
        mark('composed')
        return observe?.(metrics)
      },
      onEvent(message){
        if(turn){
          if(message.event==='rejected')mark('refused')
          if(message.event==='accepted')mark('accepted')
          if(message.event==='verified')mark('verified')
          // A final guard can fail just after the verified notification.
          if(message.event==='uncertain'){mark('uncertain');turn.verified=false}
        }
        return onEvent?.(message)
      }})
    return Object.freeze({...model,async ask(packet,meta){
      mark('asked')
      pending++
      try{return await model.ask(packet,meta)}finally{pending--}
    }})
  }
  function end(stats){
    check(turn&&!pending)
    const after=snapshot(stats)
    const {before,asked,invalid,...row}=turn
    turn=undefined
    check(!invalid)
    const {bridge,phase}=transfer(before,after)
    check(asked===!!bridge.calls&&(!row.composed||asked)&&(!row.dispatched||row.composed))
    check(Number(row.verified)+Number(row.uncertain)+Number(row.refused)===Number(row.dispatched)&&
      (!row.verified||row.accepted)&&(!row.accepted||row.verified||row.uncertain))
    return {...row,phase,bridge,preflightCancelled:!!phase&&!row.dispatched,suppressed:!phase,tokens:null}
  }
  return Object.freeze({open,begin,end,costAudit:()=>audit.summary()})
}
