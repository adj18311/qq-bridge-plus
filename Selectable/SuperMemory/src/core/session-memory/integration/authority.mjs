// Keep this database outside the tree containing the restorable chat files.
// Its enrollment ID / minimum revision must come from the trusted operator.
import {insideInstallation} from '../roots.mjs'
import { DatabaseSync } from 'node:sqlite'
import { closeSync,lstatSync,openSync,realpathSync } from 'node:fs'
import { relative,sep,isAbsolute,join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../archive.mjs'
import { identity } from '../config.mjs'

const insist=ok=>{if(!ok)throw Error('AUTHORITY_INVALID')}
const signature=parts=>sha256(JSON.stringify(parts))
const valid=key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)
const trusted=new WeakSet()
const natural=n=>Number.isSafeInteger(n)&&n>=0
function target(raw){
  const [sid,kind,qq]=raw.split(':')
  insist(identity({sid,kind,qq})===raw)
  return raw
}
function nonempty(s){insist(typeof s==='string'&&!!s.trim());return s}
// A grant references the exact display fields or the exact public projection.
// Nothing in this module promotes a model's statement into independent approval.
export const permission=Object.freeze({
  person:({target:key,source,personKey,round,basis,expiresAt,label,relationship,impression})=>{
    insist(natural(round)&&round>0&&natural(expiresAt))
    return signature(['person',target(key),target(source),nonempty(personKey),round,nonempty(basis),
      expiresAt,label??null,relationship??null,impression??null])
  },
  event:(to,text)=>signature(['event',target(to),nonempty(text)]),
  share:(from,to,ref,text)=>signature(['share',target(from),target(to),nonempty(ref),nonempty(text)]),
  context:(to,actor)=>signature(['context',target(to),nonempty(actor)])
})
function separate(a,b){
  const rel=relative(a,b)
  return isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)
}
function dir(root){
  insist(insideInstallation(root))
  const st=lstatSync(root)
  insist(st.isDirectory()&&!st.isSymbolicLink()&&realpathSync.native(root)===root)
  return root
}
function file(path){
  const st=lstatSync(path,{bigint:true,throwIfNoEntry:false})
  if(!st)return
  insist(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&realpathSync.native(path)===path)
  return [st.dev,st.ino,st.birthtimeNs].join(':')
}
function checkedScope(scope){
  insist(Array.isArray(scope)&&scope.length>0&&scope.length<=256)
  const roster=scope.map(target)
  for(const part of [s=>s.split(':')[0],s=>s.slice(s.indexOf(':')+1)])
    insist(new Set(roster.map(part)).size===roster.length)
  return Object.freeze(roster)
}
function provision({directory,memoryRoot,scope,create=false,anchor},assign){
  dir(directory);dir(memoryRoot)
  insist(separate(directory,memoryRoot)&&separate(memoryRoot,directory))
  const roster=checkedScope(scope),stamp=signature(roster),path=join(directory,'authority.db')
  const verifyPath=()=>{
    dir(directory)
    for(const extension of ['-journal','-wal','-shm'])file(path+extension)
    return file(path)
  }
  if(create===true){
    insist(anchor===undefined&&!verifyPath())
    for(const suffix of ['-journal','-wal','-shm'])insist(!file(path+suffix))
    closeSync(openSync(path,'wx',0o600))
  }else insist(create===false&&typeof anchor?.id==='string'&&natural(anchor.revision))
  const node=verifyPath()
  insist(node)
  const db=new DatabaseSync(path,{timeout:1500,allowExtension:false,enableDoubleQuotedStringLiterals:false})
  assign(db)
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
  insist(db.prepare('PRAGMA quick_check').get().quick_check==='ok')
  if(create) {
    db.exec('BEGIN IMMEDIATE;'+
      'CREATE TABLE meta (n INTEGER PRIMARY KEY CHECK(n=1), id TEXT NOT NULL, scope TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL) STRICT;'+
      'CREATE TABLE rights (key TEXT PRIMARY KEY, issued INTEGER NOT NULL, withdrawn INTEGER) STRICT;'+
      'CREATE TABLE pins (key TEXT PRIMARY KEY, seat INTEGER NOT NULL, target INTEGER NOT NULL, version TEXT NOT NULL, retired INTEGER NOT NULL) STRICT')
    const enrollment=randomUUID()
    db.prepare('INSERT INTO meta VALUES(1,?,?,0,?)').run(enrollment,stamp,signature([enrollment,stamp,0,[]]))
    db.exec('COMMIT')
  }
  let closed=false
  const get=db.prepare('SELECT id, scope, revision,digest FROM meta WHERE n=1')
  const entries=db.prepare('SELECT key,issued,withdrawn FROM rights ORDER BY key')
  const version=db.prepare('PRAGMA data_version')
  const digest=revision=>signature([id,stamp,revision,entries.all()])
  const id=create?get.get().id:anchor.id
  let floor=create?0:anchor.revision,verified
  function live(){
    insist(!closed&&file(path)===node)
    const generation=version.get().data_version,row=get.get()
    insist(row?.id===id&&row.scope===stamp&&natural(row.revision)&&row.revision>=floor)
    if(generation!==verified){
      insist(row.digest===digest(row.revision)&&generation===version.get().data_version)
      verified=generation
    }
    floor=row.revision
    return {id,revision:floor}
  }
  live()
  function write(fn){
    insist(verifyPath()===node)
    db.exec('BEGIN IMMEDIATE')
    try{
      const result=fn(live())
      insist(file(path)===node)
      db.exec('COMMIT')
      return result
    }catch{
      if(db.isTransaction)db.exec('ROLLBACK')
      throw Error('AUTHORITY_CONFLICT')
    }
  }
  const allowed=db.prepare('SELECT withdrawn FROM rights WHERE key=?')
  function change({expected,grant=[],revoke=[]}){
    insist(Array.isArray(grant)&&Array.isArray(revoke))
    const all=[...grant,...revoke]
    insist(all.length>0&&all.length<=8192&&all.every(valid)&&new Set(all).size===all.length)
    return write(before=>{
      insist(isDeepStrictEqual(expected,before))
      const revision=before.revision+1
      insist(natural(revision))
      const withdraw=db.prepare('UPDATE rights SET withdrawn=? WHERE key=? AND withdrawn IS NULL')
      const add=db.prepare('INSERT INTO rights VALUES(?,?,NULL)')
      for(const token of revoke)insist(withdraw.run(revision,token).changes===1)
      for(const token of grant)add.run(token,revision)
      insist(db.prepare('UPDATE meta SET revision=?,digest=? WHERE n=1').run(revision,digest(revision)).changes===1)
      return {id,revision}
    })
  }
  const record=db.prepare('SELECT * FROM pins WHERE key=?')
  function decode(row,contextId){
    if(!row)return
    const [sessionId]=roster[row.seat].split(':'),[,kind,qq]=roster[row.target].split(':')
    return {contextId,key:kind+':'+qq,kind,seat:'S'+(row.seat+1),target:'S'+(row.target+1),
      sessionId,version:JSON.parse(row.version)}
  }
  function pin(row){
    const {contextId,version}=row,key=sha256(nonempty(contextId))
    insist(contextId.length<=256&&(natural(version)||typeof version==='string'&&version.length<=256))
    const seat=Number(row.seat.slice(1))-1,destination=Number(row.target.slice(1))-1
    insist(roster[seat]&&roster[destination]&&isDeepStrictEqual(row,decode({seat,target:destination,
      version:JSON.stringify(version)},contextId)))
    live()
    const old=record.get(key)
    if(old){
      insist(old.retired===0&&isDeepStrictEqual(decode(old,contextId),row))
      return row
    }
    return write(()=>{
      db.prepare('INSERT INTO pins VALUES(?,?,?,?,0)').run(key,seat,destination,JSON.stringify(version))
      return row
    })
  }
  // Each scoped review can touch hundreds of text fragments. Compare the
  // enrollment, generation, permission and existing pin in ONE SQLite snapshot
  // after the trusted callback. Never cache a verdict across callbacks.
  const resolveGrant=db.prepare(
    'SELECT m.id,m.scope,m.revision,r.key AS permitted,p.key AS pinned,p.seat,p.target,p.version,p.retired '+
    'FROM meta m LEFT JOIN rights r ON r.key=? AND r.withdrawn IS NULL LEFT JOIN pins p ON p.key=? WHERE m.n=1')
  function context(expected,row){
    const {contextId,version}=row
    const seat=Number(row.seat.slice(1))-1,destination=Number(row.target.slice(1))-1
    insist(roster[seat]&&roster[destination]&&(natural(version)||typeof version==='string'&&version.length<=256)&&
      (contextId===undefined||nonempty(contextId).length<=256)&&
      isDeepStrictEqual({...row,contextId},decode({seat,target:destination,version:JSON.stringify(version)},contextId)))
    const token=permission.context(roster[destination],row.sessionId)
    const key=contextId===undefined?null:sha256(contextId)
    insist(!closed&&file(path)===node)
    const current=resolveGrant.get(token,key)
    insist(current?.id===id&&current.scope===stamp&&natural(current.revision)&&current.revision>=floor)
    if(current.id!==expected.id||current.revision!==expected.revision)return null
    // A second writer can retire a pin without changing the rights revision.
    if(!current.permitted)return null
    if(current.pinned)insist(current.retired===0&&isDeepStrictEqual(decode(current,contextId),row))
    if(!key||current.pinned)return row
    return write(anchor=>{
      insist(isDeepStrictEqual(anchor,expected)&&allowed.get(token)?.withdrawn===null)
      db.prepare('INSERT INTO pins VALUES(?,?,?,?,0)').run(key,seat,destination,JSON.stringify(version))
      return row
    })
  }
  const api=Object.freeze({context,
    anchor:live,change,check:(root,list)=>{live();insist(memoryRoot===root&&isDeepStrictEqual(list,roster))},
    allowed(token){
      insist(valid(token))
      const {revision}=live(),right=allowed.get(token)
      return right?.withdrawn===null&&revision===live().revision
    },
    pin,original(contextId){live();return decode(record.get(sha256(nonempty(contextId))),contextId)},
    retire(row){return write(()=>{
      const key=sha256(nonempty(row.contextId))
      insist(isDeepStrictEqual(decode(record.get(key),row.contextId),row))
      insist(db.prepare('UPDATE pins SET retired=1 WHERE key=?').run(key).changes===1&&record.get(key)?.retired===1)
    })},
    close(){if(!closed){closed=true;db.close()}}
  })
  trusted.add(api)
  return api
}
export function openAuthority(options){
  let db
  try{return provision(options,value=>{db=value})}
  catch{try{db?.close()}catch{}throw Error('AUTHORITY_UNAVAILABLE')}
}
export function assertAuthority(db,root,scope){
  insist(trusted.has(db))
  db.check(root,scope)
}
