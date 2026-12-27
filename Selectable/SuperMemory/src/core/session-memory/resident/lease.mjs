// A private lifetime lease, separate from the per-transaction store locks.
// Do not take over a live writer on a timer. Unknown owners require review.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { insideInstallation } from '../roots.mjs'
export { project } from '../roots.mjs'
import { lstatSync,mkdirSync,readdirSync,renameSync,rmdirSync,unlinkSync,writeFileSync } from 'node:fs'

const stat=p=>lstatSync(p,{throwIfNoEntry:false})
const busy=()=>{throw Error('RESIDENT_BUSY')}
export function residentRoot(input){
  if(!insideInstallation(input,'allocate'))throw Error('BAD_RESIDENT_ROOT')
  mkdirSync(input,{recursive:true})
  if(!insideInstallation(input))throw Error('BAD_RESIDENT_ROOT')
  return input
}
function empty(p){
  try{rmdirSync(p)}catch(e){if(!['ENOENT','EEXIST','ENOTEMPTY'].includes(e.code))throw e}
}
function clearOrphan(p){
  const info=stat(p)
  if(!info)return
  if(!info.isDirectory()||info.isSymbolicLink())busy()
  const files=readdirSync(p)
  if(!files.length)return empty(p)
  const m=/^([1-9]\d{0,9})-([0-9a-f-]{36})$/.exec(files[0])
  if(!m||files.length!==1)busy()
  const marker=join(p,files[0]),record=stat(marker)
  if(!record?.isFile()||record.nlink!==1||record.size!==0||record.isSymbolicLink())busy()
  try{process.kill(Number(m[1]),0);busy()}catch(e){if(e.code!=='ESRCH')busy()}
  try{unlinkSync(marker)}catch(e){if(e.code!=='ENOENT')throw e}
  empty(p)
}
export function acquireResident(root){
  const path=join(root,'.resident-lock'),name=process.pid+'-'+randomUUID(),stage=path+'.'+name
  clearOrphan(path)
  mkdirSync(stage)
  try{
    writeFileSync(join(stage,name),'',{flag:'wx'})
    // A Windows reader of the new marker can temporarily prevent renaming
    // its directory. Only retry our unpublished lease, never a live owner.
    for(let delay=2;;delay*=2){
      try{renameSync(stage,path);break}
      catch(error){
        if(process.platform!=='win32'||delay>64||
           !['EPERM','EACCES','EBUSY'].includes(error.code)||stat(path))throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,delay)
        const marker=stat(join(stage,name))
        if(stat(path)||!marker?.isFile()||marker.nlink!==1||marker.size!==0)throw error
      }
    }
  }catch{
    if(stat(join(stage,name))?.isFile())unlinkSync(join(stage,name))
    empty(stage)
    busy()
  }
  const marker=join(path,name)
  const owned=()=>{const info=stat(path);return !!info?.isDirectory()&&!info.isSymbolicLink()&&stat(marker)?.isFile()===true}
  return {owned,release(){
    if(!owned())throw Error('RESIDENT_LEASE_LOST')
    unlinkSync(marker)
    empty(path)
  }}
}
