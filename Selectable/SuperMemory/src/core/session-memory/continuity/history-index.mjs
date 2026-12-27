import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {sha256} from '../archive.mjs'
import {cell} from '../state.mjs'
import {assertSid,identity} from '../config.mjs'
import {exists,folderName} from './super-files.mjs'
import {readDonor} from './super-inherit.mjs'
import {uniqueKeys} from './desktop-prompt.mjs'

const check=ok=>{if(!ok)throw Error('SUPER_LOCATE_UNVERIFIED')}
const digest=data=>sha256(JSON.stringify(data))
const ledger=store=>cell(store,'DSH_INDEX.json',[])
const positive=n=>Number.isSafeInteger(n)&&n>0
function point(id,work,turn,rows){
  const start=rows.findIndex(r=>r.type==='turn/start'&&r.data.turn===turn)
  const end=rows.findIndex(r=>r.type==='turn/end'&&r.data.turn===turn)
  check(start>=0&&end>start&&rows[end].data.reason?.kind==='completed')
  const part=rows.slice(start,end+1)
  check(part.every((r,i)=>r.seq===part[0].seq+i)&&part.some(r=>r.type==='user/message'&&r.data.source?.kind==='user')&&
    part.some(r=>r.type==='assistant/message'&&r.data.turn===turn))
  return {work:digest(work),start:part[0].seq,end:part.at(-1).seq,turn,hash:digest([id,work,part])}
}
// A verified Desktop reply is only a position hint. The authoritative work
// and actual receipts come from the committed owner ledger, never the model.
export function recordPoint(store,work,{id,rows,turn},max=32){
  check(positive(max)&&max<=1024&&positive(turn)&&typeof work==='string'&&work.length>0&&
    store.key.split(':')[0]===assertSid(id)&&store.superBot)
  const next=point(id,work,turn,rows)
  store.withLock(()=>{
    const state=ledger(store),prior=state.read()
    check(Array.isArray(prior))
    const records=prior.filter(r=>r.work!==next.work)
    state.write([...records,next].slice(-max))
  })
}

function managed({rows,source,chat,limit,full},prior){
  const {store,ordinary}=prior,points=[],rounds=[]
  const list=ledger(store).read()
  check(Array.isArray(list)&&list.length<=1024)
  const retained=[...ordinary.files.flat(),...ordinary.pending].slice(-limit)
  // A valid retention policy can leave fewer sealed rounds than the requested
  // window. Only a verified, contiguous suffix with an exact host watermark
  // proves an intentional eviction. A missing file or hint must still fail.
  const first=ordinary.index.archives[0]?.start??1
  const available=ordinary.total-first+1
  check(retained.length===Math.min(limit,available)&&
    (available>=Math.min(limit,ordinary.total)||first>1&&prior.host?.completed===ordinary.total&&
      retained[0]?.no===first&&retained.at(-1)?.no===ordinary.total))
  for(const item of retained){
    check(item.target===store.key)
    const hints=list.filter(p=>p.work===digest(item.id))
    check(hints.length<=1)
    if(hints.length){
      const [hint]=hints
      const first=hint.start-rows[0].seq,last=hint.end-rows[0].seq
      check(item.actor===source&&first>=0&&last<rows.length&&last>first&&
        isDeepStrictEqual(hint,point(source,item.id,hint.turn,rows.slice(first,last+1))))
      points.push([first,last])
    }else{
      // Delegated, inherited and policy-only work can lack a local model
      // turn. A sealed bridge completion is required. Never open the other
      // actor's Desktop or reconstruct an old identity from chat text.
      check(prior.host?.completed===ordinary.total||
        item.no<=Number(ordinary.index.inheritance?.rounds?.at(-1)?.through??0))
    }
    const input=item.input.map(({seq,id,...m})=>{
      check(id.startsWith(chat+':'))
      return {...m,id:id.slice(chat.length+1)}
    })
    const sent=item.sent.map(({id,...m})=>{
      const parts=id.split('/')
      check(parts.length===3&&parts[0]==='sent'&&parts[1].endsWith(':'+chat))
      assertSid(parts[1].slice(0,-chat.length-1))
      return {...m,id:parts[2]}
    })
    rounds.push({id:item.id,chat,done:true,input,sent,actor:item.actor})
  }
  check(ordinary.total>0||full&&!list.length)
  return {rounds,points,complete:true}
}

