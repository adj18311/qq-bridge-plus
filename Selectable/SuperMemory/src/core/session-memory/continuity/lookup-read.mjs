// A narrow read-only view of the store's on-disk format. The usual readers
// also recover pending publications and hydrate *all* retained archives. Here
// a pending publication is unavailable until the normal writer settles it.
import { closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync } from 'node:fs'
import {validStorePath} from './super-files.mjs'
import { isAbsolute,join,relative } from 'node:path'
import { archiveName,checkRows,decodeArchive,sha256 } from '../archive.mjs'
import { cell } from '../state.mjs'
import { validateLayout } from '../store.mjs'

const check=ok=>{if(!ok)throw Error('ARCHIVE_UNAVAILABLE')}
const hash=value=>sha256(JSON.stringify(value))
const natural=n=>Number.isSafeInteger(n)&&n>=0
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value)
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const stat=path=>lstatSync(path,{bigint:true,throwIfNoEntry:false})
function stamp(s){
  if(!s)return null
  check(s.isFile()&&s.nlink===1n&&!s.isSymbolicLink())
  return [s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size].join(':')
}
function file(path,limit,optional=false){
  const s=stat(path)
  check(s?s.size<=limit:optional)
  return {path,stamp:stamp(s),bytes:Number(s?.size??0)}
}
function unchanged(files){
  for(const f of files)check(stamp(stat(f.path))===f.stamp)
}
function read(f){
  if(!f.stamp)return null
  const fd=openSync(f.path,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
  try{
    const verify=()=>check(stamp(fstatSync(fd,{bigint:true}))===f.stamp)
    verify()
    const buffer=Buffer.alloc(f.bytes)
    for(let at=0;at<buffer.length;){
      const count=readSync(fd,buffer,at,buffer.length-at,at)
      check(count>0)
      at+=count
    }
    verify()
    unchanged([f])
    return utf8.decode(buffer)
  }finally{closeSync(fd)}
}
function load(f,key){
  const raw=read(f),{checksum,...data}=JSON.parse(raw)
  check(data.schema===1&&data.key===key&&checksum===hash(data)&&
    raw===JSON.stringify({...data,checksum},null,2)+'\n')
  return data
}
function history(list,limit){
  return Array.isArray(list)&&list.length<=limit&&list.every(pair=>
    Array.isArray(pair)&&pair.length===2&&pair.every(digest))
}

function claimed(owner){
  if(!owner.stamp)return null
  // withLock has already verified the unique header, folder, session and
  // trusted owner. Compare that exact scalar with both sealed data files.
  const lines=read(owner).replace(/^\uFEFF/,'').split(/\r?\n/u)
  const field=lines.slice(1,lines.indexOf('---',1)).find(line=>line.startsWith('owner:'))
  const raw=field.slice('owner:'.length).trim()
  return raw.startsWith('"')?JSON.parse(raw):raw
}

function inspect(store,binding,owner){
  const {dir,key,settings:{tail}}=store
  const registration=file(join(dir,'MEMORY_BINDING.json'),4096)
  // Includes one digest for every special event. This metadata budget is
  // independent of the two archives' shared 64 KiB content limit.
  const index=file(join(dir,'MEMORY_INDEX.json'),512*1024)
  const journal=file(join(dir,'PENDING.json'),65536)
  const handoff=file(join(dir,'HANDOFF.json'),4096)
  const jobs=file(join(dir,'JOBS.json'),4096,true)
  const files=[owner,registration,index,journal,handoff,jobs]
  const cells={key,readText:name=>read(name==='HANDOFF.json'?handoff:jobs)}
  const grant=cell(cells,'HANDOFF.json',null).read()
  const modes=binding.actor===key.split(':')[0]?['restart','release']:['take']
  check(grant?.actor===binding.actor&&grant.epoch===binding.epoch&&modes.includes(grant.mode)&&
    typeof grant.nonce==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(grant.nonce)&&
    cell(cells,'JOBS.json',null).read()===null)
  const config=load(registration,key),state=load(journal,key)
  const {total,seq,pending,seen,messages}=state
  const name=claimed(owner)
  const {every,keep}=store.superBot?config:store.settings
  check(natural(every)&&every>0&&natural(keep)&&keep>0&&!state.rotation&&(!state.layout||store.superBot))
  check(config.ready===true&&[config,state].every(r=>r.every===every&&r.keep===keep&&r.claimed===name))
  check(natural(total)&&natural(seq)&&state.evict===null&&Array.isArray(pending)&&pending.length<(state.layout?.every??every)&&
    history(seen,32)&&seen.length===Math.min(total,32)&&history(messages,128))
  if(pending.length){
    checkRows(key,pending)
    check(pending.at(-1).no===total&&pending.at(-1).input.at(-1).seq===seq)
  }
  const {archives,version}=load(index,key),batch=state.layout?.batch??(total-pending.length)/every
  check(natural(batch)&&natural(version)&&version>=batch&&Array.isArray(archives)&&
    (store.superBot||archives.length<=32)&&state.archivesHash===hash(archives))
  if(state.layout)validateLayout(archives,state.layout,total-pending.length)
  else check(archives.length===Math.min(batch,keep))
  if(!state.layout)for(const [i,e] of archives.entries()){
    const n=batch-archives.length+i+1
    check(e.batch===n&&e.start===(n-1)*every+1&&e.end===n*every&&e.file===archiveName(n)&&digest(e.sha256))
  }
  check(binding.first<=Math.min(Math.max(1,total-tail+1),archives.at(-1)?.start??1))
  unchanged(files)
  return {archives,files}
}

// Host-internal only. The caller binds a synchronous authorization check
// to this grant. No external callback runs inside the filesystem lock.
export function openArchiveReader(source,grant,authorized){
  // The caller may reuse both option objects after opening another view.
  // Only immutable scalars and the original store's lock enter this reader.
  const {target,actor,epoch,version,first}=grant
  const binding=Object.freeze({target,actor,epoch,version,first})
  const {dir,key,withLock,settings:{every,keep,tail}}=source
  const store={dir,key,superBot:source.superBot,settings:{every,keep,tail}}
  check(typeof authorized==='function'&&key===target&&isAbsolute(dir)&&validStorePath(dir,key)&&
    typeof actor==='string'&&natural(epoch)&&epoch>0&&natural(first)&&first>0&&
    (natural(version)||typeof version==='string'&&version.length<=256&&!!version.trim()))
  const lock=join(dir,'.memory-lock')
  function locked(fn){
    check(authorized(binding)===true&&!relative(dir,realpathSync.native(dir)))
    // Never inherit the store's reentrant shortcut around the owner guard.
    check(!stat(lock))
    const owner=file(join(dir,'OWNER.md'),8192,true)
    return withLock(()=>{
      check(stat(lock)?.isDirectory())
      unchanged([owner])
      return fn(owner)
    })
  }
  const {archives,files}=locked(owner=>inspect(store,binding,owner))
  return (from,to)=>locked(()=>{
    check(natural(from)&&natural(to)&&from>0&&to>=from&&to-from<4&&to<binding.first)
    unchanged(files)
    const entries=archives.filter(e=>e.start<=to&&e.end>=from)
    if(!entries.length||entries[0].start>from||entries.at(-1).end<to)entries.length=0
    check(entries.length<=2&&(!entries.length||entries.at(-1).end-entries[0].start<16))
    const selected=entries.map(e=>file(join(dir,'memories',archiveName(e.batch)),65536))
    check(selected.reduce((sum,f)=>sum+f.bytes,0)<=65536)
    const full=entries.flatMap((e,i)=>decodeArchive(key,e,read(selected[i])))
    checkRows(key,full)
    const rows=full.filter(r=>r.no>=from&&r.no<=to)
    if(entries.length)check(rows.length===to-from+1)
    // Recheck file identities and high-resolution change stamps after each
    // callback, without loading another copy or touching unrelated archives.
    const watched=[...files,...selected]
    unchanged(watched)
    return {rows,verify:()=>locked(()=>unchanged(watched))}
  })
}
