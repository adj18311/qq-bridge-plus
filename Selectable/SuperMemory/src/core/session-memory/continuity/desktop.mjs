// Trusted, opt-in resident adapter. The resident's supervised work claim is
// durable before ask. Never add another retry loop or persist a transcript here.
import { randomBytes,randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { assertSid } from '../config.mjs'
import { sha256 } from '../archive.mjs'
import { ModelNotAccepted } from '../runner.mjs'
import { openMaterialReceiver } from '../resident/delivery.mjs'
import { openFaultLedger } from './faults.mjs'
import { checkedPacket,compose,parseReport } from './desktop-prompt.mjs'

import {recoveryContext} from './recovery-context.mjs'
import {freshDesktopLog} from './desktop-io.mjs'
import {profile,pinModel,matchesModel,selectionEvent} from './model-profile.mjs'
export {profile}
class DesktopError extends Error {}
const check=(ok,code='DESKTOP_INVALID')=>{if(!ok)throw new DesktopError(code)}
const safeError=e=>e instanceof DesktopError?e:new DesktopError('DESKTOP_FAILED')
const refused=Symbol('definitely not accepted')
const timeline=row=>['plugin:timeline/request','plugin:timeline/report'].includes(row.type)
const positive=n=>Number.isSafeInteger(n)&&n>0
const point=({turn,seq})=>({turn,seq})
const translation=row=>row.type==='plugin:translator/request'||row.type==='plugin:translator/result'
// Desktop writes these display events asynchronously, even after turn/end.
// They are never input, output or proof that a tool call succeeded.
const displayOnly=row=>timeline(row)||translation(row)
// Only an exact status lookup or a matching pre-dispatch refusal is safe.
// A generic MCP error, a timeout or an unpaired call proves nothing.
const nativeCalls=new Map([
  ['qq_send_message','发送'],['qq_send_private_message','发送'],['qq_send_group_message','发送'],
  ['qq_reply','回复'],['qq_get_recent_messages','获取最近消息'],['qq_get_unread_messages','获取未读消息'],
  ['qq_check_takeover','status']
].map(([name,kind])=>['mcp__snowluma__'+name,kind]))
function closedNativeCalls(rows,turn){
  const calls=new Map()
  for(const {type,data} of rows){
    if(!type.startsWith('tool/'))continue
    if(data?.turn!==turn||!positive(data.step))return false
    if(type==='tool/call'){
      if(!nativeCalls.has(data.name)||
        typeof data.callId!=='string'||!data.callId||calls.has(data.callId))return false
      calls.set(data.callId,{step:data.step,kind:nativeCalls.get(data.name)})
      continue
    }
    const m=data.message,id=m?.toolCallId
    const call=calls.get(id)
    if(type!=='tool/result'||call?.step!==data.step||
      m.role!=='tool'||m.source?.kind!=='tool'||m.source.callId!==id||
      m.content?.length!==1||m.content[0]?.type!=='text')return false
    const text=m.content[0].text
    if(typeof text!=='string')return false
    if(call.kind==='status'){
      if(data.error||m.isError!==false)return false
      let status
      try{status=JSON.parse(text)}catch{return false}
      if(!['FREE','PENDING','CONTROLLING'].includes(status?.status)||typeof status.enabled!=='boolean'||
        status.hint!==undefined&&typeof status.hint!=='string'||
        !Object.keys(status).every(k=>['enabled','status','hint'].includes(k)))return false
    }else{
      const prefix='Error: '+call.kind+'失败：'
      if(data.error?.code!=='MCP_TOOL_ERROR'||m.isError!==true||!text.startsWith(prefix))return false
      const reason=text.slice(prefix.length)
      if(reason!=='已由会话记忆宿主管理，请使用对应工具。'&&
        reason!=='当前操作由会话记忆宿主管理，本次请求未执行。请勿换用其他工具重复提交。'&&
        !/^\[SM_(?:NOT_IDLE|MANAGED)\] /u.test(reason))return false
    }
    calls.set(id,null)
  }
  return calls.size>0&&[...calls.values()].every(step=>step===null)
}
// The Desktop can close while Basic is long polling. Only the final wait
// may lack a receipt. Earlier sends must have their own positive receipt.
// The interrupted turn is never replayed or counted as a finished reply.
const modelTransport=reason=>reason?.kind==='error'&&reason.error?.code==='TRANSPORT'
// A failed model request can follow a long native chat. Only use its cursor
// after two matching idle snapshots. A failed read cannot stand in for a send.
function closedNativeSteps(rows,turn,step,transport=false){
  const tools=rows.filter(r=>r.type.startsWith('tool/'))
  if(tools.length%2||!transport&&!tools.length)return false
  const seen=new Set()
  for(let i=0;i<tools.length;i+=2){
    const call=tools[i],result=tools[i+1],c=call.data,r=result.data,m=r?.message
    if(call.type!=='tool/call'||result.type!=='tool/result'||c?.turn!==turn||r?.turn!==turn||
       !positive(c.step)||c.step!==r.step||!c.callId||typeof c.callId!=='string'||seen.has(c.callId)||
       m?.role!=='tool'||m.source?.kind!=='tool'||m.source.callId!==c.callId||m.toolCallId!==c.callId)return false
    seen.add(c.callId)
    const wait=c.name==='mcp__snowluma__qq_wait_for_messages'
    if(!transport&&i===tools.length-2)return wait&&c.step===step&&m.isError===true&&r.error?.code==='TOOL_OUTCOME_UNKNOWN'
    if(c.step>=step)return false
    if(transport){
      const local=c.name==='mcp__snowluma__qq_supermemory_special'
      if((local||wait)&&m.isError===true&&r.error?.code==='MCP_TOOL_ERROR')continue
      if(!r.error&&m.isError===false&&(local||[
        'qq_mark_read','qq_get_prompt','qq_set_wake_config','qq_supermemory_cross_read'
      ].some(name=>c.name==='mcp__snowluma__'+name)))continue
    }
    if(r.error||m.isError!==false)return false
    if(wait||['status','获取最近消息','获取未读消息'].includes(nativeCalls.get(c.name)))continue
    if(!['发送','回复'].includes(nativeCalls.get(c.name))||m.content?.length!==1||m.content[0]?.type!=='text')return false
    let receipt
    try{receipt=JSON.parse(m.content[0].text)}catch{return false}
    if(receipt?.ok!==true||!positive(receipt.sent)||receipt.failed!==0)return false
  }
  return transport
}
// An interrupted native turn may locate a reused seat at startup only. It
// never counts as a completed response, history evidence, or a delivery.
function closedBaseline({turn,ended,seq,rows},choice,allowInterrupted,manual){
  if(!choice||ended!==null||!positive(turn)||!positive(seq))return false
  const first=rows.findLastIndex(row=>row?.type==='turn/start')
  if(first<0||rows[first].data?.turn!==turn||rows[first].seq<0)return false
  const tail=rows.slice(first)
  if(!tail.every((r,i)=>r?.seq===seq-tail.length+i+1&&typeof r.type==='string'))return false
  const stop=tail.findIndex(r=>r.type==='turn/end')
  if(stop<1||tail[stop].data?.turn!==turn)return false
  const body=tail.slice(1,stop),reason=tail[stop].data.reason
  if(body.some(r=>r.type.startsWith('session/')||r.type.startsWith('turn/')||
    r.data?.turn!==undefined&&r.data.turn!==turn))return false
  // Desktop can append translation metadata, close the seed and write the
  // model and reasoning level separately. The final selection must match
  // both trusted projections checked by the inspector.
  let sealed=false,selection
  for(const row of tail.slice(stop+1)){
    if(displayOnly(row))continue
    if(row.type==='session/end-seed'&&!sealed&&exactReceipt(row.data,{})){sealed=true;continue}
    if(row.type!=='model/selection'||!pinModel({...row.data,reasoningEffort:row.data?.reasoningEffort??''},row.data)||
      !selectionEvent(row,row.data))return false
    selection=row
  }
  if(selection&&!selectionEvent(selection,choice))return false
  const last=body.at(-1)
  const stepClosed=last?.type==='step/end'&&last.data?.turn===turn&&positive(last.data.step)
  if(reason?.kind==='interrupted')return allowInterrupted&&stepClosed&&closedNativeSteps(body,turn,last.data.step)
  if(modelTransport(reason)||manual&&reason?.kind==='error')return allowInterrupted&&stepClosed&&
    body.some(r=>r.type==='assistant/attempt'&&r.data.step===last.data.step)&&
    closedNativeSteps(body,turn,last.data.step,true)
  if(reason?.kind==='aborted')return sealed||stepClosed&&closedNativeCalls(body,turn)
  return reason?.kind==='error'&&reason.error?.code==='INVALID_REQUEST'&&reason.error.status===400&&
    stepClosed&&last.data.step===1&&body.some(r=>r.type==='assistant/attempt'&&r.data?.step===1)&&
    !body.some(r=>r.type.startsWith('tool/')||r.type==='assistant/message'||r.data?.step>1)
}
const pendingDesktop=()=>Object.assign(new DesktopError('NOT_IDLE'),{retryWhenIdle:true})
function requireIdle(state,id,cwd,baseline,allowInterrupted=false,manual=false){
  // Desktop can start its recovery turn between session.list and the
  // snapshot. A changing turn or a queued prompt is a reason to wait, never
  // proof that an interrupted request completed or that it should be replayed.
  if(baseline&&state?.id===id&&state.cwd===cwd&&Array.isArray(state.rows)){
    if(state.running===true||Number.isSafeInteger(state.queue)&&state.queue>0)throw pendingDesktop()
    const last=state.rows.findLast(r=>r?.type==='turn/start'||r?.type==='turn/end')
    if(last?.type==='turn/start'&&positive(last.data?.turn))throw pendingDesktop()
  }
  check(state?.id===id&&state.cwd===cwd&&state.running===false&&state.queue===0&&
    Array.isArray(state.rows)&&(state.ended===state.turn||closedBaseline(state,baseline,allowInterrupted,manual))&&
    (positive(state.turn)&&positive(state.seq)||state.turn===0&&freshDesktopLog(state.rows,state.seq)),'NOT_IDLE')
  return state
}
export function assertDesktopIdle(state,id,cwd){
  return requireIdle(state,id,cwd,null)
}
function suffix(prior,state){
  check(state.rows.every(row=>Number.isSafeInteger(row?.seq)),'EVENT_GAP')
  const rows=state.rows.filter(row=>row.seq>prior.seq)
  check(rows.length===state.seq-prior.seq&&rows.every((r,i)=>r.seq===prior.seq+i+1),'EVENT_GAP')
  return rows
}
function unchanged(prior,state,selection){
  const rows=suffix(prior,state)
  // assertDesktopIdle already validated the entire zero-turn prelude, including
  // the marker's position and payload. Never allow it after a completed turn.
  check(state.turn===prior.turn&&rows.every(r=>displayOnly(r)||selection&&selectionEvent(r,selection)||
    state.turn===0&&r.type==='session/end-seed'),'SESSION_CHANGED')
}
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value)
// Desktop records a direct steer as a matching next-step insertion followed
// by consumption inside the new turn. Never accept a next-turn enqueue.
function validateSteer(rows,start,end,message,prompt,rpcId){
  const splice=rows.filter(r=>r.type==='agent/inbox/spliced')
  if(splice.length||rpcId!==undefined){
    const [a,b]=splice,ins=a?.data,out=b?.data,item=ins?.inserted?.[0]
    check(splice.length===2&&a.seq<start.seq&&start.seq<b.seq&&b.seq<message.seq&&
      ins?.target==='next-step'&&ins.start===0&&(ins.removedCount??0)===0&&ins.inserted?.length===1&&
      // The envelope ID belongs to callUnary. The turn's source ID binds
      // the insertion to its consumption. Link both to the exact random trial.
      item?.role==='user'&&item.source?.kind==='user'&&uuid(rpcId)&&uuid(item.source.rpcId)&&
      message.data.source.rpcId===item.source.rpcId&&item.content?.length===1&&item.content[0].type==='text'&&
      item.content[0].text===prompt&&out?.target==='next-step'&&out.start===0&&out.removedCount===1&&
      Array.isArray(out.inserted)&&out.inserted.length===0,'STEER_MISMATCH')
  }
  // A resumed Desktop session can close its seed at the exact boundary
  // before this insertion. Never excuse a reset or any other state change.
  const changes=rows.filter(r=>r.type.startsWith('session/'))
  const titles=changes.filter(r=>r.type==='session/title'),title=titles[0]
  if(title){
    const {title:label,messageSeqs,source}=title.data??{}
    // Desktop may name a new session from its first user message. The
    // fallback title is display metadata, bound to this exact steer.
    check(titles.length===1&&start.data.turn===1&&message.seq<title.seq&&title.seq<end.seq&&
      typeof label==='string'&&!!label.trim()&&label.length<=512&&!/[\r\n\0]/u.test(label)&&
      Array.isArray(messageSeqs)&&messageSeqs.length===1&&messageSeqs[0]===message.seq&&
      exactReceipt(source,{kind:'fallback'})&&exactReceipt(title.data,{title:label,messageSeqs,source}),
      'SESSION_CHANGED')
  }
  const remaining=changes.filter(r=>r!==title),seed=remaining[0]
  check(!seed||(remaining.length===1&&seed.type==='session/end-seed'&&
    exactReceipt(seed.data,{})&&seed.seq+1===splice[0]?.seq),
    'SESSION_CHANGED')
  check(rows.filter(r=>r.seq<start.seq).every(r=>r===splice[0]||r===seed||displayOnly(r)),'SESSION_CHANGED')
}
// Native reminders can occupy a user/message row too. Match the event
// source as well as its envelope. A human cannot become metadata by typing
// the wrapper in a regular message. Never store or interpret reminder prose.
export function nativeRow(row){
  const data=row.data,source=data?.source,entry=source?.sections?.[0]
  if(data?.role!=='user'||!uuid(data.id)||data.content?.length!==1||data.content[0]?.type!=='text')return false
  const body=data.content[0].text,left='<system-reminder>\n',right='\n</system-reminder>'
  if(typeof body!=='string'||body.length>16384||!body.startsWith(left)||!body.endsWith(right))return false
  const inside=body.slice(left.length,-right.length)
  if(!inside.trim()||/<\/?system-reminder>/iu.test(inside))return false
  if(source?.kind==='ptc-mode')return exactReceipt(source,{kind:'ptc-mode'})
  if(!['runtime-context','time-context'].includes(source?.kind))return false
  const {kind,sections}=source
  if(!exactReceipt(source,{kind,form:'snapshot',sections})||!Array.isArray(sections)||!sections.length||
    sections.length>32||!sections.every(s=>typeof s?.text==='string'&&!!s.text.trim()&&
      typeof s.name==='string'&&/^[a-zA-Z0-9._:-]{1,96}$/u.test(s.name)&&exactReceipt(s,{name:s.name,text:s.text})))return false
  if(kind==='time-context')return sections.length===1&&entry.name===kind&&entry.text===inside
  const lines=sections.map(s=>s.text).join('\n\n')
  const heading=inside.slice(0,-lines.length)
  return inside.endsWith(lines)&&/^[^\r\n]{1,512}\n\n$/u.test(heading)
}
function validate(base,after,prompt,trial,packet,rpcId,profile){
  assertDesktopIdle(after,base.id,base.cwd)
  const turn=base.turn+1,rows=suffix(base,after)
  const events=type=>rows.filter(r=>r.type===type)
  const starts=events('turn/start'),ends=events('turn/end'),messages=events('user/message'),answers=events('assistant/message')
  const users=messages.filter(m=>!nativeRow(m))
  check(after.turn===turn&&starts.length===1&&ends.length===1&&starts[0].data?.turn===turn&&
    ends[0].data?.turn===turn&&ends[0].data?.reason?.kind==='completed','TURN_MISMATCH')
  unchanged({turn,seq:ends[0].seq},after)
  check(!rows.some(r=>r.type.startsWith('tool/')),'UNEXPECTED_TOOL')
  const user=users[0]?.data
  // Some Desktop versions omit turn on user records. The exact interval,
  // source and question are mandatory even when this redundant tag is absent.
  check(users.length===1&&user?.source?.kind==='user'&&
    user.content?.length===1&&user.content[0].type==='text'&&user.content[0].text===prompt&&
    starts[0].seq<users[0].seq,'PROMPT_MISMATCH')
  validateSteer(rows,starts[0],ends[0],users[0],prompt,rpcId)
  const answer=answers[0]?.data,message=answer?.message,source=message?.source
  check(answers.length===1&&answer?.turn===turn&&users[0].seq<answers[0].seq&&
    answers[0].seq<ends[0].seq,'ANSWER_MISMATCH')
  check(messages.length<=4&&new Set(messages.map(r=>r.data.source.kind)).size===messages.length&&
    messages.every(r=>r.seq>=users[0].seq&&r.seq<answers[0].seq&&
      (r.data.turn===undefined||r.data.turn===turn)),'PROMPT_MISMATCH')
  check(source?.provider===profile.provider&&source.model===profile.model&&
    (source.reasoningEffort===undefined||source.reasoningEffort===profile.reasoningEffort),'MODEL_SOURCE')
  check(!message.toolCalls?.length&&Array.isArray(message.content)&&message.content.every(c=>
    c.type==='text'&&typeof c.text==='string'||c.type==='thinking'||c.type==='reasoning'),'UNEXPECTED_OUTPUT')
  const raw=message.content.filter(c=>c.type==='text').map(c=>c.text).join('').trim()
  try{return parseReport(raw,base.id,trial,packet)}catch{throw new DesktopError('BAD_REPORT')}
}
function notice(fn,data){
  try{Promise.resolve(fn?.(data)).catch(()=>{})}catch{/* diagnostics confer no authority */}
}
// A non-cooperative client can settle after cancellation. Observe its promise
// without waiting for it or ever allowing its result to reenter the live turn.
async function cancellable(signal,call){
  if(!signal)return call()
  check(!signal.aborted,'SCOPE_CHANGED')
  let stop
  const cancelled=new Promise(resolve=>{
    stop=()=>resolve()
    signal.addEventListener('abort',stop,{once:true})
  })
  try{
    const result=await Promise.race([cancelled,call()])
    check(!signal.aborted,'SCOPE_CHANGED')
    return result
  }finally{signal.removeEventListener('abort',stop)}
}
function exactReceipt(reply,expected){
  return !!reply&&Object.getPrototypeOf(reply)===Object.prototype&&
    Reflect.ownKeys(reply).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>{
      const d=Object.getOwnPropertyDescriptor(reply,k)
      return d?.enumerable===true&&d.value===v
    })
}
// A cursor can only be seeded after the same provider, identity and idle
// checks used immediately before a real inference. Never retain a snapshot.
const seeds=new WeakMap()
function inspector({io,cwd,selectModel,witnessed}){
  async function inspect(slot,guard,signal,prior=slot.point,completed=false){
    guard()
    // Saving the BAT menu during inference changes the next turn only.
    // Validate this turn's final provenance with its original frozen choice.
    const wanted=completed?slot.choice:selectModel?
      await cancellable(signal,()=>selectModel(slot.id,signal)):profile
    guard()
    const {result}=await cancellable(signal,()=>io.call('session.projections',{sessionId:slot.id},signal))
    guard()
    const model=result?.value?.values?.modelSelection
    const choice=completed?wanted:pinModel(wanted,model?.next)
    let last=completed?choice:slot.last
    const next=projection=>matchesModel(projection?.next,choice)
    check(result?.ok===true&&next(model),'MODEL_MISMATCH')
    const state=await cancellable(signal,()=>io.read(slot.id,signal))
    const intervening=!completed&&witnessed&&prior&&state?.turn>prior.turn
    const baseline=!completed&&(!slot.last&&(!prior||prior.turn===state?.turn)||
      intervening&&state.ended===null||state?.turn===slot.closedTurn&&slot.closedTurn!==undefined)
    const resumedWait=slot.interruptedTurn!==undefined&&slot.interruptedTurn===state?.turn
    const manual=!!slot.recoveryKey||slot.skippedTurn!==undefined&&slot.skippedTurn===state?.turn
    requireIdle(state,slot.id,cwd,baseline?choice:null,slot.boot===true||resumedWait,manual)
    guard()
    const projections=state.modelSelection===undefined?[model]:[model,state.modelSelection]
    check(projections.every(next),'MODEL_MISMATCH')
    const validLast=()=>!last||projections.every(p=>matchesModel(p.lastUsed,last))
    if(prior){
      const selected=selectModel&&!completed?choice:null
      // Never relax the validation of a supervised response. Only the
      // trusted native turn observer may attest intervening Basic work.
      if(intervening){
        const rows=suffix(prior,state)
        const proof=witnessed(slot.id,prior,state,rows)
        check(proof&&proof.turn===state.turn&&proof.seq<=state.seq,'SESSION_CHANGED')
        unchanged(proof,state,selected)
        // A native turn can use a different model. Match the final assistant
        // source to both host projections. Never use it as the NEXT choice.
        const start=rows.findLast(r=>r.type==='turn/start')
        const answer=rows.findLast(r=>r.type==='assistant/message')
        const source=answer?.data?.message?.source
        check(start&&start.seq<answer?.seq&&answer.seq<proof.seq&&
          (answer.data.turn===undefined||answer.data.turn===state.turn)&&source,'MODEL_SOURCE')
        last=pinModel({...source,reasoningEffort:source.reasoningEffort??''},model.lastUsed)
        check(last&&validLast(),'MODEL_MISMATCH')
        proof.accept()
        slot.last=last
        delete slot.role
      }else unchanged(prior,state,selected)
    }
    check(validLast(),'MODEL_MISMATCH')
    slot.choice=choice
    if(completed)slot.last=choice
    slot.closedTurn=state.ended===null?state.turn:undefined
    const terminal=state.ended===null&&state.rows.findLast(r=>r.type==='turn/end')?.data?.reason
    if(slot.recoveryKey)slot.history=recoveryContext(state.rows,slot.recoveryKey)
    slot.skippedTurn=manual&&terminal?.kind==='error'?state.turn:undefined
    slot.interruptedTurn=(terminal?.kind==='interrupted'||modelTransport(terminal)||slot.skippedTurn!==undefined)
      ?state.turn:undefined
    slot.point=point(state)
    return Object.freeze({id:slot.id,cwd,...slot.point,ended:state.ended,running:false,queue:0})
  }
  return inspect
}
export function desktopPreflight(options){
  const inspect=inspector(options),pending=new Map(),settling=new Map()
  const seed=Object.freeze({})
  seeds.set(seed,pending)
  return {seed,async check(id,signal,recoveryKey,onIdle){
    const slot={id,boot:true,recoveryKey}
    const previous=settling.get(id)
    settling.delete(id)
    const guard=()=>check(!signal.aborted,'SCOPE_CHANGED')
    // Don't switch models or read a large log while a native turn is live.
    guard()
    if(await options.io.isRunning?.(id,signal))throw pendingDesktop()
    await inspect(slot,guard,signal)
    guard()
    // Give Desktop a chance to start its own auto-resume. Two consecutive
    // idle observations must agree on the interrupted wait or transport failure's cursor.
    if(slot.interruptedTurn&&(previous?.turn!==slot.point.turn||previous?.seq!==slot.point.seq)){
      settling.set(id,slot.point)
      throw pendingDesktop()
    }
    // A running, queued, or still settling turn cannot retire a native wake.
    onIdle?.(slot.point.turn)
    pending.set(id,{choice:slot.choice,point:slot.point,interruptedTurn:slot.interruptedTurn,skippedTurn:slot.skippedTurn})
    if(recoveryKey)return {history:slot.history,skipped:slot.skippedTurn!==undefined}
  }}
}

