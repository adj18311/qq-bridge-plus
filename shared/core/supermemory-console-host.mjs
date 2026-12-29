// Host-side authority only. The optional package supplies the settings schema.
// No request field is used to choose a pathname, an identity, or an administrator.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const week = 7 * 86400000
const chat = /^(?:private|group):[1-9]\d*$/
const seat = /^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const retired = /^(session-[0-9a-f-]+)\+(group|private)\+([1-9]\d*)\+已废弃，勿读$/
const logFile = /^\d{4}-\d\d-\d\d\.jsonl$/
const types = new Set(['config','release-all','recovery','takeover','control','cross-read','special','special-notice','archive','session','processor'])
const results = new Set(['ok','success','failed','partial','PENDING','CONTROLLED','RETURNED','WITHDRAWN','paused'])
const reasons = new Set(['SPECIAL_LIMIT','NOTICE_UNAVAILABLE','SYNC_PENDING','DELIVERY_FAILED','REJECTED','DISABLED','TAKEOVER_LIMIT',
  'TAKEOVER_CYCLE','PENDING_NOT_CURRENT','UNAVAILABLE','PERSIST_FAILED','CONFLICT','VERIFY_FAILED','HISTORY_UNAVAILABLE',
  'RETIRED_OWNER','STALE','BAD_HISTORY','HISTORY_TIMEOUT','WRITE_FAILED','BUSY',
  'DESKTOP_UNAVAILABLE','DESKTOP_TIMEOUT','DESKTOP_BINDING','NOT_IDLE','MODEL_MISMATCH','MODEL_SELECTION_UNCONFIRMED',
  'HISTORY_PARTIAL','HISTORY_FORMAT','HISTORY_COUNT','HISTORY_WRONG_CHAT','HISTORY_WRONG_ACTOR','HISTORY_WRONG_SOURCE',
  'HISTORY_CONFLICT','HISTORY_GAP','HISTORY_DUPLICATE','HISTORY_ORDER','ATTACH_FAILED','RECONCILE','REPLACEMENT_TIMEOUT',
  'MISSING_DONOR','MISSING_QUEUE','CHANGED','MISSING_SEED','BOOK_MISSING','PREVIOUS_HANDOFF',
  'PREFLIGHT_RETRY','DESKTOP_RECOVERING','MODEL_FAILED','PROVIDER_FAILED','TOOL_FAILED','WAIT_FAILED','PROCESSOR_FAILED',
  'MODEL_REVIEW_REQUIRED','WAIT_CREDENTIALS','INITIALIZING','PAUSED','GROUP_UNAVAILABLE','WAIT_LOGIN','WAIT_TOOLS','WAIT_ADMIN',
  'REVIEW','CLOSED','MODEL_TIMEOUT','MODEL_RETRY_EXHAUSTED','RESTORE_REQUIRED','BAD_DECISION',
  'SEND_UNCERTAIN','SEND_INCOMPLETE','CONTEXT_INVALIDATED','CONTEXT_CLEAR_REQUIRED'])
const processorPhases = new Set(['STARTING','RESTORING','CHECKING','WAITING','SUSPENDED','PROCESSING',
  'SENDING','COMPLETING','BACKOFF','STOPPED'])
