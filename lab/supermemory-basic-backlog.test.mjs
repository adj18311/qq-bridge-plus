import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { openDesktopAssistant } from '../Selectable/SuperMemory/src/core/session-memory/continuity/start.mjs'
import { openStore } from '../Selectable/SuperMemory/src/core/session-memory/store.mjs'
import { openInbox } from '../Selectable/SuperMemory/src/core/session-memory/adapter.mjs'
import { pendingBasicBacklog, stageBasicBacklog } from '../shared/core/supermemory-basic-backlog.mjs'
import { createResidentPlan } from '../Selectable/SuperMemory/src/core/session-memory/resident/launch.mjs'

const keys=['private:900001','group:900002','group:900003']
const [owner,chat,other]=keys
const sid=n=>'session-00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const cwd=fileURLToPath(new URL('../',import.meta.url))
const profile={provider:'deepseek-account',model:'deepseek-flash',reasoningEffort:'low'}
async function until(predicate){
  const end=Date.now()+12000
  while(!predicate()){
    assert(Date.now()<end,'the seat did not enter the expected state')
    await delay(25)
  }
}
function fixture(t){
  const root=mkdtempSync(join(cwd,'.sm-recovery-test-'))
  const sent=[],faults=[],sessions=new Map(keys.map((k,i)=>[k,sid(i+1)]))
  const tokens=new Map(keys.map(k=>[k,'test-'+k]))
  const config={enabled:true,project:root,previous:{},startupGraceMs:40}
  const options={enabled:true,keys,root,botQQ:'998877',allow:()=>true,superMemory:config,
    policy:{revision:'test',project:()=>null,maySend:()=>true},
    consume:page=>({consumed:true,token:page.token}),
    discard:({signal,...rest})=>({cleared:true,...rest})}
  const bridge={source:new EventEmitter(),ownerQQ:'900001',prepare:async()=>true,
    allowed:k=>sessions.has(k),ensure:async k=>sessions.get(k),session:k=>sessions.get(k),
    active:()=>true,toolEnabled:()=>true,authenticate:(k,token)=>tokens.get(k)===token,
    onFault:e=>faults.push(e),async send(draft,allowed){
      if(!allowed())return {status:'failed'}
      sent.push(draft)
      return {status:'sent',name:'assistant',at:Date.now(),messageId:String(500+sent.length)}
    }}
  let runtime
  t.after(async()=>{
    runtime?.close()
    await runtime?.drain()
    rmSync(root,{recursive:true,force:true,maxRetries:3})
  })
  async function open(plan){
    runtime=await plan.openResident(bridge,k=>tokens.get(k))
    await until(()=>keys.every(k=>runtime.superMemory.status(k).ready||runtime.superMemory.status(k).paused&&
      runtime.superMemory.status(k).paused!=='INITIALIZING'))
    return runtime
  }
  const capture=(k,number)=>runtime.capture(k,'visitor','message '+number,number,k===owner?'900001':'4100')
  const inbox=(k=chat)=>{
    const [kind,qq]=k.split(':')
    return openInbox(openStore(join(root,'SuperMemory'),{sid:sessions.get(k),kind,qq},
      {superBot:options.botQQ,existingOnly:true}))
  }
  return {root,options,config,bridge,open,sent,faults,sessions,tokens,capture,inbox}
}
function desktop(f){
  const state=new Map([...f.sessions.values()].map(id=>[id,{turn:1,rows:[
    {seq:1,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}
  ]}]))
  let fail=true,submitted=0
  const project=s=>({turnOutline:[{turn:s.turn,response:true}],modelSelection:{next:profile,lastUsed:profile}})
  const ok=value=>({result:{ok:true,value}})
  const api={
    async callUnary(method,payload){
      if(method==='session.list')return ok({items:[...state.keys()].map(sessionId=>({sessionId,cwd,running:false,formatStatus:'current'}))})
      const s=state.get(payload.sessionId)
      if(method==='session.projections')return ok({values:project(s)})
      assert.equal(method,'session.prompt')
      const text=payload.content[0].text
      const fields=JSON.parse(text.split('\n').at(-1))
      const turn=++s.turn
      const add=(type,data)=>s.rows.push({seq:s.rows.length+1,type,data})
      add('turn/start',{turn})
      add('user/message',{source:{kind:'user'},content:payload.content})
      add('assistant/message',{turn,message:{source:profile,content:[{type:'text',text:
        JSON.stringify({...fields,reply:'offline result',...(fail&&payload.sessionId===f.sessions.get(chat)?{trial:'bad'}:{})})}]}})
      if(payload.sessionId===f.sessions.get(chat))submitted++
      add('turn/end',{turn,reason:{kind:'completed'}})
      return ok({accepted:true})
    },
    async *openSnapshotStream(id){
      const s=state.get(id)
      yield {type:'session/snapshot',sessionId:id,snapshot:{header:{id,cwd},projections:{
        asOfSeq:s.rows.length,values:project(s)},records:structuredClone(s.rows).map(event=>({event}))}}
    }
  }
  return {api,ids:[...state.keys()],allow:()=>{fail=false},submissions:()=>submitted}
}
function nativeBacklog(f, ignored = new Set()) {
  const queues=new Map(keys.map(key=>[key,{unread:[],recentMessages:[],lastUnreadSeq:0,lastIncomingAt:0}]))
  const wakes=[]
  f.options.basicCompanion=true
  f.options.reviewNative=()=>true
  f.bridge.isAdminPrivate=key=>key===owner
  const get=key=>queues.get(key)
  const wakeFor=key=>{
    const st=get(key),m=st.unread.find(row=>st.memoryBacklog?.entries?.[row.seq])
    return m?{seq:m.seq,reason:'recovery'}:null
  }
  f.bridge.basic={
    native:{valid:()=>true,token:()=>true,waiting:()=>false,forgetSeen(){},cancel(){},
      settle(){},previous:()=>[],batchDelay:()=>0},
    transportOpen:()=>true,busy:()=>false,working:()=>false,
    unread:key=>get(key).unread,
    seen:()=>true,review:()=>true,
    restore(key,wake){if(wake)wakes.push({key,...wake})},
    backlogWake:wakeFor,backlogEntry:(key,seq)=>get(key).memoryBacklog?.entries?.[seq],
    restoreBacklog(key,batch){
      const st=get(key)
      const result=stageBasicBacklog(st,key,batch,{
        recentLimit:100,ignored:messageId=>ignored.has(messageId),
        project:(m,messageId,seq)=>({seq,messageId,userId:m.uid,sender:m.name,text:m.text,time:m.at})
      })
      Object.assign(st,result.state)
      return result.tracked
    }
  }
  return {get,wakes,ack(r,key){
    const st=get(key)
    r.basic.start(key)
    r.basic.committed(key,st.unread)
    st.unread=[]
  }}
}

