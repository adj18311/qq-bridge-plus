import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createSuperMemoryConsoleHost } from '../shared/core/supermemory-console-host.mjs'
import { CONSOLE_PREFIX, createConsoleRoutes } from '../Selectable/SuperMemory/src/core/session-memory/console-routes.mjs'
import { normalizeConsoleSettings } from '../Selectable/SuperMemory/src/core/session-memory/console-settings.mjs'
import { openDesktopAssistant } from '../Selectable/SuperMemory/src/core/session-memory/continuity/start.mjs'
import { openStore } from '../Selectable/SuperMemory/src/core/session-memory/store.mjs'
import { openInbox } from '../Selectable/SuperMemory/src/core/session-memory/adapter.mjs'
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
  async function open(plan,{wait=true}={}){
    runtime=await plan.openResident(bridge,k=>tokens.get(k))
    if(wait)await until(()=>keys.every(k=>runtime.superMemory.status(k).ready||runtime.superMemory.status(k).paused&&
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
async function request(f,r,path,method,body,admin=true){
  const host=createSuperMemoryConsoleHost({projectRoot:f.root,isAdminRequest:req=>req.admin===true,
    runtime:r,keys,normalize:normalizeConsoleSettings})
  const routes=createConsoleRoutes({host})
  let response
  await routes.handle({method,admin},null,new URL(CONSOLE_PREFIX+path,'http://fixture.invalid'),{
    readBody:async()=>body,sendJson:(data,status=200)=>{response={data,status}}
  })
  return response
}

test('authorized row action requeues only an unsent interrupted claim and resets its Desktop seat',async t=>{
  const f=fixture(t),d=desktop(f)
  const plan=await openDesktopAssistant(f.options,{
    desktop:{client:d.api,cwd,ids:d.ids,synthetic:true,pollMs:2},pollMs:25,review:()=>true,revision:'test',
    loadRole:()=>({role:'sample',fullText:'Normal conversation',cardSignature:'1'})
  })
  const r=await f.open(plan)
  f.capture(chat,101)
  await until(()=>r.superMemory.status(chat).paused==='MODEL_FAILED')
  f.capture(chat,102)
  f.capture(other,103)
  await until(()=>r.status(other).completed===1)
  assert.equal(d.submissions(),1)
  const row=(await request(f,r,'/status','GET')).data.sessions.find(entry=>entry.key===chat)
  assert.equal(row.interruptedRecovery.count,1)
  assert.equal((await request(f,r,'/recover-interrupted','POST',{key:chat,version:row.interruptedRecovery.version},false)).status,403)
  const body={key:chat,version:row.interruptedRecovery.version}
  assert.equal((await request(f,r,'/recover-interrupted','POST',{...body,key:other})).status,409)
  assert.equal(f.inbox().takeSnapshot().work.input.length,1)
  d.allow()
  const replies=await Promise.all([
    request(f,r,'/recover-interrupted','POST',body),
    request(f,r,'/recover-interrupted','POST',body)
  ])
  assert.deepEqual(replies.map(v=>v.status).sort(),[200,409])
  assert.equal(replies.find(v=>v.status===200).data.requeued,1)
  await until(()=>r.status(chat).completed===1)
  assert.deepEqual(f.sent.map(draft=>draft.key),[other,chat])
  assert.equal(d.submissions(),2)
  assert.equal(f.inbox().takeSnapshot().unread.length,0)
  assert.equal(r.sessionOwner(chat),sid(2))
})

test('uncertain QQ delivery stays quarantined and cannot be put back into the queue',async t=>{
  const f=fixture(t)
  f.config.prepareSeat=async()=>({history:[]})
  f.bridge.send=async()=>null
  const r=await f.open(createResidentPlan(f.options,{pollMs:25,provider:()=>({
    restore:async()=>true,decide:async()=>({action:'SEND',items:['fixture']})
  })}))
  f.capture(chat,201)
  await until(()=>r.superMemory.status(chat).paused==='RECONCILE')
  assert.equal(r.interruptedRecovery(chat),null)
  const before=f.inbox().takeSnapshot()
  assert(before.work.sending)
  await assert.rejects(r.resumeInterrupted(chat,'test'),/STALE_WORK/)
  assert.deepEqual(f.inbox().takeSnapshot(),before)
})

test('retry continues a paused replacement using the registered successor and its parked inbox',async t=>{
  const f=fixture(t)
  const next=sid(7)
  f.config.prepareSeat=async()=>({history:[]})
  let broken=true,lookups=0,staged=0
  const events=[]
  f.options.onConsoleEvent=event=>events.push([event.type,event.result,event.reason])
  f.config.retryManagedHistory=true // substitute the trusted read-only history adapter
  f.config.guide=(req,{source})=>{
    lookups++
    if(broken)throw Error('history reader offline')
    return {session_id:req.sessionId,source_session_id:source,request_id:req.requestId,status:'EMPTY',rounds:[]}
  }
  f.bridge.stageSession=async(key,previous)=>{
    staged++
    return {key,previous,next,commit(){
      f.sessions.set(key,next)
      f.tokens.set(key,'replacement-token')
      return true
    }}
  }
  const r=await f.open(createResidentPlan(f.options,{pollMs:25,provider:()=>({
    restore:async()=>true,decide:async()=>({action:'SILENT'})
  })}))
  const replacement=await r.replaceSession(chat,sid(2))
  assert.deepEqual(replacement,{status:'PAUSED',reason:'HISTORY_UNAVAILABLE',sessionId:next})
  f.capture(chat,301)
  broken=false
  const recovered=await r.recoverPaused()
  assert.equal(recovered.recovered,1,JSON.stringify(events))
  assert.equal(recovered.remaining,0)
  await until(()=>r.status(chat).completed===1)
  assert.equal(r.sessionOwner(chat),next)
  assert.equal(staged,1)
  assert.equal(lookups,2)
})

test('a slow DSH startup recovers the affected seat while other seats keep processing',async t=>{
  const f=fixture(t)
  let probes=0
  f.config.prepareSeat=async({key})=>{
    if(key===chat&&++probes<=3)throw Error('DESKTOP_UNAVAILABLE')
    return {history:[]}
  }
  const plan=createResidentPlan(f.options,{pollMs:25,provider:()=>({
    restore:async()=>true,decide:async()=>({action:'SILENT'})
  })})
  const r=await f.open(plan,{wait:false})
  assert.equal(r.superMemory.status(chat).paused,'INITIALIZING')
  f.capture(chat,401)
  f.capture(other,402)
  await until(()=>r.status(other).completed===1)
  await until(()=>r.status(chat).completed===1)
  assert.equal(probes,4)
})