function parse(text){
  check(typeof text==='string'&&text.length<2_000_000)
  const obj=JSON.parse(text)
  check(uniqueKeys(text,obj))
  return obj
}
const reads=new Set(['qq_wait_for_messages','qq_get_unread_messages'])
const complete=new Set(['qq_mark_read','qq_set_wake_config'])
const writes=new Set(['qq_send_message','qq_reply','qq_send_group_message','qq_send_private_message'])
// Pre-receipt bridges acknowledged a successful qq_send_message with
// counts, delays and quote metadata. Neither the prompt nor the arguments
// prove which QQ ids were sent. Omit that *closed batch* as a unit on first
// rollout only. A generic count, failed write or malformed receipt is fatal.
const oldFields=new Set(['ok','key','sent','failed','delays','quoted','hint','warn','splitWarn'])
function oldSend(name,args,result){
  return name==='qq_send_message'&&Object.keys(result).every(k=>oldFields.has(k))&&
    positive(result.sent)&&result.failed===0&&Object.hasOwn(result,'quoted')&&
    (result.quoted===null||typeof result.quoted==='object'&&!Array.isArray(result.quoted))&&
    Array.isArray(result.delays)&&result.delays.length===result.sent-1&&
    result.delays.every(n=>Number.isFinite(n)&&n>=0)&&Array.isArray(args?.messages)&&
    args.messages.length===result.sent&&args.messages.every(m=>typeof m==='string'&&!!m.trim())
}
// Only the native resolver can attest an incomplete, but identified, old
// transport. A custom locator returning a lookalike object has no such proof.
const legacyGaps=new WeakMap()
export const legacyGap=result=>legacyGaps.get(result)??0

