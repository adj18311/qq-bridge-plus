import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { unsafeConversationText } from '../policy.mjs'
import { continuesDisclosure,published } from '../group-review.mjs'

const historyLimit=32 // openDisclosure accepts at most this many previous replies.
const returnHint='\n【自主归还】接管期间，你可以根据接管目的、聊天进展和自身意愿，自主决定是否继续接管。当接管目的已经完成、话题自然结束、对方不再需要你参与，或者你认为没有必要继续停留时，可以主动调用 qq_takeover 解除接管，无需等待管理员提醒。若管理员明确要求持续接管，则遵循该要求。归还时用自己的 key 和令牌，target_key 填要归还的目标，传 release=true。以工具返回成功为准。'
const ownerSendHint='仅当本轮 QQ 管理员私聊明确要求向你直接接管的群发言时，才可在标记已读前用群的 key 和自己的令牌调用 qq_send_message。无须等该群先发消息。仅发送，不切换来信来源。群 key 的 purpose="reply" 只检查静默状态。等群友回复请用自己的 key 普通等待，引用回复请等收到该群来信。目标不明确时先问清。只有本次工具确认成功的消息才算已发送，不得转述私聊隐私。'

// Basic is the only consumer of these socialV2 messages. The resident still
// owns the control graph, history restore, grants and memory checkpoints.
// A Desktop seat keeps its own credential and one dispatch. The only extra
// destination is a request-local, send-only grant for a directly held group.
export function openBasicRoutes({host,keys,transfers,service,ready,directed,local,review,log,confirm,adminPrivate}) {
  const native=service.native
  const dispatches=new Map(),waiting=new Map(),wakes=new Map(),last=new Map()
  const requests=new AsyncLocalStorage()
  const run=fn=>requests.run({},fn)
  // Chains remain direct. When the home chat is itself taken, its Desktop
  // can still serve its own targets. Only the new controller sees home input.
  const controls=home=>!!home&&keys.includes(home)&&
    [...transfers.values()].includes(host.owner(home))
  const managed=key=>transfers.has(key)||controls(key)
  const homeOf=key=>transfers.has(key)?keys.find(k=>host.owner(k)===transfers.get(key)):key
  const attached=(home,key)=>controls(home)&&(key===home?!transfers.has(home):transfers.get(key)===host.owner(home))
  const active=home=>dispatches.has(home)||waiting.has(home)
  const busy=key=>{
    const home=homeOf(key)
    return !waiting.has(home)&&dispatches.get(home)?.key===key
  }
  const rank=(home,key)=>key===home?0:1
  const faults=new Set()
  function status(home,key) {
    try{
      const eligible=()=>attached(home,key)&&!local(home)&&ready(home)&&(key===home||ready(key))
      if(!eligible())return
      let s
      try{s=host.status(key)}catch(error){
        // A single store lock collision can hide a live dispatch. Re-read only
        // the status, with fresh eligibility checks. Never retry a send or
        // accept cached ownership, a corrupt checkpoint or a persistent lock.
        const transient=error?.message==='MEMORY_BUSY'||['MEMORY_BUSY','EPERM','EACCES','EBUSY'].includes(error?.code)
        if(!transient||!eligible()||!native.valid(home,key))throw error
        s=host.status(key)
      }
      faults.delete(key)
      if(s.actor===host.owner(home)&&s.ready&&!s.frozen&&!s.busy&&!s.queued&&!s.inbound?.held&&
         s.inbound?.phase!=='UNRECORDED')return s
    }catch{
      if(!faults.has(key))log({session:key,type:'processor',result:'failed',reason:'UNAVAILABLE'})
      faults.add(key)
    }
  }
  // A routed timer uses the target's own wake rules, never the home group's
  // proactive triggers. The wake itself still rechecks context and permission.
  function canArm(key) {
    const home=homeOf(key)
    try{return transfers.has(key)&&attached(home,key)&&native.valid(home,key)&&!!status(home,key)}
    catch{return false}
  }
  function select(home,key,source=null) {
    const s=status(home,key)
    if(!s)return
    const route={home,key,actor:s.actor,epoch:s.epoch,id:randomUUID(),target:host.owner(key)+':'+key}
    route.processing=()=>!waiting.has(home)&&!route.opening&&route.current()
    route.current=()=>{
      if(dispatches.get(home)!==(source??route)||!native.valid(home,key))return false
      const v=status(home,key)
      return !!v&&v.actor===route.actor&&v.epoch===route.epoch&&route.target===host.owner(key)+':'+key
    }
    let proof
    route.confirm=async()=>{
      if(!route.current())return false
      try{
        proof??=confirm({key,actor:route.actor,epoch:route.epoch,signal:AbortSignal.timeout(5000)})
        return await proof===true&&route.current()
      }catch{return false}
    }
    if(!source)dispatches.set(home,route)
    return route
  }
  function candidates(home) {
    const targets=[...transfers].filter(([,who])=>who===host.owner(home)).map(([k])=>k)
    const i=targets.indexOf(last.get(home))+1
    return [...(transfers.has(home)?[]:[home]),...targets.slice(i),...targets.slice(0,i)]
  }
  function unread(home,key) {
    const rows=service.unread(key)
    const unseen=rows.filter(m=>!m.isSelf&&!service.seen(key,m.seq))
    if(key===home&&!unseen.some(m=>directed(key,m)))return []
    return unseen
  }
  function changed(key) {
    for(const [home,r] of dispatches)if(r.key===key||!attached(home,r.key))dispatches.delete(home)
    wakes.delete(key)
    if(!transfers.has(key))return
    const home=homeOf(key)
    if(!home||!controls(home))return
    // If the request was made mid-reply, finish that reply with its original
    // permissions. Merely opening Desktop doesn't create an incoming QQ turn.
    if(!transfers.has(home)&&!active(home)&&service.busy(home)&&service.unread(home).some(m=>service.seen(home,m.seq)))select(home,home)
    for(const k of [home,key]){
      const rows=unread(home,k)
      if(rows.length)postpone(k,'接管时已有来信',{seq:rows.at(-1).seq},1)
    }
  }
  function reset(key){
    waiting.delete(key)
    for(const [home,r] of dispatches)if(home===key||r.key===key)dispatches.delete(home)
    last.delete(key)
    faults.delete(key)
    wakes.delete(key)
  }
  function end(home) {
    dispatches.delete(home)
    waiting.delete(home)
  }
  function postpone(key,reason,opts={},priority=0) {
    const home=homeOf(key)
    if(!attached(home,key))return
    const rows=unread(home,key)
    if(!rows.length&&(key===home||!['timeout','replyCheck','proactiveCheck','bootstrap'].includes(reason)))return
    const prior=wakes.get(key)
    if(!prior||priority>=prior.priority){
      const now=Date.now()
      const due=rows.length?Math.min(now,rows[0].time||now)+native.batchDelay(key,reason):now
      wakes.set(key,{key,reason,priority,seq:opts.seq??rows.at(-1)?.seq,
        ownerLetter:opts.ownerLetter===true,due:Math.min(prior?.due??due,due)})
    }
  }
  function restoreWake(home){
    if(managed(home))return
    const wake=wakes.get(home)
    wakes.delete(home)
    last.delete(home)
    if(!wake)return
    const rows=unread(home,home)
    if(!rows.length)return
    const seq=rows.some(m=>m.seq===wake.seq)?wake.seq:rows.at(-1).seq
    return {reason:wake.reason,seq,ownerLetter:wake.ownerLetter}
  }
  function pump(){
    if(!wakes.size)return
    for(const home of new Set([...wakes.keys()].map(homeOf))){
      if(!controls(home)||waiting.has(home)||service.working(home)||native.waiting(home))continue
      const previous=dispatches.get(home)
      if(previous?.opening)continue
      for(const key of candidates(home)){
        const wake=wakes.get(key)
        if(!wake)continue
        if(wake.seq!=null&&!unread(home,key).length){wakes.delete(key);continue}
        if(Date.now()<wake.due){
          if(key===home&&!wake.retry)break
          continue
        }
        if(!native.valid(home,key))continue
        const route=select(home,key)
        if(!route)continue
        wakes.delete(key)
        route.opening=true
        route.confirm().then(ok=>ok&&native.wake(route,wake)).then(delivered=>{
          if(delivered===true){if(key!==home)last.set(home,key);return}
          if(dispatches.get(home)===route)dispatches.delete(home)
          if(delivered===false&&attached(home,key)&&!wakes.has(key))
            wakes.set(key,{...wake,retry:true,due:Date.now()+1000})
        }).catch(()=>{
          if(dispatches.get(home)===route)dispatches.delete(home)
          log({session:key,type:'processor',result:'failed',reason:'UNAVAILABLE'})
        }).finally(()=>{route.opening=false})
        break
      }
    }
  }
  function authorize(home,path,token) {
    const req=requests.getStore()
    if(!req||!controls(home)||local(home)||!native.valid(home,home))return
    const isWait=path==='/api/socialV2/wait'
    const route=dispatches.get(home)
    if(route?.opening||!isWait&&!route?.processing())return
    const valid=()=>controls(home)&&!local(home)&&native.valid(home,home)&&native.token(home,token)&&
      (isWait||dispatches.get(home)===route&&!waiting.has(home)&&route.current())
    const matches=(key,value)=>value===token&&valid()&&
      (isWait&&key===home||route?.key===key&&route.current())
    // Bind a single send or a timing-only check. Never grant general read,
    // acknowledgment or memory access to the group from a private dispatch.
    const bindGroup=(key,grant)=>{
      if(req.access.outbound||req.access.observation||!home.startsWith('private:')||route?.key!==home||
        !key.startsWith('group:')||!valid()||!route.processing())return false
      const target=select(home,key,route)
      if(!target?.current())return false
      const permitted=grant()
      if(typeof permitted!=='function'||!permitted())return false
      if(isWait){
        const current=()=>valid()&&route.processing()&&target.processing()&&permitted()
        req.access.observation={current,confirm:async()=>current()&&await route.confirm()&&await target.confirm()&&current()}
      }else req.access.outbound={route:target,permitted}
      return true
    }
    req.access={home,valid,matches,route,bindGroup}
    return req.access
  }
  function sendGuard(key) {
    const access=requests.getStore()?.access
    if(!access)return
    const extra=access.outbound
    const route=extra?.route??access.route
    return ()=>route?.key===key&&access.valid()&&route.processing()&&(!extra||extra.permitted())&&
      (!access.adminReply||adminPrivate?.(key)===true)
  }
  async function approve(key,messages) {
    const access=requests.getStore()?.access
    const current=sendGuard(key)
    const extra=access?.outbound
    const route=extra?.route??access?.route
    if(!current?.()||!await access.route.confirm()||extra&&!await route.confirm()||!current())
      throw Object.assign(Error('[SM_ROUTE_CHANGED] 当前接管来源已变化或无法确认，本次未发送。请重新等待来信。'),{statusCode:403})
    // Invalidate an in-flight reply if the private administrator is reassigned.
    access.adminReply=!extra&&route.home===key&&adminPrivate?.(key)===true
    // The disclosure reviewer accepts at most 32 earlier messages. Each part
    // sees the same rolling history as if the batch were sent one at a time.
    const previous=native.previous(key).slice(-historyLimit)
    // A directed group message is an original reply. Check it against the
    // destination's own trail. Never supply private inbox text as context.
    const trail={}
    if(extra)for(const text of previous)published(trail,text)
    const unsafeBatch=extra&&unsafeConversationText(messages.join('\n'))
    const question=service.unread(key).filter(m=>service.seen(key,m.seq))
      .map(m=>m.plain??m.text??'').join('\n')
    for(const text of messages){
      const {actor,epoch,id:workId,target}=route
      const draft={actor,epoch,workId,target,source:target,delegate:false,type:'text',text}
      const unsafe=extra&&(unsafeBatch||unsafeConversationText(text)||continuesDisclosure(trail.groupReview,text,[text],unsafeConversationText))
      if(unsafe||typeof review!=='function'||!service.review(text,previous,true)||!review(key,draft,previous,messages,question))
        throw Object.assign(Error('[SM_REVIEW_BLOCKED] 消息未通过发送审核，本批未发送。请勿换用其他工具重复提交。'),{statusCode:403})
      if(extra)published(trail,text)
      if(previous.length===historyLimit)previous.shift()
      previous.push(text)
    }
  }

  // Entering a regular messages wait is a handling boundary. A short reply
  // wait never switches chats, commits a round or satisfies a sleep window.
  async function wait(home,request) {
    const {start,timeoutMs,minNew,sleep,quietFor}=request
    if(waiting.has(home)||!controls(home)||local(home))return
    const previous=dispatches.get(home)
    const anchor=previous?.key??home
    // A terminal frame can free this seat while the old HTTP poll is
    // still asleep. Its finally block must never erase its successor.
    const ticket=Symbol()
    waiting.set(home,ticket)
    const aborted=()=>waiting.get(home)!==ticket||request.aborted()
    try {
      if(previous?.current())native.settle(anchor)
      if(previous&&anchor!==home)host.basicBoundary(anchor)
      host.contextAvailable(home)
      for(const key of candidates(home))if(key!==home)host.contextAvailable(key)
      let chosen
      const rejected=new Set()
      const deadline=start+timeoutMs
      while(!aborted()&&controls(home)&&native.valid(home,home)&&!local(home)){
        const now=Date.now()
        // Read only in-memory Basic buffers while idle. Re-check disk state
        // at selection and delivery, not for every idle seat on every poll.
        const choices=candidates(home)
        if(chosen&&!attached(home,chosen.key))chosen=null
        for(const key of choices){
          if(chosen&&rank(home,key)>=rank(home,chosen.key))break
          if(rejected.has(key))continue
          const rows=unread(home,key)
          if(!rows.length||!native.valid(home,key)||!status(home,key))continue
          chosen={key,...quietFor(key)}
          break
        }
        if(chosen){
          const {key,quietMs,capMs}=chosen
          const rows=unread(home,key)
          if(!rows.length){chosen=null;continue}
          const first=Math.min(now,rows[0].time||now),latest=Math.min(now,rows.at(-1).time||now)
          const limit=capMs?first+capMs:deadline+quietMs+5000
          const quiet=now-latest>=quietMs
          const enough=rows.length>=minNew
          if(enough&&quiet||now>=limit||!capMs&&!enough&&now>=deadline){
            const route=select(home,key)
            if(!route||!await route.confirm()||aborted()){
              // Selection alone is not a grant. A failed/cancelled attempt
              // cannot make this chat readable by a subsequent tool call.
              if(route&&dispatches.get(home)===route)dispatches.delete(home)
              if(aborted())return
              rejected.add(key)
              chosen=null
              continue
            }
            if(key!==home)last.set(home,key)
            wakes.delete(key)
            native.cancel(key)
            return {key,route,rows,quietMs,lastNewAt:latest,limitReached:!!capMs&&now>=limit&&!quiet}
          }
        }else if(now>=deadline){
          if(previous&&!previous.current())return
          if(!previous&&transfers.has(home))return {idle:true}
          return {key:anchor,route:previous,rows:[],...quietFor(anchor)}
        }
        await sleep(Math.min(100,Math.max(1,deadline-now>0?deadline-now:100)))
      }
    }finally{if(waiting.get(home)===ticket)waiting.delete(home)}
  }
  return Object.freeze({managed,controls,taken:key=>transfers.has(key),canArm,active,busy,changed,reset,end,postpone,restoreWake,pump,run,authorize,
    ownerSendHint,returnHint,sendGuard,approve,wait,routeFor:key=>dispatches.get(homeOf(key))?.key===key?dispatches.get(homeOf(key)):undefined})
}
