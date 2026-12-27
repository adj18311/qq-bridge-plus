import { isDeepStrictEqual } from 'node:util'
import { checkStagePair } from './continuity/super-files.mjs'
import { cell } from './state.mjs'
import { cfg } from './config.mjs'
import { sha256 } from './archive.mjs'
import { parseSpecial, specialText } from './special.mjs'

const file='Special.md'
const journal='SPECIAL_TX.json'

export function edit(old,change,limit=cfg.maxBytes) {
  if(!change || Object.keys(change).length!==1 || !(change.put || change.remove))
    throw Error('BAD_EDIT')
  const id=change.put?.id??change.remove
  const entries=structuredClone(old)
  const i=entries.findIndex(e=>e.id===id)
  if(change.put) {
    if(i<0) entries.push(structuredClone(change.put))
    else entries[i]=structuredClone(change.put)
  } else {
    if(i<0) throw Error('MISSING_EVENT')
    entries.splice(i,1)
  }
  const text=specialText(entries)
  if(Buffer.byteLength(text)>limit) throw Error('SPECIAL_LIMIT 请先整理或合并已有事件，原文件保持不变')
  return {entries,text}
}

export function planEdits(current,changes,key,limit) {
  let {entries,maxId}=current
  if(!Array.isArray(changes)) throw Error('BAD_EDITS')
  const touched=new Set()
  for(const c of changes) {
    const id=c.put?.id??c.remove
    if(touched.has(id)) throw Error('DUPLICATE_EVENT')
    touched.add(id)
    if(c.put) {
      if(c.put.source!==key) throw Error('BAD_EVENT_SOURCE')
      if(c.put.scope==='private'&&key.split(':')[1]!=='private')throw Error('BAD_EVENT_SCOPE')
      const prior=entries.find(e=>e.id===c.put.id)
      if(prior && !prior.parts[4].trim() && c.put.parts?.[4]?.trim()) throw Error('APPEND_ECHO')
      if(prior && prior.at!==c.put.at) throw Error('OCCURRED_AT_IS_FIXED')
      if(!prior) {
        const id=Number(c.put.id.slice(3))
        if(id<=maxId) throw Error('REUSED_EVENT')
        maxId=id
      }
    }
    ;({entries}=edit(entries,c,Infinity))
  }
  const text=specialText(entries,current.managed)
  // Lowering the quota must still permit a user-approved removal-only
  // operation. A combined edit cannot use a deletion to hide new content.
  const reducing=current.managed&&entries.length<current.entries.length&&
    changes.every(c=>c.remove&&!c.put)&&Buffer.byteLength(text)<Buffer.byteLength(specialText(current.entries,true))
  if(!reducing&&Buffer.byteLength(text)>limit) throw Error('SPECIAL_LIMIT 请先整理或合并已有事件，原文件保持不变')
  return {entries,maxId,text,...(reducing?{reducing:true}:{})}
}

function metadata(text,key,version,maxId,removed=[]) {
  const entries=parseSpecial(text,key)
  const last=Number(entries.at(-1)?.id.slice(3)??0)
  if(!Number.isSafeInteger(version)||version<1||!Number.isSafeInteger(maxId)||maxId<last)
    throw Error('SPECIAL_INDEX')
  const hashes=Object.fromEntries(entries.map(e=>[e.id,sha256(specialText([e]))]))
  if(!Array.isArray(removed)||removed.some(t=>!/^SP-\d{6,15}$/.test(t.id)||
    !Number.isSafeInteger(t.version)||t.version>version||t.version<1||
    Object.keys(t).length!==2||Object.hasOwn(hashes,t.id))) throw Error('BAD_TOMBSTONE')
  return {version,maxId,removed,hash:sha256(text),entries:hashes}
}

