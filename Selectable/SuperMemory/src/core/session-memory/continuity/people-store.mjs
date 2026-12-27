// The host keeps current claims in the owning session, separate from the
// chat's archive index and its bounded lookup path. Only writers take the
// store lock. Recognition can run while another handle holds that lock.
import { randomUUID } from 'node:crypto'
import {
  closeSync,constants,fstatSync,fsyncSync,lstatSync,openSync,readSync,realpathSync,
  renameSync,unlinkSync,writeFileSync
} from 'node:fs'
import {validStorePath} from './super-files.mjs'
import { dirname,isAbsolute,join,relative } from 'node:path'
import { sha256 } from '../archive.mjs'

const check=ok=>{if(!ok)throw Error('PEOPLE_INTEGRITY')}
const stat=path=>lstatSync(path,{bigint:true,throwIfNoEntry:false})
const limit=1024*1024
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
function stamp(s){
  if(!s)return null
  check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n)
  return [s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size].join(':')
}
function directory(path){
  const s=stat(path)
  check(s?.isDirectory()&&!s.isSymbolicLink())
  return [s.dev,s.ino,s.birthtimeNs].join(':')
}
function load(path,id){
  const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
  try{
    const info=fstatSync(fd,{bigint:true})
    check(stamp(info)===id&&info.size<=limit)
    const data=Buffer.alloc(Number(info.size))
    for(let pos=0;pos<data.length;){
      const n=readSync(fd,data,pos,data.length-pos,pos)
      check(n>0)
      pos+=n
    }
    check(stamp(fstatSync(fd,{bigint:true}))===id&&stamp(stat(path))===id)
    return utf8.decode(data)
  }finally{closeSync(fd)}
}

function publish(path,text,current){
  check(Buffer.byteLength(text)<=limit)
  const temp=path+'.'+randomUUID()+'.tmp'
  const fd=openSync(temp,'wx',0o600)
  let done=false
  try{
    try{writeFileSync(fd,text,'utf8');fsyncSync(fd)}finally{closeSync(fd)}
    const id=stamp(stat(temp))
    check(load(temp,id)===text)
    for(let delay=2;;delay*=2){
      current()
      check(stamp(stat(temp))===id)
      try{renameSync(temp,path);break}
      catch(error){
        // A Windows reader may briefly block replacement. Never unlink the
        // existing file to make a replacement succeed.
        if(process.platform!=='win32'||delay>64||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,delay)
      }
    }
    done=true
    if(process.platform!=='win32'){
      const parent=openSync(dirname(path),'r')
      try{fsyncSync(parent)}finally{closeSync(parent)}
    }
  }finally{if(!done&&stamp(stat(temp)))unlinkSync(temp)}
}

const envelope=(key,version,entries)=>({schema:1,key,version,entries})
const seal=data=>sha256(JSON.stringify(data))
const encode=data=>JSON.stringify({...data,checksum:seal(data)})+'\n'

export function openPeopleFile(store,validate){
  const {key,dir,withLock,manifest}=store
  check(isAbsolute(dir)&&validStorePath(dir,key)&&!relative(dir,realpathSync.native(dir)))
  const path=join(dir,'PEOPLE.json'),owner=join(dir,'OWNER.md'),binding=join(dir,'MEMORY_BINDING.json')
  const root=dirname(dir),rootId=directory(root),dirId=directory(dir)
  const ownerId=stamp(stat(owner)),bindingId=stamp(stat(binding))
  function guard(){
    check(bindingId&&directory(root)===rootId&&directory(dir)===dirId&&
      stamp(stat(owner))===ownerId&&stamp(stat(binding))===bindingId)
  }
  // Pin the files the existing store checks for registration and ownership.
  withLock(()=>{check(manifest().key===key);guard()})
  let cache
  function read(){
    guard()
    const id=stamp(stat(path))
    if(cache?.id===id)return cache
    check(id||!cache)
    const text=id?load(path,id):null
    const {version,entries}=id?JSON.parse(text):{version:0,entries:[]}
    const data=envelope(key,version,entries),checksum=seal(data)
    check(Number.isSafeInteger(version)&&version>=(id?1:0)&&Array.isArray(entries)&&
      (!id||text===encode(data))&&(!cache||version>cache.version||checksum===cache.checksum))
    const people=new Map(),expiries=[]
    for(const entry of entries){
      const record=validate(entry)
      check(!people.has(record.personKey))
      people.set(record.personKey,record)
      expiries.push(record.expiresAt)
    }
    expiries.sort((a,b)=>a-b)
    guard()
    check(stamp(stat(path))===id)
    return cache={id,version,checksum,people,expiries}
  }
  function commit(before,next){
    const version=before.version+1
    check(Number.isSafeInteger(version))
    const data=envelope(key,version,[...next.values()]),text=encode(data)
    return withLock(()=>{
      check(manifest().key===key)
      const current=()=>{if(read().checksum!==before.checksum)throw Error('STALE_PEOPLE')}
      current()
      publish(path,text,current)
      // Pin our own successful publication immediately. A deletion before
      // the next callback must never look like a fresh version-zero store.
      check(read().checksum===seal(data))
      return version
    })
  }
  return {read,commit}
}
