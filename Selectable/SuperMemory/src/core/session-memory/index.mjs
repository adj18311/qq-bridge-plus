import { lstatSync } from 'node:fs'
import { suggestionsFor } from './advice.mjs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from './archive.mjs'
import { cell } from './state.mjs'
import { openSpecial } from './edit.mjs'

export const fingerprint=sha256
export function delta(old,now) {
  const read=Object.keys(now).filter(id=>old[id]!==now[id])
  const drop=Object.keys(old).filter(id=>!Object.hasOwn(now,id))
  return {read,drop}
}

function stamp(dir,name) {
  const f=lstatSync(join(dir,name),{bigint:true})
  if(!f.isFile()||f.isSymbolicLink()||f.nlink!==1n) throw Error('UNSAFE_SPECIAL')
  return [f.dev,f.ino,f.size,f.ctimeNs,f.mtimeNs].join(':')
}

// A single host reader can reuse verified entries only while the index and
// both file identities still match. Never return the cached entries to callers.
function verifiedBook(store) {
  const special=openSpecial(store)
  let verified,entries
  const signature=meta=>JSON.stringify([meta,stamp(store.dir,'Special.md'),stamp(store.dir,'SPECIAL_TX.json')])
  store.withLock(()=>{
    const book=special.read()
    const meta=store.manifest().special
    if(meta.hash!==book.hash)throw Error('STALE_SOURCE')
    entries=book.entries
    verified=signature(meta)
  })
  return index=>{
    const token=signature(index.special)
    if(verified!==token) {
      const read=special.read()
      if(read.hash!==index.special.hash||store.manifest().version!==index.version)
        throw Error('STALE_SOURCE')
      entries=read.entries
      verified=token
    }
    return entries
  }
}

// Only a host restoring its own target can see the unpublished tail. The
// projection API below never gains access to that data.
export function openRestoreSource(store) {
  const book=verifiedBook(store)
  function read(full,includeEvents=false) {
    return store.withLock(()=>{
      if(cell(store,'JOBS.json',null).read())throw Error('INCOMPLETE_CYCLE')
      const value=full?store.snapshot():store.position()
      const entries=book(value.index)
      const {total,seq,index:{version}}=value
      if(!full)return {version,total,seq}
      return {version,total,seq,files:value.files,pending:value.pending,
        events:includeEvents?structuredClone(entries):[]}
    })
  }
  return Object.freeze({snapshot:includeEvents=>read(true,includeEvents),position:()=>read(false)})
}

// Only the trusted host sees materialized records. A consumer gets the projected
// delta, never a file path or the publisher's raw snapshot.
export function openSource(store) {
  const book=verifiedBook(store)
  let entries
  function inspect() {
    if(cell(store,'JOBS.json',null).read()) throw Error('INCOMPLETE_CYCLE')
    const index=store.manifest()
    entries=book(index)
    const items={}
    for(const a of index.archives) items['batch:'+a.batch]=a.sha256
    for(const [id,hash] of Object.entries(index.special.entries)) items['event:'+id]=hash
    return {key:store.key, version:index.version, every:store.settings.every, items,
      ...(store.superBot?{ranges:index.archives.map(({start,end,batch})=>({start,end,batch}))}:{}),
      first:index.archives[0]?.batch??0,last:index.archives.at(-1)?.batch??0}
  }
  function materialize(expected,selected) {
    if(!isDeepStrictEqual(inspect(),expected)) throw Error('STALE_SOURCE')
    const units=selected??new Set(Object.keys(expected.items))
    const batches=new Set()
    for(const unit of units) {
      if(!Object.hasOwn(expected.items,unit))throw Error('STALE_SOURCE')
      if(unit.startsWith('batch:'))batches.add(Number(unit.slice(6)))
    }
    const rows=batches.size?store.selectArchives(batches).map(record=>({id:'round:'+record.no,record})):[]
    const events=entries.filter(e=>units.has('event:'+e.id))
      .map(e=>({id:'event:'+e.id,record:structuredClone(e)}))
    if(!isDeepStrictEqual(inspect(),expected)) throw Error('STALE_SOURCE')
    return [...suggestionsFor(store,rows),...events]
  }
  // Pin just the final manifest check and the reader's local commit. The
  // review and the consumer always run outside this publisher lock. Competing
  // store handles fail with MEMORY_BUSY instead of waiting on opposite locks.
  const commitIfCurrent=(expected,commit)=>store.withLock(()=>
    isDeepStrictEqual(inspect(),expected)&&commit())
  return Object.freeze({key:store.key,inspect:()=>store.withLock(inspect),commitIfCurrent,
    materialize:(expected,selected)=>store.withLock(()=>materialize(expected,selected))})
}