const safeReason = (reason, fallback = 'VERIFY_FAILED') => reasons.has(reason) ? reason : fallback
function initialization(rt,key) {
  try {
    const row=rt?.superMemory?.status(key)
    const processor=typeof rt?.processorStatus==='function' ? rt.processorStatus(key) : null
    const processorCode=processor?.code ? (processor.code==='AVAILABLE'?'AVAILABLE':safeReason(processor.code,'PROCESSOR_FAILED')) : null
    const waitingForRestore=row?.ready===false&&processorCode==='AVAILABLE'&&processor.phase==='WAITING'
    const base=processor ? {processor:{phase:processorPhases.has(processor.phase)?processor.phase:'UNKNOWN',
      code:waitingForRestore?'INITIALIZING':processorCode}} : {}
    if (row?.paused==='NOT_IDLE' && row.retrying===true)
      return {initialization:'已暂停',reason:'DESKTOP_RECOVERING',
        processor:{phase:'BACKOFF',code:'PREFLIGHT_RETRY'}}
    if (row?.paused && row.paused !== 'INITIALIZING')
      return {initialization:'已暂停', reason:safeReason(row.paused),...base}
    if (typeof row?.ready === 'boolean')
      return {initialization:row.ready && !row.paused ? '已就绪' : '初始化中',reason:null,...base}
  } catch { /* A missing status must not erase independent takeover details. */ }
  return {initialization:'不可用', reason:null}
}
const modes = new Set(['NEW','ROLLOUT','REPLACE','RESTART','CONFLICT'])
const valid = (pattern, value) => typeof value === 'string' && pattern.test(value)
const check = ok => { if (!ok) throw Error('SUPERMEMORY_CONSOLE_UNAVAILABLE') }
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
function directory(dir, create = false) {
  if (!stat(dir)) {
    if (!create) return false
    fs.mkdirSync(dir, { mode: 0o700 })
  }
  const s = stat(dir)
  check(s.isDirectory() && !s.isSymbolicLink() && fs.realpathSync.native(dir) === dir)
  return true
}
function regular(file) {
  const s = stat(file)
  if (!s) return false
  check(s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && fs.realpathSync.native(file) === file)
  return true
}
function replace(file, text) {
  regular(file)
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600, flush: true })
  try {
    for (let delay = 2; ; delay *= 2) {
      try { fs.renameSync(tmp, file); return } catch (error) {
        if (process.platform !== 'win32' || !['EPERM','EACCES','EBUSY'].includes(error.code) || delay > 64) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
      }
    }
  } finally {
    if (regular(tmp)) fs.unlinkSync(tmp)
  }
}

// Explicit projection on both write and read. Never log a raw error, an HTTP
// request, model output, a message, a path or a credential.
function project(event, at) {
  if (!event || !types.has(event.type) || !results.has(event.result) || !Number.isSafeInteger(at)) return null
  const session = valid(chat,event.session) ? event.session : null
  const row = { at, session, type:event.type, result:event.result,
    reason: event.reason ? safeReason(event.reason,event.type === 'session' ? 'VERIFY_FAILED' : 'REJECTED') : null }
  if (valid(seat,event.actor)) row.actor = event.actor
  if (['take','withdraw','release'].includes(event.action)) row.action = event.action
  if (event.type === 'cross-read' && ['scan','restore','inject'].includes(event.stage) &&
      ['filesRead','eventsRead','injected'].every(k=>Number.isSafeInteger(event[k])&&event[k]>=0)) {
    if (event.manual === true) row.manual = true
    Object.assign(row,{stage:event.stage,filesRead:event.filesRead,eventsRead:event.eventsRead,injected:event.injected})
  }
  if (event.type === 'recovery' && session) {
    row.rounds = Number.isSafeInteger(event.rounds) && event.rounds >= 0 && event.rounds <= 2 ? event.rounds : 0
    row.skipped = event.skipped === true
    if (Number.isSafeInteger(event.requeued)&&event.requeued>0) row.requeued = event.requeued
  }
  if (event.type === 'session' && session) {
    row.qq = session.split(':')[1]
    row.mode = modes.has(event.mode) ? event.mode : null
    row.previous = valid(seat,event.previous) ? event.previous : null
    row.next = valid(seat,event.next) ? event.next : null
    row.sameDirectory = event.sameDirectory === true
    row.backfilled = event.backfilled === true
    row.rounds = Number.isSafeInteger(event.rounds) && event.rounds >= 0 ? event.rounds : 0
    row.conflict = event.conflict === true
    if (row.reason === 'HISTORY_PARTIAL' && Number.isSafeInteger(event.omitted) && event.omitted > 0 && event.omitted <= 10)
      row.omitted = event.omitted
  }
  return row
}

