import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openInbox } from '../Selectable/SuperMemory/src/core/session-memory/adapter.mjs'
import { openSpecial } from '../Selectable/SuperMemory/src/core/session-memory/edit.mjs'
import { openStore } from '../Selectable/SuperMemory/src/core/session-memory/store.mjs'
import { openEventLocator } from '../Selectable/SuperMemory/src/core/session-memory/continuity/auto-locate.mjs'
import { openDesktopModel, profile } from '../Selectable/SuperMemory/src/core/session-memory/continuity/desktop.mjs'
import { projectDesktopIO } from '../Selectable/SuperMemory/src/core/session-memory/continuity/desktop-io.mjs'
import { historyResolver } from '../Selectable/SuperMemory/src/core/session-memory/continuity/history-index.mjs'
import { openHistoryGuide } from '../Selectable/SuperMemory/src/core/session-memory/continuity/super-guide.mjs'
import { appendHistory, readPrior } from '../Selectable/SuperMemory/src/core/session-memory/continuity/super-history.mjs'
import { buildStage, createStage, readDonor } from '../Selectable/SuperMemory/src/core/session-memory/continuity/super-inherit.mjs'

const source='session-11111111-1111-4111-8111-111111111111'
const id='session-22222222-2222-4222-8222-222222222222'
const cwd=resolve('.')
const empty=(sid, rows=[
  {type:'permission/preset',data:{preset:'full'}},
  {type:'sandbox/mode',data:{mode:'none'}},
  {type:'approval/policy',data:{policy:'never'}},
  {type:'model/selection',data:profile}
])=>({id:sid,cwd,seq:rows.length-1,turn:0,ended:0,queue:0,running:false,
  rows:rows.map((row,seq)=>({...row,seq}))})

async function titleTurn(change=()=>{}){
  const initial=empty(id)
  let state=initial, rpc, prompt
  const io={
    read:async()=>state,
    async call(method,request){
      if(method==='session.projections')return {result:{ok:true,value:{values:{modelSelection:{next:profile,lastUsed:profile}}}}}
      assert.equal(method,'session.prompt')
      rpc=randomUUID()
      prompt=request.content
      return {rpcId:rpc,result:{ok:true,value:{accepted:true}}}
    },
    async wait(){
      const requestSource={kind:'user',rpcId:rpc}
      const reply={...JSON.parse(prompt[0].text.split('\n').at(-1)),reply:'first reply'}
      const rows=[
        {type:'agent/inbox/spliced',data:{start:0,target:'next-step',inserted:[{role:'user',source:requestSource,content:prompt}]}},
        {type:'turn/start',data:{turn:1}},
        {type:'agent/inbox/spliced',data:{start:0,target:'next-step',removedCount:1,inserted:[]}},
        {type:'user/message',data:{source:requestSource,content:prompt}},
        {type:'session/title',data:{title:'New chat',source:{kind:'fallback'},messageSeqs:[7]}},
        {type:'assistant/message',data:{turn:1,message:{source:profile,content:[{type:'text',text:JSON.stringify(reply)}]}}},
        {type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}
      ]
      change(rows)
      const timeline=[...initial.rows,...rows].map((row,seq)=>({...row,seq}))
      state={...initial,rows:timeline,seq:timeline.length-1,turn:1,ended:1}
      return state
    }
  }
  const model=await openDesktopModel({enabled:true,ids:[id],cwd,synthetic:true,io})
  return model.ask({target:'S1',kind:'group',input:[{name:'member',text:'hello',addressed:true}],history:[],shared:[]},
    {contextId:'demo',seat:'S1',signal:AbortSignal.timeout(1500)})
}

test('the first verified DSH steer accepts its fallback title event',async()=>{
  assert.deepEqual(await titleTurn(),{reply:'first reply'})
  assert.deepEqual(await titleTurn(rows=>rows.splice(4,1)),{reply:'first reply'})
})
test('title metadata must identify this user event and cannot mask other session changes',async()=>{
  for(const change of [
    rows=>{rows[4].data.messageSeqs=[6]},
    rows=>{rows[4].data.source.kind='user'},
    rows=>{rows[4].data.extra=true},
    rows=>{rows[4].type='session/reset'},
    rows=>{rows.splice(5,0,structuredClone(rows[4]))},
    rows=>{rows.push(rows.splice(4,1)[0])}
  ])await assert.rejects(titleTurn(change),/SESSION_CHANGED/)
})

