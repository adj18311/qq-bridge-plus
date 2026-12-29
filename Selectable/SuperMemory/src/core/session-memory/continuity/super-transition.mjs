import {randomUUID} from 'node:crypto'
import {basename,join} from 'node:path'
import {renameSync,rmdirSync} from 'node:fs'
import {assertQQ,assertSid,config,identity} from '../config.mjs'
import {sha256} from '../archive.mjs'
import {openStore,superCheckpoint} from '../store.mjs'
import {openSpecial} from '../edit.mjs'
import {acquireResident} from '../resident/lease.mjs'
import {checkDirectory,discover,ensureDirectory,exists,folderName,retired,verifyFolder} from './super-files.mjs'
import {readPrior} from './super-history.mjs'
import {buildStage,createStage,readDonor} from './super-inherit.mjs'
import {incidentMessage,openHolding} from './super-queue.mjs'

const ensure=(ok,reason='STATE')=>{if(!ok)throw Error('SUPER_'+reason)}
const hash=value=>sha256(JSON.stringify(value))
const phases=['selected','read','validated','published','queued','confirmed','active']
const stageId=/^\.stage-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
function memorySeal(store){
  return store.withLock(()=>{
    const snap=store.snapshot()
    ensure(snap.index.special,'BOOK_MISSING')
    const special=openSpecial(store).read()
    return hash([snap,special.hash,store.readText('ADVICE.json')])
  })
}
function move(from,to){
  checkDirectory(from)
  ensure(!exists(to),'DESTINATION_EXISTS')
  renameSync(from,to)
  checkDirectory(to)
}
const harmless=e=>/^SUPER_[A-Z_]+$/.test(e?.message)?e.message.slice(6):'VERIFY_FAILED'