test('replacement sends held arrivals back through the native Basic wake and archives their QQ identities once',async t=>{
  const f=fixture(t),n=nativeBacklog(f,new Set(['210']))
  const next=sid(7),history=Promise.withResolvers()
  f.config.guide=async(req,{source})=>{
    await history.promise
    return {session_id:req.sessionId,source_session_id:source,request_id:req.requestId,status:'EMPTY',rounds:[]}
  }
  f.bridge.stageSession=async(key,previous)=>({key,previous,next,commit(){
    f.sessions.set(key,next)
    f.tokens.set(key,'replacement-token')
    return true
  }})
  let decisions=0
  const r=await f.open(createResidentPlan(f.options,{pollMs:25,provider:()=>({
    restore:async()=>true,decide:async()=>{decisions++;return {action:'SILENT'}}
  })}))
  const switching=r.replaceSession(chat,sid(2))
  t.after(()=>history.resolve())
  await until(()=>r.superMemory.status(chat).paused==='INITIALIZING')
  f.capture(chat,210)
  f.capture(chat,211)
  f.capture(chat,212)
  r.capture(chat,'visitor','id-less fixture',null,'4100')
  history.resolve()
  assert.equal((await switching).status,'READY')
  await until(()=>n.wakes.some(w=>w.key===chat))
  assert.equal(decisions,0)
  assert.equal(r.owns(chat,'agent'),false)
  assert.equal(r.owns(chat,'wake'),false)
  assert.deepEqual(n.get(chat).unread.map(m=>m.messageId),['211','212',null])
  assert.equal(r.status(chat).queued,0)
  const store=f.inbox().store
  n.ack(r,chat)
  assert.equal(store.snapshot().total,1)
  const round=store.snapshot().pending[0]
  assert.deepEqual(round.input.slice(0,2).map(m=>m.id),[chat+':211',chat+':212'])
  assert.match(round.input[2].id,/:@[a-f0-9-]+\/4$/)
  assert.equal(r.basic.seenBacklog(chat,'211','4100','message 211'),true)
})

