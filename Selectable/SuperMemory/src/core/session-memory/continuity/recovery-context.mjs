// Read only the bound Desktop snapshot. Project visible exchanges, never
// prompts, assistant reasoning, raw tool arguments, credentials or other chats.
const text=blocks=>Array.isArray(blocks)?blocks.filter(b=>b?.type==='text'&&typeof b.text==='string')
  .map(b=>b.text).join('\n').trim():''
const message=s=>typeof s==='string'&&s.trim()?s.trim().slice(0,2000):''
function decode(value){
  try{return typeof value==='string'?JSON.parse(value):value}catch{return null}
}
function exchange(body,turn,key){
  const input=[],sent=[],seen=new Set(),calls=new Map()
  let user='',answer='',usesTools=false
  for(const {type,data} of body){
    if(!data||data.turn!=null&&data.turn!==turn)continue
    if(type==='user/message'&&data.source?.kind==='user')user=text(data.content)
    if(type==='assistant/message')answer=text(data.message?.content)
    if(type==='tool/call'){
      usesTools=true
      if(data.callId&&data.name?.startsWith('mcp__snowluma__qq_'))
        calls.set(data.callId,{name:data.name.slice('mcp__snowluma__'.length),args:decode(data.arguments)})
    }
    if(type!=='tool/result')continue
    const m=data.message,call=calls.get(m?.toolCallId)
    if(!call||m.isError!==false||data.error)continue
    calls.delete(m.toolCallId)
    const r=decode(text(m.content))
    if(r?.ok!==true||r.key!==key)continue
    if(['qq_wait_for_messages','qq_get_unread_messages'].includes(call.name)){
      const rows=call.name==='qq_wait_for_messages'?r.newMessages:r.messages
      if(!Array.isArray(rows))continue
      for(const item of rows){
        if(item?.isSelf||!item)continue
        const value=message(item.plain??item.text),id=item.messageId??item.seq
        if(!value||id==null||seen.has(id))continue
        seen.add(id)
        input.push(value)
      }
    }else if(['qq_send_message','qq_reply','qq_send_private_message','qq_send_group_message'].includes(call.name)&&
             call.args?.key===key&&r.sent>0&&r.failed===0){
      const list=call.args.messages??[call.args.message??call.args.text]
      if(Array.isArray(list)&&list.length===r.sent)sent.push(...list.map(message).filter(Boolean))
    }
  }
  // Local Desktop conversation has no QQ envelope. Never project a Basic
  // wake, a supervised generation packet or an earlier injected context.
  if(!usesTools&&user&&answer&&user.length<=4000&&
    !/【当前时间】|【SuperMemory】|<system-reminder>|为当前目标拟写|session_id|(?:token|令牌|密钥)\s*[:：=]/iu.test(user)){
    input.push(message(user))
    sent.push(message(answer))
  }
  if(!input.length&&!sent.length)return
  return {input:input.slice(-8),sent:sent.slice(-8)}
}
export function recoveryContext(rows,key){
  const history=[]
  let end=-1
  for(let i=rows.length-1;i>=0&&history.length<2;i--){
    const row=rows[i]
    if(row.type==='turn/end')end=row.data?.reason?.kind==='completed'?i:-1
    if(row.type!=='turn/start'||end<0)continue
    const turn=row.data?.turn
    if(Number.isSafeInteger(turn)&&turn===rows[end].data?.turn&&
       rows[end].seq-row.seq===end-i){
      const prior=exchange(rows.slice(i+1,end),turn,key)
      if(prior)history.unshift(prior)
    }
    end=-1
  }
  return history
}