test('replacement inherits a 125-round window including exact local and unlinked inputs',async t=>{
  const root=mkdtempSync(join(tmpdir(),'sm-replacement-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const bot='900011', from={sid:source,kind:'group',qq:'900012'}, binding={...from,sid:id}
  const chat='group:'+from.qq, route={mode:'REPLACE',previous:source}
  const settings={every:5,keep:6}
  const store=openStore(root,from,{superBot:bot,settings})
  openSpecial(store).read()
  const origin=randomUUID(), local=chat+':@'+origin+'/7'
  for(let n=1;n<=31;n++){
    const input={id:n===7?local:chat+':'+n,uid:n===8?null:'900013',text:'hello',name:'member',at:2000+n,seq:n,
      ...(n===8?{unlinked:true}:{})}
    assert(store.append({id:'work-'+n,actor:source,target:store.key,input:[input],sent:[]}))
  }
  openInbox(store)
  const locate=openEventLocator({cwd,maxTurns:1024,read:async()=>({
    id:source,cwd,running:false,queue:0,turn:1,ended:1,seq:2,rows:[
      {seq:0,type:'session/start',data:{}},{seq:1,type:'turn/start',data:{turn:1}},
      {seq:2,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}
    ]
  }),resolve:historyResolver({root,bot,settings})})
  const noIO=()=>{assert.fail('the managed replacement does not submit a prompt')}
  const guide=openHistoryGuide({cwd,authorized:()=>true,locate,io:{read:async()=>empty(id),call:noIO,wait:noIO}})
  const history=await readPrior({binding,route,bot,guide,tail:125})
  assert.equal(history.length,31)
  assert.equal(history[6].input[0].id,local)
  assert.equal(history[7].input[0].unlinked,true)
  const prior=readDonor(root,from,bot,settings)
  const out=buildStage({stage:createStage(root),prior,history,binding,bot,settings})
  assert.equal(out.snapshot().total,31)
  assert.equal(out.snapshot().files.flat().find(r=>r.no===7).input[0].id,local)
  assert.equal(out.snapshot().files.flat().find(r=>r.no===8).input[0].uid,null)
  const spoof=structuredClone(history[6])
  spoof.input[0].text='changed'
  assert.throws(()=>appendHistory(out,[spoof]),/CONFLICT/)
  const forged=structuredClone(history[30])
  forged.id='work-32'
  forged.input[0]={...forged.input[0],id:chat+':@'+origin+'/32',at:2050}
  assert.throws(()=>appendHistory(out,[forged]),/UNVERIFIED_LOCAL_INPUT/)
  assert.equal(out.snapshot().total,31)
  const answer=(r,input)=>({session_id:r.sessionId,source_session_id:source,request_id:r.requestId,status:'OK',
    rounds:[{chat,id:'work-x',done:true,input:[input],sent:[]}]})
  const unknown={id:'@'+origin+'/32',at:2050,name:'member',text:'hello',uid:'900013'}
  await assert.rejects(readPrior({binding,route:{...route,mode:'ROLLOUT'},bot,guide:r=>answer(r,unknown)}),/FORMAT/)
  await assert.rejects(readPrior({binding,route,bot,guide:r=>answer(r,{...unknown,id:'@bad/32'})}),/FORMAT/)
})

test('a temporary loss of the DSH read channel does not resubmit an accepted prompt',async()=>{
  const calls=[]
  let projections=0,snapshots=0,unavailable=false,next=1
  const client={
    async callUnary(method){
      calls.push(method)
      if(method==='session.prompt'){
        if(unavailable)throw Error('unavailable')
        return {result:{ok:true,value:{accepted:true}}}
      }
      if(method==='session.list')return {result:{ok:true,value:{items:[{sessionId:id,cwd,running:false,formatStatus:'current'}]}}}
      if(++projections===1||unavailable)throw Error('temporary transport failure')
      return {result:{ok:true,value:{values:{turnOutline:[{turn:next,response:true}]}}}}
    },
    async *openSnapshotStream(){
      if(++snapshots===1)return
      yield {type:'session/snapshot',sessionId:id,snapshot:{header:{id,cwd},projections:{
        asOfSeq:5,values:{turnOutline:[{turn:next}],inbox:{}}
      },records:[{event:{seq:5,type:'turn/end',data:{turn:next,reason:{kind:'completed'}}}}]}}
    }
  }
  const io=projectDesktopIO({client,ids:[id],cwd,pollMs:5,timeoutMs:200,turnMs:1000})
  const payload={sessionId:id,mode:'steer',requestId:randomUUID(),content:[{type:'text',text:'test'}]}
  await io.call('session.prompt',payload)
  assert.equal((await io.wait(id,empty(id),()=>false)).turn,1)
  assert.equal(calls.filter(m=>m==='session.prompt').length,1)
  assert.equal(projections,3)
  next=2
  const beforeMismatch=projections
  await assert.rejects(io.wait(id,empty(id),()=>false),/DESKTOP_TURN_CHANGED/)
  assert.equal(projections-beforeMismatch,1)
  unavailable=true
  const beforeFailure=projections
  await assert.rejects(io.wait(id,empty(id),()=>false),/DESKTOP_RPC_FAILED/)
  assert.equal(projections-beforeFailure,3)
  await assert.rejects(io.call('session.prompt',payload),/DESKTOP_RPC_FAILED/)
  assert.equal(calls.filter(m=>m==='session.prompt').length,2)
})
