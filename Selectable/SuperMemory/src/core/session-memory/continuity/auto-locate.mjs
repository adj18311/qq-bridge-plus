// The host, never chat text, selects the source, the QQ scope and (for a
// simulation only) its random marker. Cached offsets confer no authority.
import {isAbsolute} from 'node:path'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {assertSid,assertQQ} from '../config.mjs'
import {uniqueKeys} from './desktop-prompt.mjs'
import {nativeRow} from './desktop.mjs'
import {freshDesktopLog} from './desktop-io.mjs'
import {historyRecord,replacementHistoryRecord} from './super-history.mjs'
import {legacyGap} from './history-index.mjs'

const check=(ok,why='INVALID')=>{if(!ok)throw Error('SUPER_LOCATE_'+why)}
const verified=new WeakMap()
const integer=n=>Number.isSafeInteger(n)&&n>=0
const decode=s=>{
  check(typeof s==='string'&&s.length<2000000)
  const value=JSON.parse(s)
  check(uniqueKeys(s,value))
  return value
}
function stamp(rows){
  const hash=createHash('sha256')
  for(const r of rows)hash.update(JSON.stringify(r)).update('\n')
  return hash.digest('hex')
}
// Only the original object can attest a direct snapshot read. A user-supplied
// locate callback returning an empty array must still fail pointReads.
export function snapshotProof(plan,{source,sessionId,chat,limit,rollout=false}){
  const record=verified.get(plan)
  if(!record)return
  verified.delete(plan)
  check(isDeepStrictEqual(record.scope,{source,sessionId,chat,limit,rollout}))
  return {rounds:record.rounds,omitted:record.omitted}
}

function marked(rows,first,last,source,chat,tag){
  const prefix=tag+' ',users=[],answers=[],found=[]
  for(let i=first+1;i<last;i++){
    const row=rows[i]
    if(row.type==='assistant/message')answers.push(row)
    if(row.type!=='user/message'||nativeRow(row))continue
    users.push(row)
    for(const block of row.data.content??[]){
      if(block.type!=='text')continue
      for(const line of block.text.split(/\r?\n/u))if(line.startsWith(prefix))found.push(line.slice(prefix.length))
    }
  }
  if(!found.length)return
  const user=users[0],answer=answers[0],turn=rows[first].data.turn
  check(users.length===1&&user.data.source?.kind==='user'&&user.data.content.length===1&&
    (user.data.turn===undefined||user.data.turn===turn)&&found.length===1&&answers.length===1&&
    answer.data.turn===turn&&user.seq<answer.seq&&!answer.data.message?.toolCalls?.length&&
    rows[last].data.reason?.kind==='completed'&&!rows.slice(first,last).some(r=>r.type.startsWith('tool/')))
  const item=decode(found[0])
  check(item&&typeof item.chat==='string'&&typeof item.done==='boolean')
  if(!item.done||item.chat!==chat)return
  const ack=decode(answer.data.message.content.filter(v=>v.type==='text').map(v=>v.text).join('').trim())
  check(isDeepStrictEqual(ack,{session_id:source,ack:item.id})&&JSON.stringify(item)===found[0])
  return {seq:user.seq,row:historyRecord.parse(item)}
}

function indexWindows(rows){
  const windows=[]
  let first=-1,prev=-1
  for(const [i,r] of rows.entries()){
    if(r.type==='turn/start'){
      check(first<0&&integer(r.data.turn)&&r.data.turn>prev,'GAP')
      first=i
    }
    if(r.type!=='turn/end')continue
    if(first<0){check(!windows.length&&rows[0].seq>0,'GAP');continue}
    check(r.data.turn===rows[first].data.turn,'GAP')
    windows.push([first,i])
    first=-1
    prev=r.data.turn
  }
  check(first<0,'GAP')
  return windows
}

