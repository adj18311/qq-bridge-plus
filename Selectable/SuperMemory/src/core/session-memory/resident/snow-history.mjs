// Read-only SnowLuma 2.3.4 SDK adapter. It never creates a client or selects
// an account. The SDK can silently use its local store and omits self_id.
// A successful API response alone cannot attest a complete time interval.
import { isDeepStrictEqual } from 'node:util'
const unverified=reason=>({status:'UNVERIFIED',reason})
const check=v=>{if(!v)throw Error('PAGE_MISMATCH')}
const opaque=v=>typeof v==='string'&&v.length<=256&&!!v.trim()&&!/[\r\n]/.test(v)
function integer(value,signed=false){
  const n=typeof value==='string'?Number(value):value
  check(Number.isSafeInteger(n)&&n!==0&&String(n)===String(value)&&(signed||n>0))
  return n
}

// Automatic attempts are optional, one per reconnected interval. Do not
// issue additional history requests for a busy chat while review is pending.
export function watchGaps(runtime,running,onResult=()=>{}){
  if(typeof onResult!=='function')throw Error('BAD_HISTORY_OBSERVER')
  const attempts=new Map(),queued=new Map(),jobs=new Map()
  function notify(key,result){
    try{Promise.resolve(onResult({key,...result})).catch(()=>{})}catch{}
  }
  function start(key){
    if(jobs.has(key)||!queued.has(key)||!running())return
    const ticket=queued.get(key)
    queued.delete(key)
    const task=Promise.resolve().then(async()=>{
      if(runtime.inbound.inspect(key)?.id!==ticket)return
      if(!running()){queued.set(key,ticket);return}
      attempts.set(key,ticket)
      const result=await runtime.backfill(key)
      notify(key,result)
    }).catch(()=>notify(key,{status:'UNVERIFIED',reason:'UNAVAILABLE'})).finally(()=>{
      jobs.delete(key)
      start(key)
    })
    jobs.set(key,task)
  }
  return {
    capture(key,...args){
      const result=runtime.capture(key,...args)
      if(result.held){
        try{
          const gap=runtime.inbound.inspect(key)
          if(gap?.phase==='UNVERIFIED'&&attempts.get(key)!==gap.id){
            queued.set(key,gap.id)
            start(key)
          }
        }catch{notify(key,{status:'UNVERIFIED',reason:'UNAVAILABLE'})}
      }
      return result
    },
    resume(){for(const key of [...queued.keys()])start(key)},
    async drain(){while(jobs.size)await Promise.all([...jobs.values()])}
  }
}
function who(identity,account){
  const s=identity()
  check(s&&String(integer(s.account))===account&&
    (Number.isSafeInteger(s.generation)&&s.generation>=0||opaque(s.generation)))
  return s.generation
}
function event(row,kind,peer,botQQ){
  const raw=structuredClone(row)
  const user=String(integer(raw.user_id))
  const id=integer(raw.message_id,true)
  check(raw.message_type===kind&&(raw.self_id===undefined||String(integer(raw.self_id))===botQQ)&&
    (raw.sender?.user_id===undefined||String(integer(raw.sender.user_id))===user)&&
    (raw.real_id===undefined||integer(raw.real_id,true)===id)&&
    Number.isSafeInteger(raw.time)&&raw.time>0&&Number.isSafeInteger(raw.time*1000)&&
    (Array.isArray(raw.message)||typeof raw.message==='string'))
  if(kind==='group')check(String(integer(raw.group_id))===peer)
  else{
    check(raw.group_id===undefined&&(raw.peer_id===undefined||String(integer(raw.peer_id))===peer))
    if(user===botQQ)check(String(integer(raw.target_id))===peer)
    else check(user===peer&&(raw.target_id===undefined||String(integer(raw.target_id))===botQQ))
  }
  return {message_type:kind,message_id:id,self_id:botQQ,user_id:user,time:raw.time,
    ...(kind==='group'?{group_id:peer}:{peer_id:peer}),
    sender:{card:raw.sender?.card,nickname:raw.sender?.nickname},message:raw.message}
}
export function createSnowHistory({client,identity,normalize,coverage,count=60,timeoutMs=15000,
  maxPages=64,maxRecords=4096}={}){
  if(typeof identity!=='function'||typeof normalize!=='function'||
    coverage!==undefined&&typeof coverage!=='function'||!Number.isSafeInteger(count)||count<2||count>200||
    ![maxPages,maxRecords,timeoutMs].every(n=>Number.isSafeInteger(n)&&n>0)||timeoutMs>600000)
    throw Error('BAD_HISTORY_ADAPTER')
  const out={timeoutMs,maxPages,maxRecords}
  for(const [kind,name,field] of [['group','getGroupMessageHistory','group_id'],
    ['private','getFriendMessageHistory','user_id']]){
    if(typeof client?.[name]!=='function')continue
    const fetch=client[name].bind(client)
    // One cursor and one pinned attestation per backfill, even for the same
    // chat after a disconnect. Pages share the runtime's bounded lifetime.
    const runs=new WeakMap()
    out[kind]=async function load(q,live){
      const {signal,botQQ,after,through}=q,peer=q[field],key=kind+':'+peer
      const alive=()=>!signal.aborted&&live()===true
      let s=runs.get(signal),reason='STALE'
      try{
        check(alive())
        const generation=who(identity,botQQ)
        const account=()=>alive()&&who(identity,botQQ)===generation
        if(!s){
          if(!coverage)return unverified('NO_COVERAGE')
          reason='NO_COVERAGE'
          check(q.cursor===null&&q.snapshot===null&&(kind==='group'||peer!==botQQ))
          integer(peer)
          if(after!==null)integer(after,true)
          integer(through,true)
          const binding={account:botQQ,generation,key,after,through}
          const witness=await coverage({...binding,signal})
          check(witness?.complete===true&&opaque(witness.snapshot)&&typeof witness.current==='function'&&
            Object.entries(binding).every(([field,value])=>witness[field]===value)&&
            witness.fromStart===(after===null)&&Array.isArray(witness.ids)&&witness.ids.length>0)
          if(witness.ids.length>maxRecords)return unverified('REVIEW_LIMIT')
          const ids=Array.from(witness.ids,id=>String(integer(id,true)))
          check(new Set(ids).size===ids.length&&ids.at(-1)===through&&(after===null||ids[0]===after&&ids.length>1))
          const snapshot=witness.snapshot
          const current=witness.current.bind(witness)
          s={ids,snapshot,binding,current,part:0,offset:0}
          runs.set(signal,s)
        }
        reason='STALE'
        const valid=()=>account()&&s.binding.generation===generation&&s.binding.key===key&&
          s.binding.after===after&&s.binding.through===through&&s.binding.account===botQQ&&
          s.current({...s.binding,snapshot:s.snapshot})===true&&account()
        check(valid()&&(s.part===0||q.cursor===s.ids[s.offset]&&q.snapshot===s.snapshot))
        const params={[field]:integer(peer),message_id:integer(s.ids[s.offset],true),count,reverse_order:false}
        reason='UNAVAILABLE'
        const result=await fetch(params,{signal,timeoutMs})
        reason='STALE'
        check(valid())
        reason='PAGE_MISMATCH'
        check(Array.isArray(result?.messages)&&result.messages.length>0&&result.messages.length<=count)
        const rows=structuredClone(result.messages)
        const events=[]
        let last
        for(let i=0;i<rows.length;i++){
          const m=event(rows[i],kind,peer,botQQ)
          check(String(m.message_id)===s.ids[s.offset+i])
          if(i===0&&s.part){
            check(isDeepStrictEqual(m,s.previous))
            continue
          }
          reason='STALE'
          check(valid())
          const normalized=await normalize(structuredClone(m),{key,signal,live:valid})
          check(valid())
          reason='PAGE_MISMATCH'
          check(typeof normalized?.text==='string'&&typeof normalized.quoteTargetIsSelf==='boolean'&&
            (normalized.text.length>0||normalized.quoteTargetIsSelf))
          events.push({...m,plain_text:normalized.text,quoteTargetIsSelf:normalized.quoteTargetIsSelf})
          last=m
          if(String(m.message_id)===through)break // later live events already have their own ordering
        }
        check(last&&events.length)
        const complete=String(last.message_id)===through
        check(complete||rows.length>=2)
        s.offset+=events.length-(s.part===0?1:0)
        s.previous=last
        reason='STALE'
        check(valid())
        return {key,part:++s.part,snapshot:s.snapshot,chronological:true,events,complete,
          fromStart:after===null,next:complete?null:s.ids[s.offset],validate:valid}
      }catch{return unverified(reason)}
    }
  }
  return Object.freeze(out)
}
