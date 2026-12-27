import { performance } from 'node:perf_hooks'

// The provider is a trusted adapter, never model input. It supplies the same
// normalized text used at live intake and attests a complete ordered interval.
const positive=n=>Number.isSafeInteger(n)&&n>0
const opaque=x=>typeof x==='string'&&!!x.trim()&&x.length<=256&&!/[\r\n]/.test(x)
const identifier=x=>Number.isSafeInteger(x)||opaque(x)
const same=(x,y)=>identifier(x)&&String(x)===y
const unverified=reason=>({status:'UNVERIFIED',reason})
const reject=()=>{throw Error('UNVERIFIED')}

function asEvent(m,key,kind,peer,botQQ){
  const {message_type,self_id,user_id,message_id,plain_text,time,sender}=m
  if(message_type!==kind||!same(self_id,botQQ)||!identifier(user_id)||
    !identifier(message_id)||String(message_id).startsWith('@')||
    typeof plain_text!=='string'||!positive(time)||!positive(time*1000))reject()
  if(kind==='group'?!same(m.group_id,peer):
    !same(m.peer_id,peer)||!same(user_id,peer)&&!same(user_id,botQQ))reject()
  // Pin only the facts needed by the scheduler while this page is current.
  // A provider may reuse its arrays or trigger new arrivals in an accessor.
  const {message,sub_type,target_id,quoteTargetIsSelf}=m
  const mentioned=Array.isArray(message)&&message.some(part=>part?.type==='at'&&same(part.data?.qq,botQQ))
  const msg={messageId:message_id,userId:user_id,sender:String(sender?.card||sender?.nickname||''),
    message:mentioned?[{type:'at',data:{qq:botQQ}}]:[],quoteTargetIsSelf:quoteTargetIsSelf===true,
    ...(sub_type==='poke'&&same(target_id,botQQ)?{sub_type:'poke',target_id:botQQ}:{})}
  return {key,msg,at:time*1000,raw:plain_text}
}

export function pendingStats(s,now,{warnAfterMs,warnCount}={}) {
  if([warnAfterMs,warnCount].some(x=>x!==undefined&&!positive(x)))throw Error('BAD_BACKLOG')
  const age=list=>list.length?list.reduce((max,m)=>Math.max(max,now-m.at),0):null
  const held=s.gap?.held??[]
  const oldestUnreadMs=age(s.unread),oldestHeldMs=age(held.map(f=>f.message))
  const oldestMs=oldestUnreadMs===null?oldestHeldMs:Math.max(oldestUnreadMs,oldestHeldMs??0)
  const warnings=[]
  if(warnAfterMs&&oldestMs!==null&&oldestMs>=warnAfterMs)warnings.push('WAIT')
  if(warnCount&&held.length+s.unread.length>=warnCount)warnings.push('COUNT')
  return {unread:s.unread.length,held:held.length,inProgress:s.work?.input.length??0,
    oldestUnreadMs,oldestHeldMs,oldestMs,oldestInProgressMs:age(s.work?.input??[]),
    openIntervals:s.gap?1:0,unverifiedIntervals:s.unverifiedGaps??0,warnings}
}

export function interval(s,key){
  const extract=id=>id?.startsWith(key+':')?id.slice(key.length+1):null
  const stable=id=>opaque(id)&&!id.startsWith('@')
  const gap=s.gap
  if(!gap)return null
  const after=extract(s.anchorId),through=extract(gap.held[gap.firstLive]?.message.id)
  const usable=gap.phase==='UNVERIFIED'&&!s.freeze&&(!s.last||stable(after))&&stable(through)&&
    gap.held.slice(0,gap.firstLive).every(f=>stable(extract(f.message.id)))
  return {ticket:gap.id,usable,after,through,fromStart:s.last===0}
}

export function openHistory(settings={},botQQ) {
  const {timeoutMs=15000,maxPages=64,maxRecords=4096,clock=()=>performance.now()}=settings
  if(![timeoutMs,maxPages,maxRecords].every(positive)||timeoutMs>600000||
    typeof clock!=='function'||
    [settings.group,settings.private].some(f=>f!==undefined&&typeof f!=='function'))throw Error('BAD_HISTORY')
  const running=new Map()
  async function backfill(key,api) {
    if(!api.allowed())throw Error('FORBIDDEN')
    if(running.has(key))return {status:'IN_PROGRESS'}
    const window=api.inspect()
    if(!window)return {status:'NO_GAP'}
    if(!window.usable)return unverified('NO_STABLE_BOUNDARY')
    const [kind,peer]=key.split(':'),load=settings[kind]
    if(typeof load!=='function')return unverified('UNAVAILABLE')
    const controller=new AbortController(),signal=controller.signal
    running.set(key,controller)
    const deadline=clock()+timeoutMs
    const expired=()=>signal.aborted||clock()>=deadline
    function current(){
      if(expired()||!api.allowed())return false
      const now=api.inspect()
      return now?.usable===true&&now.ticket===window.ticket&&now.after===window.after&&
        now.through===window.through&&!expired()
    }
    const timer=setTimeout(()=>controller.abort(),timeoutMs)
    try{
      const stopped=new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}))
      const request={...(kind==='group'?{group_id:peer}:{user_id:peer}),botQQ,
        after:window.after,through:window.through,signal}
      const seen=new Set(),events=[]
      let cursor=null,snapshot=null
      for(let part=1;part<=maxPages;part++){
        if(!current())return unverified('STALE')
        const result=await Promise.race([stopped,load({...request,cursor,snapshot},current)])
        if(expired())return unverified('CANCELLED')
        if(result?.status==='UNVERIFIED'&&
          ['UNAVAILABLE','NO_COVERAGE','STALE','PAGE_MISMATCH','REVIEW_LIMIT'].includes(result.reason))
          return unverified(result.reason)
        const {key:source,part:index,snapshot:version,chronological,events:rows,complete,next,fromStart}=result
        if(source!==key||index!==part||!opaque(version)||snapshot!==null&&snapshot!==version||
          chronological!==true||!Array.isArray(rows)||!rows.length)reject()
        const count=rows.length
        if(count>maxRecords-events.length)return unverified('REVIEW_LIMIT')
        snapshot=version
        for(let i=0;i<count;i++){
          if(expired())return unverified('CANCELLED')
          events.push(asEvent(rows[i],key,kind,peer,botQQ))
        }
        if(complete===true){
          if(next!==null||window.fromStart&&fromStart!==true||
             !same(events.at(-1).msg.messageId,window.through))reject()
          if(!current()||result.validate!==undefined&&(result.validate()!==true||!current()))return unverified('STALE')
          const outcome=api.recover({id:window.ticket,complete:true,fromStart:window.fromStart,events})
          return {status:'VERIFIED',...outcome}
        }
        if(complete!==false||!opaque(next)||seen.has(next))reject()
        seen.add(next)
        cursor=next
      }
      return unverified('REVIEW_LIMIT')
    }catch{return unverified('INCOMPLETE_OR_UNAVAILABLE')}
    finally{clearTimeout(timer);running.delete(key);controller.abort()}
  }
  return Object.freeze({backfill,stop(key){
    if(key!==undefined)running.get(key)?.abort()
    else for(const task of running.values())task.abort()
  }})
}