// One synchronous writer per bound target. Journal contains hashes, never a
// second plaintext copy of the file. Only the old or the new digest is valid.
export function openSpecial(store,{fault=()=>{}}={}) {
  const key=store.key
  const format=store.superBot?{managed:true}:{}
  const anchor=meta=>sha256(JSON.stringify([key,meta??null]))
  const commit=meta=>store.writeText(journal,JSON.stringify({committed:anchor(meta)}))
  function settle() {
    const raw=store.readText(journal)
    const current=store.manifest().special
    if(raw===null && !current) return
    const {before,after,owner,digest,committed}=JSON.parse(raw??'{}')
    if(committed || !after) {
      if(committed!==anchor(current)) throw Error('SPECIAL_ANCHOR')
      return
    }
    if(owner!==key || sha256(JSON.stringify([owner,before,after]))!==digest)
      throw Error('SPECIAL_JOURNAL')
    const now=store.readText(file)
    if(now!==null && sha256(now)===after.hash) {
      if(!isDeepStrictEqual(metadata(now,key,after.version,after.maxId,after.removed),after))
        throw Error('SPECIAL_MANIFEST')
      if(!isDeepStrictEqual(current,after)) {
        if((current?.hash??null)!==before) throw Error('STALE_SPECIAL')
        store.updateIndex({special:after})
      }
    } else if((now===null?null:sha256(now))!==before || (current?.hash??null)!==before)
      throw Error('SPECIAL_JOURNAL_CONFLICT')
    commit(store.manifest().special)
  }
  function publish(before,text,after,reducing=false) {
    if(!reducing&&(before!==null||!store.superBot)&&Buffer.byteLength(text)>store.settings.maxBytes) throw Error('SPECIAL_LIMIT 请先整理或合并已有事件，原文件保持不变')
    const digest=sha256(JSON.stringify([key,before,after]))
    store.writeText(journal,JSON.stringify({owner:key,before,after,digest}))
    fault('prepared')
    if(before===null&&store.superBot)store.initializeSpecial(text)
    else if(reducing)store.reduceSpecial(before,text)
    else store.writeText(file,text)
    fault('written')
    store.updateIndex({special:after})
    fault('indexed')
    commit(after)
  }
  function read() {
    settle()
    const existing=store.manifest().special
    let text=store.readText(file)
    if(!existing) {
      if(text!==null) throw Error('UNREGISTERED_SPECIAL')
      text=specialText([],format.managed)
      publish(null,text,metadata(text,key,1,0))
    }
    if(text===null || (!store.superBot&&Buffer.byteLength(text)>store.settings.maxBytes)) throw Error('SPECIAL_FILE')
    const meta=store.manifest().special
    if(!isDeepStrictEqual(metadata(text,key,meta.version,meta.maxId,meta.removed),meta))
      throw Error('SPECIAL_INTEGRITY')
    return {...meta,...format,entries:parseSpecial(text,key)}
  }
  function apply(version,changes) {
    const job=cell(store,'JOBS.json',null).read()
    if(job && !(job.selected?.special==='updated' && job.selected.version===version &&
        isDeepStrictEqual(job.selected.changes,changes))) throw Error('INCOMPLETE_CYCLE')
    const current=read()
    if(version!==current.version) throw Error('STALE_SPECIAL')
    const {entries,maxId,text,reducing}=planEdits(current,changes,key,store.settings.maxBytes)
    if(current.hash===sha256(text)) return current
    // Recent deletion markers carry no text. Older readers reconcile by ID-set
    // difference, even after this short history has rotated.
    const active=new Set(entries.map(e=>e.id))
    const deleted=current.entries.filter(e=>!active.has(e.id))
      .map(e=>({id:e.id,version:current.version+1}))
    const after=metadata(text,key,current.version+1,maxId,[...current.removed,...deleted].slice(-128))
    publish(current.hash,text,after,reducing)
    return {...after,...format,entries}
  }
  function inherit(source) {
    checkStagePair(source,store)
    if(store.manifest().special||store.readText(journal)!==null||store.readText(file)!==null||
        !source.manifest().special)throw Error('SUPER_STAGE_NOT_EMPTY')
    const old=openSpecial(source).read()
    const entries=old.entries.map(event=>{
      const next={...event,source:key}
      const ref=event.related_memory_id
      if(ref?.source===source.key)next.related_memory_id={...ref,source:key}
      return next
    })
    const text=specialText(entries,true)
    publish(null,text,metadata(text,key,old.version,old.maxId,old.removed))
    const restored=read()
    if(!isDeepStrictEqual(restored.entries,entries))throw Error('SUPER_STAGE_MISMATCH')
    return restored
  }
  return Object.freeze({
    ...(store.superBot?{inherit:source=>source.withLock(()=>store.withLock(()=>inherit(source)))}:{}),
    read:()=>store.withLock(read),
    apply:(version,changes)=>store.withLock(()=>apply(version,changes))
  })
}