function legacy({rows,windows,chat,limit,full,rollout},bot){
  const found=[],positions=[],seen=new Map()
  let recognized=false,hasUser=false,failedRead=false
  // Traverse backwards: an older obsolete transport cannot poison a
  // completely witnessed recent suffix. A tool output must match its call.
  for(let i=windows.length-1;i>=0&&found.length<limit;i--){
    const [a,b]=windows[i],turn=rows[a].data.turn
    const calls=new Map(),inputs=new Map(),sent=[],closed=[]
    let watermark=0,old=false,incomplete=false
    for(let j=a+1;j<b;j++){
      const {data,type}=rows[j]
      if(type==='user/message'&&data.source?.kind==='user')hasUser=true
      if(type==='tool/call'){
        check(data.turn===turn&&data.callId&&!calls.has(data.callId)&&typeof data.name==='string')
        const name=data.name.split('__').at(-1)
        check(!['run_code','execute_code'].includes(name))
        const args=typeof data.arguments==='string'?parse(data.arguments):data.arguments
        calls.set(data.callId,{name,key:args?.key,args,done:false})
        continue
      }
      if(type!=='tool/result')continue
      const msg=data.message,call=calls.get(msg?.toolCallId)
      check(call&&!call.done&&data.turn===turn)
      call.done=true
      const {name,key}=call
      if(!reads.has(name)&&!complete.has(name)&&!writes.has(name)){
        check(!/^qq_(?:reply|send)/.test(name))
        continue
      }
      check(msg.content?.length===1&&msg.content[0].type==='text')
      if(rollout&&msg.isError===true&&key===chat&&
        (name==='qq_set_wake_config'||name==='qq_get_unread_messages')){
        // A failed housekeeping call is neither a read nor an ACK. It
        // cannot close a batch, or on its own prove there was no history.
        const text=msg.content[0].text
        check(rows[b].data.reason?.kind==='completed'&&typeof text==='string'&&!!text.trim()&&
          !/^[\[{]/u.test(text.trimStart()))
        failedRead=true
        continue
      }
      check(msg.isError===false)
      const result=parse(msg.content[0].text)
      check(result.ok===true&&result.key===key&&typeof key==='string'&&!result.truncated&&
        !result.partial&&!result.uncertain&&!result.error)
      recognized=true
      if(key!==chat)continue
      check(rows[b].data.reason?.kind==='completed')
      if(reads.has(name)){
        const batch=name==='qq_wait_for_messages'?result.newMessages:result.messages
        check(Array.isArray(batch))
        for(const m of batch){
          check(positive(m.seq)&&positive(m.time)&&Number.isSafeInteger(result.readThroughSeq)&&
            result.readThroughSeq>=0&&!m.isSelf&&typeof m.sender==='string'&&typeof m.text==='string'&&
            typeof m.userId==='string'&&/^[1-9]\d*$/u.test(m.userId)&&m.userId!==bot&&
            (!chat.startsWith('private:')||chat==='private:'+m.userId))
          if(m.messageId==null||m.seq>result.readThroughSeq)incomplete=true
          if(m.messageId!=null)check((typeof m.messageId==='string'||Number.isSafeInteger(m.messageId))&&
            /^-?[1-9]\d*$/u.test(String(m.messageId)))
          const entry={id:String(m.messageId),at:m.time,uid:m.userId,name:m.sender,text:m.text}
          check(!inputs.has(m.seq)||isDeepStrictEqual(inputs.get(m.seq),entry))
          inputs.set(m.seq,entry)
          watermark=Math.max(watermark,m.seq)
        }
      }else if(writes.has(name)){
        if(rollout&&oldSend(name,call.args,result)){
          check(!sent.length)
          old=true
          continue
        }
        check(!old&&positive(result.sent)&&result.failed===0&&Array.isArray(result.receipts)&&
          result.receipts.length===result.sent&&inputs.size)
        sent.push(...result.receipts)
      }else{
        if(!inputs.size&&!old&&result.markedCount===0)continue
        check(positive(result.markedCount)&&inputs.size&&result.readThroughSeq===watermark)
        if(old){
          // Initial input may have arrived in a legacy wake prompt. Never
          // reconstruct those messages or a receipt from free text.
          check(result.markedCount>=inputs.size&&result.markedCount<=watermark)
          closed.push({id:msg.toolCallId,omitted:true})
        }else{
          check(!incomplete&&result.markedCount===inputs.size)
          const input=[...inputs].sort(([x],[y])=>x-y).map(([,m])=>m)
          closed.push({id:msg.toolCallId,chat,done:true,input,sent:sent.splice(0)})
        }
        inputs.clear()
        watermark=0
        old=incomplete=false
      }
    }
    check([...calls.values()].every(c=>c.done)&&!old&&!inputs.size&&!sent.length)
    if(closed.length)positions.unshift([a,b])
    for(const row of closed.reverse()){
      if(seen.has(row.id)){check(isDeepStrictEqual(seen.get(row.id),row));continue}
      seen.set(row.id,row)
      found.unshift(row)
    }
  }
  check(found.length||!failedRead&&(!hasUser||recognized))
  const recent=found.slice(-limit),rounds=recent.filter(r=>!r.omitted)
  const result={rounds,points:positions,complete:full}
  if(recent.length>rounds.length)legacyGaps.set(result,recent.length-rounds.length)
  return result
}

export function historyResolver({root,bot,settings}){
  return scope=>{
    const [kind,qq]=scope.chat.split(':')
    const binding={sid:scope.source,kind,qq}
    identity(binding)
    if(!exists(join(root,folderName(binding))))return legacy(scope,bot)
    return managed(scope,readDonor(root,binding,bot,settings))
  }
}