test('an ignored-only handoff leaves the session eligible for another replacement',async t=>{
  const f=fixture(t),native=nativeBacklog(f,new Set(['310']))
  const history=Promise.withResolvers()
  const next=[sid(7),sid(8)]
  f.config.guide=async(req,{source})=>{
    await history.promise
    return {session_id:req.sessionId,source_session_id:source,request_id:req.requestId,status:'EMPTY',rounds:[]}
  }
  f.bridge.stageSession=async(key,previous)=>{
    const successor=next.shift()
    return {key,previous,next:successor,commit(){
      f.sessions.set(key,successor)
      f.tokens.set(key,'token-'+successor)
      return true
    }}
  }
  const r=await f.open(createResidentPlan(f.options,{pollMs:25,provider:()=>({
    restore:async()=>true,decide:async()=>{assert.fail('ignored traffic must not wake DSH')}
  })}))
  const switching=r.replaceSession(chat,sid(2))
  t.after(()=>history.resolve())
  await until(()=>r.superMemory.status(chat).paused==='INITIALIZING')
  f.capture(chat,310)
  history.resolve()
  assert.equal((await switching).status,'READY')
  await until(()=>r.status(chat).queued===0)
  assert.deepEqual(native.get(chat).unread,[])
  assert.deepEqual(native.wakes,[])
  assert.equal((await r.replaceSession(chat,sid(7))).status,'READY')
})

test('the action for an interrupted turn restores its batch to Basic instead of submitting another supervised prompt',async t=>{
  const f=fixture(t),d=desktop(f)
  const open=async()=>f.open(await openDesktopAssistant(f.options,{
    desktop:{client:d.api,cwd,ids:d.ids,synthetic:true,pollMs:2},pollMs:25,review:()=>true,revision:'test',
    loadRole:()=>({role:'sample',fullText:'Normal conversation',cardSignature:'1'})
  }))
  let r=await open()
  f.capture(chat,401)
  await until(()=>r.superMemory.status(chat).paused==='MODEL_FAILED')
  f.capture(chat,402)
  r.close()
  await r.drain()
  const native=nativeBacklog(f)
  r=await open()
  const action=r.interruptedRecovery(chat)
  assert.equal(action.count,1)
  await r.resumeInterrupted(chat,action.version)
  await until(()=>native.wakes.some(w=>w.key===chat))
  assert.equal(d.submissions(),1)
  assert.equal(r.owns(chat,'agent'),false)
  assert.equal(r.owns(chat,'wake'),false)
  assert.deepEqual(native.get(chat).unread.map(m=>m.messageId),['401','402'])
  assert.equal(r.status(chat).queued,0)
  const store=f.inbox().store
  native.ack(r,chat)
  assert.equal(store.snapshot().total,1)
  assert.equal(f.inbox().takeSnapshot().work,null)
})

test('the persisted Basic transfer cursor prevents duplicate delivery on retry and ignores retired messages',()=>{
  const st={unread:[],recentMessages:[],lastUnreadSeq:10,lastIncomingAt:0}
  const origin='test-origin'
  const rows=[1,2,3].map(seq=>({message:{seq,id:chat+':'+seq,name:'visitor',uid:'4100',text:'text',at:1000+seq}}))
  const options={ignored:id=>id==='1',recentLimit:1,project:(m,messageId,seq)=>({messageId,seq,time:m.at})}
  const result=stageBasicBacklog(st,chat,{origin,rows},options)
  assert(pendingBasicBacklog(result.state))
  assert.deepEqual(result.state.unread.map(m=>m.messageId),['2','3'])
  const replay=stageBasicBacklog(JSON.parse(JSON.stringify(result.state)),chat,{origin,rows},options)
  assert.deepEqual(replay.state,result.state)
  assert.deepEqual([...replay.tracked],[chat+':2',chat+':3'])
  const afterAck={...replay.state,unread:[],recentMessages:[]}
  const stale=stageBasicBacklog(afterAck,chat,{origin,rows},options)
  assert.deepEqual(stale.state.unread,[])
  assert.equal(stale.tracked.size,0)
  assert(!pendingBasicBacklog(stale.state))
})