// The transaction is keyed by bot and QQ scope, independent of either DSH
// owner. A live writer holds it until the corresponding runtime closes.
export async function prepareSession({root,binding,bot,admin,settings:custom,replacementTail,onConsoleEvent,previous,guide,
  timeoutMs,current=()=>true,fault=()=>{},onWait,run=fn=>fn(),signal,prepare}){
  const target=identity(binding),scope=assertQQ(bot)+':'+binding.kind+':'+binding.qq
  assertQQ(admin)
  if(previous!==undefined)assertSid(previous)
  const settings=config(custom),folder=folderName(binding),dest=join(root,folder)
  const dir=ensureDirectory(join(ensureDirectory(join(checkDirectory(root),'.control')),scope.replaceAll(':','+')))
  const lease=acquireResident(dir)
  let closed=false,crashed=false,state,store,parked=false
  const alive=()=>!closed&&lease.owned()&&current()===true
  function report(result,reason,details=state){
    const conflict=reason==='CONFLICT',route=details?.route
    const mode=conflict?'CONFLICT':route?.mode
    const session=binding.kind+':'+binding.qq
    const done=result==='ok',omitted=details?.omitted??0
    const partial=done&&mode==='ROLLOUT'&&omitted>0
    try{
      onConsoleEvent?.({session,type:'session',result:partial?'partial':result,reason:partial?'HISTORY_PARTIAL':reason,mode,
        ...(partial?{omitted}:{}),
        previous:route?.previous??details?.last??previous,next:binding.sid,
        sameDirectory:conflict||mode==='REPLACE',conflict,
        backfilled:done&&!partial&&details?.readRounds>0&&(mode==='REPLACE'||mode==='ROLLOUT'),rounds:details?.readRounds??0})
      if(done){
        onConsoleEvent?.({session,type:'special',result:'ok'})
        if(store.manifest().archives.length)onConsoleEvent?.({session,type:'archive',result:'ok'})
      }
    }catch{/* Auditing must not affect a migration or the disposition of queued input. */}
  }
  const guard=()=>ensure(alive(),'STALE')
  function close(){if(!closed){closed=true;lease.release()}}
  function point(name){try{fault(name)}catch(e){crashed=true;throw e}}
  const journal=superCheckpoint(dir,scope)
  const holds=ensureDirectory(join(dir,'.held'))
  const holdingFor=sid=>openHolding({dir:holds,binding:{...binding,sid:assertSid(sid)},bot,settings})
  const holding=holdingFor(binding.sid)
  function save(value){
    guard()
    journal.write(value)
    state=value
  }
  const advance=(phase,extra={})=>save({...state,...extra,phase})
  const active=()=>save({phase:'active',sid:binding.sid})
  function published(){
    verifyFolder(root,binding,bot)
    const output=openStore(root,binding,{settings,superBot:bot,existingOnly:true})
    ensure(memorySeal(output)===state.digest,'CHANGED')
    return output
  }
  function verifySource({afterRename=false}={}){
    const found=discover(root,binding,bot,undefined,true)
    ensure(found.mode!=='CONFLICT','CONFLICT')
    if(state.route.mode!=='REPLACE'||afterRename){
      ensure(found.mode==='NEW','CONFLICT')
      return
    }
    ensure(found.mode==='REPLACE'&&found.previous===state.route.previous,'STALE')
    const prior=readDonor(root,{...binding,sid:found.previous},bot,settings)
    ensure(prior.seal===state.prior,'STALE')
    return prior
  }
  function finish(){
    guard()
    ensure(store&&memorySeal(store)===state.digest,'CHANGED')
    if(state.phase==='queued'){
      verifySource()
      advance('confirmed')
      point('confirmed')
    }
    ensure(state.phase==='confirmed')
    if(state.route.mode==='REPLACE'){
      const old=join(root,folderName({...binding,sid:state.route.previous}))
      if(exists(old)){
        verifySource()
        move(old,old+retired)
        point('renamed')
      }else{
        // A rename can precede its marker. Only inspect the directory entry,
        // never any file in an already retired tree.
        const renamed=exists(old+retired)
        ensure(renamed?.isDirectory()&&!renamed.isSymbolicLink(),'MISSING_DONOR')
        verifySource({afterRename:true})
      }
    }
    const confirmed=state
    active()
    report('ok',undefined,confirmed)
    point('active')
  }
  function handle(mode,paused=null){
    return Object.freeze({mode,store,paused,close,
      waiting:()=>!!paused||state.phase!=='active',
      async retry(verify,{retryHistory=false,readSignal,readRun}={}){
        guard()
        const selected=state.phase==='selected'&&state.route?.mode==='REPLACE'&&retryHistory
        ensure(paused&&paused!=='INITIALIZING'&&state.sid===binding.sid&&
          (selected||['active','published','queued','confirmed'].includes(state.phase))&&state.held,'NOT_READY')
        // Reuse the original lease and parked queue. Nothing transfers until
        // the fresh Desktop snapshot and all live runtime bindings agree.
        const held=store
        // Reopen the published store even for a newly created, paused seat.
        // The prior handle points to the temporary inbox, never to the target.
        store=undefined
        parked=true
        try{return await resume(verify,selected?{readSignal,readRun}:undefined)}
        catch(error){store=held;throw error}
      },
      settle(activate){guard();ensure(!paused);deliver(activate)},
      confirm(actor){
        guard()
        ensure(!paused&&!state.held&&actor===binding.sid,'NOT_READY')
        if(state.phase!=='active')finish()
      },
      async notify(send){
        guard()
        if(paused!=='CONFLICT'||typeof send!=='function'||state.alert!=='pending')return false
        // No second attempt after an ambiguous send or an unobserved crash.
        save({...state,alert:'attempting'})
        let response
        try{response=await send(incidentMessage(binding,admin),alive)}catch{return false}
        if(!alive())return false
        if(response===true)save({...state,alert:'sent'})
        else if(response===false)save({...state,alert:'pending'})
        return response===true
      }})
  }
  // The host and the special-memory registry bind the actual store object
  // when startup exceeds its grace period. A later pause must validate the
  // inbox again without replacing that live binding with a second handle.
  let heldStore
  function pause(reason){
    guard()
    const verified=holding.open(state?.held===true||holding.present()).store
    heldStore??=verified
    store=heldStore
    const alert=reason==='CONFLICT'?state?.alert??'pending':undefined
    save({...state,held:true,...(alert?{alert}:{})})
    if(reason!=='INITIALIZING')report('paused',reason)
    return handle('PAUSED',reason)
  }
  function deliver(activate){
    if(!state.held)return activate?.()
    holdingFor(state.heldBy??binding.sid).deliver(store,activate)
    const {heldBy,...remaining}=state
    save({...remaining,held:false})
  }
  function park(){
    guard()
    ensure(!parked)
    const activeStore=store
    const held=pause('INITIALIZING')
    parked=true
    store=activeStore
    return held
  }
  async function preflight(verify){
    if(!verify)return
    if(!parked)onWait?.(park)
    try{await verify()}catch(e){
      const reason=e?.message
      if(reason==='SUPER_DESKTOP_TIMEOUT'||reason==='DESKTOP_TIMEOUT')throw Error('SUPER_DESKTOP_TIMEOUT')
      if(['NOT_IDLE','MODEL_MISMATCH','MODEL_SELECTION_UNCONFIRMED','DESKTOP_BINDING'].includes(reason))
        throw Error('SUPER_'+reason)
      throw Error('SUPER_DESKTOP_UNAVAILABLE')
    }
    guard()
  }
  async function resume(verify=prepare,{readSignal=signal,readRun=run}={}){
    guard()
    if(state?.phase==='active'&&state.sid===binding.sid||!state&&exists(dest)){
      verifyFolder(root,binding,bot)
      store=openStore(root,binding,{settings,superBot:bot,existingOnly:true})
      ensure(store.manifest().special,'BOOK_MISSING')
      openSpecial(store).read()
      if(!state)active()
      if(verify)await preflight(verify)
      if(!parked)deliver()
      return handle('RESTART')
    }
    if(!state||['conflict','selecting','active'].includes(state.phase)){
      const last=state?.phase==='active'?state.sid:state?.last
      const wasConflict=state?.phase==='conflict'
      const intent={phase:'selecting',sid:binding.sid,held:state?.held??false,...(last?{last}:{})}
      if(!wasConflict)save(intent)
      const route=discover(root,binding,bot,previous)
      if(route.mode==='CONFLICT'||wasConflict&&route.mode!=='REPLACE'){
        save({...intent,phase:'conflict',alert:state.alert??'pending'})
        return pause('CONFLICT')
      }
      ensure(route.mode!=='RESTART','UNEXPECTED_DESTINATION')
      ensure(!last||route.mode==='REPLACE','MISSING_DONOR')
      const donor=route.mode==='REPLACE'?readDonor(root,{...binding,sid:route.previous},bot,settings):null
      save({...intent,phase:'selected',route,prior:donor?.seal??null,tx:randomUUID()})
      point('selected')
    }
    ensure(state.sid===binding.sid&&phases.includes(state.phase))
    const {route,tx}=state
    ensure(['NEW','ROLLOUT','REPLACE'].includes(route.mode)&&typeof tx==='string')
    if(route.mode!=='NEW')assertSid(route.previous)
    // Only a hash and phases survive. During an incomplete copy the normalized
    // tail is held in the destination's private area so a retry needs no steer.
    const seed=superCheckpoint(ensureDirectory(join(dir,folder)),target,true)
    if(state.phase==='selected'){
      verifySource()
      const saved=seed.read()
      if(saved?.tx!==tx){
        let omitted=0
        const load=()=>readPrior({binding,route,guide,bot,tail:replacementTail??settings.tail,timeoutMs,current:alive,signal:readSignal,
          onLegacyGap:count=>{omitted=count}})
        if(route.mode!=='NEW'&&!parked)onWait?.(park)
        const rows=route.mode==='NEW'?[]:await readRun(load)
        guard()
        seed.write({tx,rows,...(omitted?{omitted}:{})})
      }
      const snapshot=seed.read()
      advance('read',{seed:hash(snapshot),readRounds:snapshot.rows.length,...(snapshot.omitted?{omitted:snapshot.omitted}:{})})
      point('read')
    }
    if(state.phase==='read'){
      const history=seed.read()
      ensure(history?.tx===tx&&hash(history)===state.seed,'MISSING_SEED')
      const prior=verifySource()
      if(state.stage){
        ensure(stageId.test(state.stage))
        const partial=join(root,state.stage)
        if(exists(partial))move(partial,partial+retired)
      }
      const stage=createStage(root)
      save({...state,stage:basename(stage)})
      const staged=buildStage({stage,binding,bot,settings,prior,history:history.rows,point})
      const digest=memorySeal(staged)
      advance('validated',{stage:basename(stage),digest})
      point('built')
    }
    if(state.phase==='validated'){
      ensure(stageId.test(state.stage))
      const stage=checkDirectory(join(root,state.stage)),from=join(stage,folder)
      if(exists(from)){
        verifySource()
        const staged=openStore(stage,binding,{superBot:bot,settings,existingOnly:true})
        ensure(memorySeal(staged)===state.digest,'CHANGED')
        point('validated')
        guard()
        move(from,dest)
        point('published')
      }
      store=published()
      advance('published')
    }
    store??=published()
    if(state.phase==='published'){
      ensure(stageId.test(state.stage))
      const empty=join(root,state.stage)
      if(exists(empty))rmdirSync(checkDirectory(empty))
    }
    if(seed.read()!==null)seed.write(null)
    if(verify)await preflight(verify)
    // An attached holding inbox keeps accepting traffic until its atomic
    // in-process switch. Deliver it at that boundary, never before it.
    if(!parked)deliver()
    if(state.phase==='published'){
      advance('queued')
      point('queued')
    }
    if(state.phase==='confirmed'){
      if(!parked)finish()
    }else verifySource()
    return handle(route.mode)
  }
  try{
    state=journal.read()
    if(state){
      assertSid(state.sid)
      // Never recreate or even open a retired seat. Keep the journal pinned
      // to the real owner. New messages still go only into an isolated inbox
      // and are returned to that owner after the registry is corrected.
      if(state.phase==='active'&&state.sid!==binding.sid&&exists(dest+retired)){
        ensure(!state.held||state.heldBy===binding.sid,'PREVIOUS_HANDOFF')
        store=holding.open(state.held===true||holding.present()).store
        save({...state,held:true,heldBy:binding.sid})
        report('paused','RETIRED_OWNER')
        return handle('PAUSED','RETIRED_OWNER')
      }
      ensure(state.sid===binding.sid||state.phase==='active'&&!state.held,'PREVIOUS_HANDOFF')
    }
    try{return await resume()}
    catch(e){
      if(crashed||!state||!alive()||state.sid!==binding.sid)throw e
      return pause(harmless(e))
    }
  }catch(e){close();throw e}
}