export function openEventLocator({cwd,read,tag,transport='native',maxSources=32,maxTurns=64,resolve}){
  check(typeof read==='function'&&isAbsolute(cwd)&&integer(maxSources)&&maxSources>0&&maxSources<=256&&
    integer(maxTurns)&&maxTurns>=10&&maxTurns<=1024&&
    (tag===undefined?typeof resolve==='function':/^SM-[a-zA-Z0-9]{8,64}$/u.test(tag))&&
    (typeof transport==='function'||['ptc','native'].includes(transport)))
  const cache=new Map()
  let hits=0,scans=0
  async function locate({source,sessionId,chat,limit,signal,rollout=false}){
    assertSid(source);assertSid(sessionId)
    const [kind,qq]=chat.split(':')
    check(['group','private'].includes(kind)&&chat===kind+':'+assertQQ(qq)&&
      integer(limit)&&limit>0&&limit<=maxTurns&&signal instanceof AbortSignal&&!signal.aborted)
    const scope={source,sessionId,chat,limit,rollout}
    const state=await read(source,signal)
    check(!signal.aborted&&state?.cwd===cwd&&state.id===source&&state.running===false&&state.queue===0&&
      integer(state.seq)&&Array.isArray(state.rows),'SOURCE')
    const {rows}=state
    check(rows.length>0&&rows.at(-1).seq===state.seq&&rows.every((r,i)=>integer(r.seq)&&
      typeof r.type==='string'&&(!i||r.seq===rows[i-1].seq+1)),'GAP')
    const full=rows[0].seq===0
    const last=rows.findLast(r=>r.type==='turn/end')
    if(!last)check(full,'TRUNCATED')
    check(last?state.ended===state.turn&&last.data.turn===state.turn&&last.data.reason?.kind==='completed':
      state.turn===0&&state.ended===0&&freshDesktopLog(rows,state.seq),'INCOMPLETE')
    const key=source+':'+chat,version=stamp(rows),entry=cache.get(key)
    const cached=entry?.version===version&&entry.limit>=limit&&entry.rollout===rollout
    let points=[],rounds=[],direct=false,omitted=0
    if(cached)hits++
    else scans++
    if(tag){
      const byWork=new Map(),input=new Set(),sent=new Set()
      for(const [first,end] of cached?entry.points:indexWindows(rows)){
        const result=marked(rows,first,end,source,chat,tag)
        if(!result)continue
        const {row,seq}=result
        if(byWork.has(row.id)){check(isDeepStrictEqual(row,byWork.get(row.id).row),'CONFLICT');continue}
        for(const [messages,seen] of [[row.input,input],[row.sent,sent]]){
          for(const m of messages){check(!seen.has(m.id),'DUPLICATE');seen.add(m.id)}
        }
        byWork.set(row.id,{row,seq,first,end})
      }
      const recent=[...byWork.values()].slice(-limit)
      points=recent.map(p=>[p.first,p.end])
      rounds=recent.map(p=>p.row)
      direct=!rounds.length
      check(full||rounds.length===limit,'TRUNCATED')
    }else{
      const resolved=await resolve({...scope,rows,full,signal,windows:cached?entry.points:indexWindows(rows),cached})
      omitted=rollout===true?legacyGap(resolved):0
      check(!signal.aborted&&Array.isArray(resolved?.rounds)&&resolved.rounds.length+omitted<=limit&&
        (resolved.complete===true||resolved.rounds.length===limit||omitted>0),'TRUNCATED')
      const schema=rollout?historyRecord:replacementHistoryRecord
      rounds=resolved.rounds.map(x=>schema.parse(x))
      check(rounds.every(x=>x.chat===chat))
      points=resolved.points??[]
      direct=true
    }
    check(!signal.aborted&&points.length<=maxTurns)
    const output={rounds,seqs:tag?points.map(([first,end])=>rows.slice(first+1,end)
      .find(r=>r.type==='user/message'&&!nativeRow(r)).seq):[],
      transport:typeof transport==='function'?transport(scope):transport}
    check(['ptc','native'].includes(output.transport))
    if(direct)verified.set(output,{scope,rounds:structuredClone(rounds),omitted})
    cache.delete(key)
    cache.set(key,cached?entry:{version,limit,rollout,points:points.map(([first,end])=>[first,end])})
    if(cache.size>maxSources)cache.delete(cache.keys().next().value)
    return output
  }
  locate.stats=()=>({sources:cache.size,hits,scans})
  return locate
}