export async function openDesktopModel({enabled,io,ids,cwd,synthetic=false,current,confirmScope,confirmIsolation,
  prepare,onEvent,observe,onPoint,onVerified,selectModel,paused,register,seed,witnessed,crossRead}={}){
  check(enabled===true,'DESKTOP_DISABLED')
  // Residents use a bridge-owned scope. Only an explicit, independent
  // provider experiment uses the old proof contract. Never mix the receipts.
  const bridgeScope=typeof confirmScope==='function'&&confirmIsolation===undefined
  const external=typeof confirmIsolation==='function'&&confirmScope===undefined
  check(typeof synthetic==='boolean'&&(synthetic||(bridgeScope||external)&&typeof current==='function'),
    'ISOLATION_REQUIRED')
  const confirm=bridgeScope?confirmScope:confirmIsolation
  function confirmed(reply,request){
    const field=bridgeScope?(request.action==='ask'?'authorized':'retired'):'isolated'
    return exactReceipt(reply,{...request,[field]:true})
  }
  check(Array.isArray(ids)&&ids.length>0&&new Set(ids.map(assertSid)).size===ids.length&&
    typeof cwd==='string'&&isAbsolute(cwd)&&[io?.read,io?.call,io?.wait].every(fn=>typeof fn==='function')&&
    [current,prepare,onEvent,observe,onPoint,onVerified,selectModel,paused,register,witnessed].every(fn=>fn===undefined||typeof fn==='function'),'BAD_DESKTOP')
  const slots=new Map(ids.map((id,i)=>['S'+(i+1),{id,pending:0,tail:Promise.resolve(),
    stats:{accepted:0,verified:0,rejected:0,uncertain:0,blocked:false}}]))
  const faults=openFaultLedger({sessions:ids})
  const receiver=openMaterialReceiver(),contexts=new Map()
  const inspect=inspector({io,cwd,selectModel,witnessed})
  const ready=seeds.get(seed)
  function initialize(slot){
    const data=ready?.get(slot.id)
    check(data?.point&&data.choice,'NOT_IDLE')
    ready.delete(slot.id)
    Object.assign(slot,data)
  }
  try{
    for(const slot of slots.values()){
      if(paused?.(slot.id))continue
      if(ready)initialize(slot)
      else await inspect(slot,()=>{})
    }
  }catch(e){throw safeError(e)}
  register?.(({index,previous,next,operatorRecovery})=>{
    const seat='S'+(index+1),old=slots.get(seat)
    check(old.id===previous&&!old.pending&&(!old.stats.blocked||operatorRecovery===true&&next===previous),'SCOPE_CHANGED')
    const slot={id:next,pending:0,tail:Promise.resolve(),
      stats:{accepted:0,verified:0,rejected:0,uncertain:0,blocked:false}}
    initialize(slot)
    return ()=>{
      if(next!==previous)faults.replace(previous,next)
      else if(operatorRecovery===true)faults.resolve(previous,{operator:true,evidence:{verified:true}})
      slots.set(seat,slot)
    }
  })

  function bind(packet,{contextId,seat,signal,recheck}){
    const {target,kind}=packet,slot=slots.get(seat)
    check(slot&&slots.has(target)&&['private','group'].includes(kind)&&typeof contextId==='string'&&
      !!contextId&&signal instanceof AbortSignal&&!signal.aborted,'BAD_SCOPE')
    const scope=Object.freeze({contextId,seat,target,kind})
    const prior=contexts.get(contextId)
    let context=prior
    if(!context){
      check(![...contexts.values()].some(c=>c.scope.target===target),'BAD_SCOPE')
      context={scope,stop:new AbortController()}
      contexts.set(contextId,context)
    }
    check(Object.entries(scope).every(([k,v])=>context.scope[k]===v),'BAD_SCOPE')
    const lifetime=AbortSignal.any([signal,context.stop.signal])
    function requireGrant(){
      check(slots.get(seat)===slot&&!paused?.(slot.id)&&!slot.stats.blocked&&!lifetime.aborted&&contexts.get(contextId)===context,'SCOPE_CHANGED')
      const allowed=current?current(scope):seat===target
      if(allowed?.then)Promise.resolve(allowed).catch(()=>{})
      check(allowed===true&&!slot.stats.blocked&&!lifetime.aborted&&contexts.get(contextId)===context,'SCOPE_CHANGED')
    }
    function guard(full=false){
      requireGrant()
      if(full&&recheck!==undefined){
        const value=recheck()
        if(value?.then)Promise.resolve(value).catch(()=>{})
        check(value===undefined&&!lifetime.aborted,'SCOPE_CHANGED')
        // Resident policy hooks may synchronously revoke the desktop grant.
        requireGrant()
      }
    }
    try{guard()}catch(e){if(!prior)contexts.delete(contextId);throw e}
    return {scope,slot,context,guard,signal:lifetime}
  }
  function exchange(frame,meta){
    try{
      const {guard,context}=bind(frame,meta)
      const receipt=receiver.receive(frame,meta)
      if(receipt.accepted)context.cached=true
      guard()
      return receipt
    }catch{return {accepted:false}}
  }
  async function turn(packet,{scope,slot,guard,signal},workId){
    const {seat,target,contextId}=scope,sessionId=slot.id
    const event=(name,code)=>{slot.stats[name]++;notice(onEvent,{event:name,seat,target,...(code?{code}:{})})}
    let attempted=false,accepted=false,delta
    try{
      guard()
      if(!synthetic){
        const request=Object.freeze({...scope,sessionId,action:'ask',challenge:randomUUID()})
        const proof=await cancellable(signal,()=>confirm(request,{signal}))
        guard()
        check(confirmed(proof,request),bridgeScope?'SCOPE_CHANGED':'ISOLATION_REQUIRED')
      }
      const base=await inspect(slot,guard,signal)
      guard()
      const role=sha256(JSON.stringify([contextId,packet.style]))
      const trial='D52-'+randomBytes(16).toString('hex')
      delta=crossRead?.(target)
      const {prompt,metrics}=compose(packet,{sessionId,trial,seat,synthetic,sameRole:role===slot.role?.digest,prepare,crossRead:delta?.items})
      const request={sessionId,mode:'steer',requestId:randomUUID(),content:[{type:'text',text:prompt}]}
      guard()
      notice(observe,metrics)
      guard(true)
      attempted=true
      const response=await cancellable(signal,()=>io.call('session.prompt',request,signal))
      guard()
      const result=response?.result,value=result?.value
      check(result?.ok===true&&typeof value?.accepted==='boolean'&&
        [response,result,value].every(r=>!r.error&&!r.reason&&!r.uncertain)&&!value.queued&&
        (value.mode===undefined||value.mode==='steer')&&(value.sessionId===undefined||value.sessionId===sessionId)&&
        (value.requestId===undefined||value.requestId===request.requestId),'UNCERTAIN_STEER')
      if(!value.accepted){
        // Only an unambiguous refusal is retryable. A quota, transport error,
        // interruption or other diagnostic is never evidence of non-delivery.
        // The project client already checked rpcId against the outgoing RPC.
        const rpcId=response.rpcId
        const envelope=exactReceipt(response,{result})||
          uuid(rpcId)&&
            exactReceipt(response,{rpcId,result})
        check(envelope&&exactReceipt(result,{ok:true,value})&&
          exactReceipt(value,{accepted:false}),'UNCERTAIN_STEER')
        event('rejected')
        return refused
      }
      event('accepted')
      accepted=true
      delta?.commit()
      guard()
      const failed=()=>{try{guard();return false}catch{return true}}
      const after=await cancellable(signal,()=>io.wait(sessionId,base,failed,signal))
      guard()
      const answer=validate(base,after,prompt,trial,packet,response.rpcId,slot.choice)
      await inspect(slot,guard,signal,after,true)
      guard(true)
      onVerified?.(sessionId,after.turn)
      if(onPoint&&workId&&seat===target){
        const rows=suffix(base,after)
        onPoint({seat,workId,id:sessionId,turn:after.turn,rows})
        guard(true)
      }
      slot.role={contextId,digest:role}
      event('verified')
      guard(true)
      return answer
    }catch(e){
      if(attempted){
        slot.stats.blocked=true
        const fault=faults.record({sessionId,error:e,attempted,accepted})
        event('uncertain',fault.code)
      }
      throw safeError(e)
    }finally{if(!accepted)delta?.release()}
  }
  async function ask(input,meta){
    let result
    try{
      const route=bind(input,meta),{slot,context}=route
      check(!context.cached||meta.proof,'MATERIAL_MISMATCH')
      const packet=checkedPacket(meta.proof?receiver.take(input,meta):input,
        meta.proof?undefined:meta.previousNo,meta.trustedStyle===true)
      // The resident already serializes work. Keep the boundary safe for an
      // injected client too. A queued request must still pass all live checks.
      slot.pending++
      const job=slot.tail.then(()=>turn(packet,route,meta.workId))
      slot.tail=job.catch(()=>{})
      try{result=await job}finally{slot.pending--}
    }catch(e){throw safeError(e)}
    if(result===refused)throw new ModelNotAccepted('STEER_REFUSED')
    return result
  }
  async function forget({contextId,challenge},{signal,origin}){
    if(typeof contextId!=='string'||!contextId||typeof challenge!=='string'||!challenge||
      !(signal instanceof AbortSignal)||signal.aborted)return null
    const context=contexts.get(contextId)
    let scope=context?.scope
    if(!synthetic&&bridgeScope){
      // On cold starts there may be no in-memory view to compare with the
      // registry. Bind the lookup to the original actor and target in the
      // consumer ledger. A bare contextId cannot authorize a retirement.
      if(origin!==undefined){
        const {seat,target,kind}=origin??{}
        if(!exactReceipt(origin,{seat,target,kind})||!slots.has(seat)||!slots.has(target)||
          !['group','private'].includes(kind)||scope&&!exactReceipt(scope,{contextId,seat,target,kind}))return null
        scope={contextId,seat,target,kind}
      }
      if(!scope)return null
    }
    context?.stop.abort()
    const slot=slots.get(scope?.seat)
    if(slot?.role?.contextId===contextId)delete slot.role
    const local=receiver.forget({contextId,challenge},{signal})
    if(!local)return null
    // Reconcile even a cold-start context against its original binding.
    // This adapter does not send any history operation to DSH.
    if(!synthetic){
      const request=Object.freeze({...(slot?{...scope,sessionId:slot.id}:{}),contextId,challenge,action:'forget'})
      try{
        const proof=await cancellable(signal,()=>confirm(request,{signal}))
        if(!confirmed(proof,request))return null
      }catch{return null}
    }
    if(signal.aborted||contexts.get(contextId)!==context)return null
    contexts.delete(contextId)
    return {...local,isolated:!synthetic&&external}
  }
  async function verify(){
    const guard=()=>check([...slots.values()].every(s=>!s.pending&&!s.stats.blocked),'DESKTOP_UNVERIFIED')
    try{
      for(const slot of slots.values())if(!paused?.(slot.id))await inspect(slot,guard)
      guard()
      return true
    }catch(e){throw safeError(e)}
  }
  const stats=()=>({synthetic,localContexts:contexts.size,
    seats:Object.fromEntries([...slots].map(([seat,slot])=>[seat,{...slot.stats}]))})
  return Object.freeze({ask,exchange,forget,verify,verifyStartup:()=>ready?true:verify(),stats,faults,needsLiveGuard:true,tracksWork:!!onPoint})
}