export function createSuperMemoryConsoleHost({ projectRoot, isAdminRequest, agentKey, administrator, runtime, keys,
    normalize, persist, initial, clock = Date.now, onAuditError } = {}) {
  const root = path.resolve(projectRoot)
  const data = path.join(root,'SuperMemory')
  const config = path.join(data,'console.json')
  const logs = path.join(data,'logs')
  const control = path.join(data,'.control')
  const dates = path.join(control,'retirements')
  const active = () => typeof runtime === 'function' ? runtime() : runtime
  const sessions = () => {
    const list = typeof keys === 'function' ? keys() : keys
    return Array.isArray(list) ? list.filter(key=>valid(chat,key)) : []
  }
  const ensure = create => directory(root) && directory(data,create)
  const timestamp = () => {
    const at = clock()
    check(Number.isSafeInteger(at) && at >= 0)
    return at
  }
  const caller = req => {
    const token = req?.headers?.['x-agent-token']
    if (typeof token !== 'string' || !token || req.headers['x-agent-call'] !== '1') return null
    const matches = sessions().filter(k => agentKey?.(k,token) === true)
    return matches.length === 1 ? matches[0] : null
  }
  const isAdmin = req => {
    if (req?.headers?.['x-agent-call'] !== undefined || req?.headers?.['x-agent-token'] !== undefined) {
      const key = caller(req)
      return !!key && key.startsWith('private:') && administrator?.(key) === true
    }
    return isAdminRequest?.(req) === true
  }
  function readConfig() {
    const seed = typeof initial === 'function' ? initial() : initial
    const fields = Object.keys(normalize())
    const filtered = Object.fromEntries(fields.filter(k=>Object.hasOwn(seed ?? {},k)).map(k=>[k,seed[k]]))
    if (seed?.tail !== undefined) {
      filtered.takeoverTail ??= seed.tail
      filtered.replacementTail ??= seed.tail
    }
    // Detached offline hosts can persist locally. An installed bridge always
    // uses its existing config file and never consults a stale auxiliary copy.
    if (!persist && ensure(false) && regular(config)) return normalize(JSON.parse(fs.readFileSync(config,'utf8')))
    return normalize(filtered)
  }
  let lastPrune = -Infinity
  function scan(now, since) {
    const entries = []
    if (!ensure(false) || !directory(logs)) return entries
    const cutoff = now - week
    for (const name of fs.readdirSync(logs).filter(n=>logFile.test(n)).sort()) {
      const file = path.join(logs,name)
      if (!regular(file)) continue
      const start = Date.parse(name.slice(0,10)+'T00:00:00Z')
      if (!Number.isFinite(start)) continue
      if (start+86400000 <= cutoff) { fs.unlinkSync(file); continue }
      if (since === undefined && start > cutoff) continue
      const raw = fs.readFileSync(file,'utf8')
      const retained = []
      for (const line of raw.split(/\r?\n/)) {
        if (!line) continue
        let row
        try { const item=JSON.parse(line); row=project(item,item.at) } catch { continue }
        if (!row || row.at < cutoff || row.at > now) continue
        retained.push(JSON.stringify(row))
        if (row.at >= since) entries.push(row)
      }
      const text = retained.length ? retained.join('\n')+'\n' : ''
      if (!text) fs.unlinkSync(file)
      else if (text !== raw) replace(file,text)
      if (entries.length > 2000) entries.splice(0,entries.length-2000)
    }
    lastPrune = now
    return entries
  }
  function record(event) {
    try {
      const now=timestamp(), row=project(event,now)
      if (!row) return false
      ensure(true)
      directory(logs,true)
      if (now-lastPrune >= 3600000) scan(now)
      if (row.mode === 'REPLACE' && row.result === 'ok' && row.previous && row.session) {
        directory(control,true)
        directory(dates,true)
        const file=path.join(dates,row.previous+'+'+row.session.replace(':','+')+'.json')
        if (!regular(file)) replace(file,JSON.stringify({at:now}))
      }
      const file=path.join(logs,new Date(now).toISOString().slice(0,10)+'.jsonl')
      regular(file)
      fs.appendFileSync(file,JSON.stringify(row)+'\n',{mode:0o600})
      return true
    } catch {
      try { onAuditError?.('AUDIT_UNAVAILABLE') } catch {}
      return false
    }
  }
  function saveConfig(patch) {
    const previous=readConfig()
    const next=normalize({...previous,...patch})
    const rt=active()
    const pinned=rt?.consoleSettings?.() ?? previous
    // Both operations are synchronous. No claim can slip between an apply
    // and a failed disk commit. Roll back the live policy before returning.
    if (persist) check(typeof rt?.applyConsoleSettings === 'function')
    try {
      rt?.applyConsoleSettings?.(next)
      if (persist) persist(next)
      else { ensure(true); replace(config,JSON.stringify(next,null,2)+'\n') }
    } catch (error) {
      try { rt?.applyConsoleSettings?.(pinned) } finally { record({type:'config',result:'failed',reason:'PERSIST_FAILED'}) }
      throw error
    }
    record({type:'config',result:'success'})
    return next
  }
  // Browser rows carry only a revision. The live host supplies the previous
  // DSH identity, creates the successor and rotates its credentials.
  const revisions = new WeakMap(), replacing = new Set()
  function revision(rt,key,owner) {
    if (!revisions.has(rt)) revisions.set(rt,new Map())
    const rows=revisions.get(rt)
    if (rows.get(key)?.owner!==owner) rows.set(key,{owner,version:randomUUID()})
    return rows.get(key).version
  }
  function replacement(rt,key,owner,s,init,involved) {
    if (replacing.has(key)) return {blocked:'IN_PROGRESS'}
    if (typeof rt?.replaceSession!=='function' || !valid(seat,owner)) return {blocked:'UNAVAILABLE'}
    if (involved.has(owner)) return {blocked:'TAKEOVER'}
    if (init.initialization!=='已就绪' || init.processor && init.processor.code!=='AVAILABLE') return {blocked:'NOT_READY'}
    if (s.frozen || s.inbound?.gap || s.inbound?.held || s.inbound?.phase==='UNRECORDED') return {blocked:'REVIEW'}
    if (rt.basic?.busy(key)) return {blocked:'BUSY'}
    return {version:revision(rt,key,owner)}
  }
  async function replaceSession(key,version) {
    const rt=active()
    const blocked=reason=>({state:'BLOCKED',reason})
    if (!rt || !sessions().includes(key)) return blocked('UNAVAILABLE')
    const action=snapshot().sessions.find(row=>row.key===key)?.replacement
    if (!action || action.blocked) return blocked(action?.blocked??'UNAVAILABLE')
    const previous=rt.sessionOwner(key)
    if (action.version!==version || revision(rt,key,previous)!==version) return blocked('STALE')
    replacing.add(key)
    try {
      const result=await rt.replaceSession(key,previous)
      if (active()!==rt || !sessions().includes(key) || !valid(seat,result?.sessionId) ||
          previous===result.sessionId || rt.sessionOwner(key)!==result.sessionId)
        return {state:'FAILED',reason:'STALE'}
      const actual=rt.superMemory.status(key)
      if (result.status==='PAUSED' || actual.paused)
        return {state:'PAUSED',reason:safeReason(actual.paused||result.reason)}
      if (result.status!=='READY' || !actual.ready) return {state:'FAILED',reason:'VERIFY_FAILED'}
      return {state:'READY'}
    } catch (error) {
      const code=error?.message
      if (code==='REPLACEMENT_PENDING'||code==='REPLACEMENT_CONTROLLED') return blocked('TAKEOVER')
      if (code==='REPLACEMENT_BUSY'||code==='CALL_IN_PROGRESS') return blocked('BUSY')
      if (code==='STALE_BINDING'||code==='UNKNOWN_CHAT') return blocked('STALE')
      if (code==='REPLACEMENT_REVIEW'||code==='REPLACEMENT_RECONCILE') return blocked('REVIEW')
      if (code==='SUPER_RESTORE_REQUIRED'||code==='REPLACEMENT_AUTHORITY'||code==='FORBIDDEN') return blocked('NOT_READY')
      const reason=safeReason(code,'UNAVAILABLE')
      record({session:key,type:'session',mode:'REPLACE',previous,result:'failed',reason})
      return {state:'FAILED',reason}
    } finally { replacing.delete(key) }
  }
  function snapshot(only) {
    const rt=active(), list=sessions(), owners=new Map()
    for (const key of list) {
      try { const id=rt?.sessionOwner?.(key); if (id) owners.set(id,key) } catch {}
    }
    // The controller's own row normally reads 未接管. Check both ends,
    // including the waiting applicant, before offering a switch.
    const involved=new Set(), states=new Map()
    for (const [owner,key] of owners) {
      if (only&&key!==only) continue
      try {
        const s=rt.status(key)
        states.set(key,s)
        if (s.actor!==owner || s.pending || s.returnRequested) {
          involved.add(owner)
          involved.add(s.actor)
          if (s.pending) involved.add(s.pending)
        }
      } catch {}
    }
    const label=id=>owners.get(id) ?? (valid(seat,id)?id:'未知会话')
    return {enabled:!!rt,sessions:list.filter(k=>!only||only===k).map(key=>{
      const init=only ? null : initialization(rt,key)
      try {
        const s=states.get(key)
        const owner=rt.sessionOwner(key)
        check(owner&&s.actor)
        const held=owner!==s.actor
        const pending=!!s.pending
        const status=s.returnRequested?'归还中':held&&pending?'已接管，等待移交':held?'已接管':pending?'等待接管':'未接管'
        if (only) return {key,status}
        const links=[]
        if (held) links.push(label(s.actor)+' → '+key)
        if (pending) links.push(label(s.pending)+' 正在申请 → '+key)
        const queued=Number.isSafeInteger(s.queued)&&s.queued>=0?s.queued:null
        const inbound=s.inbound
        const inboundPhase=['DISCONNECTED','UNVERIFIED','UNVERIFIED_HISTORY','UNRECORDED'].includes(inbound?.phase)?inbound.phase:null
        const buffered=Number.isSafeInteger(inbound?.held)&&inbound.held>=0?inbound.held:0
        const interruptedRecovery=rt.interruptedRecovery?.(key)
        return {key,status,takeover:links.join(' · ')||null,...init,queued,held:buffered,inboundPhase,
          replacement:replacement(rt,key,owner,s,init,involved),...(interruptedRecovery?{interruptedRecovery}:{})}
      } catch { return {key,status:'不可用',...(only?{}:{takeover:null,...init,queued:null})} }
    })}
  }
  function listDeprecated() {
    if (!ensure(false)) return []
    const result=[]
    const hasDates=directory(control)&&directory(dates)
    for (const entry of fs.readdirSync(data,{withFileTypes:true})) {
      // Windows can report a junction as its target in lstat. Reject the
      // directory entry itself before looking up any metadata on the path.
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const name=entry.name
      const match=retired.exec(name)
      if (!match || !valid(seat,match[1])) continue
      const folder=path.join(data,name)
      const info=stat(folder)
      if (!info?.isDirectory() || info.isSymbolicLink()) continue
      try {
        if (fs.realpathSync.native(folder)!==folder) continue
      } catch { continue }
      const file=path.join(dates,match.slice(1).join('+')+'.json')
      let at
      if (hasDates && regular(file)) at=JSON.parse(fs.readFileSync(file,'utf8')).at
      const estimated=!Number.isSafeInteger(at)
      result.push({name,kind:match[2]==='group'?'群聊':'私聊',qq:match[3],
        abandonedAt:new Date(estimated?info.ctimeMs:at).toISOString(),estimated})
    }
    return result.sort((a,b)=>b.abandonedAt.localeCompare(a.abandonedAt))
  }
  async function recoverPaused() {
    const rt=active()
    check(typeof rt?.recoverPaused==='function')
    const result=await rt.recoverPaused()
    if(result.recovered)await rt.refresh?.()
    return result
  }
  async function resumeInterrupted(key,version) {
    const rt=active()
    if (!sessions().includes(key)||typeof rt?.resumeInterrupted!=='function')
      return {ok:false,error:'recovery-blocked',reason:'UNAVAILABLE'}
    try {
      const result=await rt.resumeInterrupted(key,version)
      record({session:key,type:'recovery',result:'ok',...result})
      return {ok:true,...result}
    } catch (error) {
      const code=String(error?.message??'').replace(/^SUPER_/,'')
      const reason=code==='STALE_WORK'?'STALE':safeReason(code)
      record({session:key,type:'recovery',result:'failed',reason})
      return {ok:false,error:'recovery-blocked',reason}
    }
  }
  async function releaseAllTakeovers() {
    const rt=active()
    check(typeof rt?.releaseAllTakeovers==='function')
    saveConfig({takeoverEnabled:false})
    try {
      const value=await rt.releaseAllTakeovers()
      record({type:'release-all',result:value.blocked||value.deferred?'partial':'success',
        reason:value.blocked?'UNAVAILABLE':value.deferred?'BUSY':null})
      return value
    } catch (e) {
      record({type:'release-all',result:'failed',reason:'UNAVAILABLE'})
      throw e
    }
  }
  return Object.freeze({
    isAdminRequest:isAdmin,sessionForRequest:caller,readConfig,saveConfig,snapshot,record,listDeprecated,releaseAllTakeovers,recoverPaused,replaceSession,resumeInterrupted,
    readLogs({since}={}) {
      const now=timestamp()
      const cutoff=Math.max(Number(since)||0,now-week)
      return {since:cutoff,entries:scan(now,cutoff)}
    }
  })
}
