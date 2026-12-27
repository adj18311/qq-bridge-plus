// Only trusted host code derives these names. Do not accept paths from chat.
import {insideInstallation} from '../roots.mjs'
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync} from 'node:fs'
import {basename,dirname,isAbsolute,join,resolve} from 'node:path'
import {identity,assertQQ,assertSid} from '../config.mjs'
import {sha256} from '../archive.mjs'

export const retired='+已废弃，勿读'
export const exists=path=>lstatSync(path,{throwIfNoEntry:false,bigint:true})
export function checkDirectory(path){
  const st=exists(path)
  if(!isAbsolute(path)||!st?.isDirectory()||st.isSymbolicLink()||realpathSync.native(path)!==resolve(path))
    throw Error('UNSAFE_SUPER_DIRECTORY')
  return path
}
export function ensureDirectory(path){
  if(!exists(path))mkdirSync(path,{mode:0o700})
  return checkDirectory(path)
}
export function superRoot(project){
  if(!insideInstallation(project,'project'))throw Error('UNSAFE_SUPER_PROJECT')
  return ensureDirectory(join(checkDirectory(project),'SuperMemory'))
}
export function safeText(file,limit=65536){
  const stat=exists(file)
  if(!stat?.isFile()||stat.nlink!==1n||stat.isSymbolicLink()||stat.size>BigInt(limit)||
      realpathSync.native(file)!==resolve(file))throw Error('UNSAFE_SUPER_FILE')
  return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(readFileSync(file))
}
export const folderName=binding=>identity(binding).replaceAll(':','+')
export function validStorePath(dir,key){
  const [sid,kind,qq]=key.split(':')
  return isAbsolute(dir)&&identity({sid,kind,qq})===key&&
    [sid,folderName({sid,kind,qq})].includes(basename(dir))
}

// Only a fresh, hidden stage next to the active donor is a valid copy target.
export function checkStagePair(source,target){
  const root=dirname(source.dir),stage=dirname(target.dir)
  const [a,kind,qq]=source.key.split(':'),[b,type,peer]=target.key.split(':')
  if(!source.superBot||source.superBot!==target.superBot||a===b||kind!==type||qq!==peer||
    !/^\.stage-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(basename(stage))||
    dirname(stage)!==root||!validStorePath(source.dir,source.key)||!validStorePath(target.dir,target.key))
    throw Error('SUPER_STAGE_SCOPE')
  checkDirectory(stage)
}

export function ownership(binding,bot){
  const {sid,kind,qq}=binding,folder=folderName(binding)
  const owner='bot-'+assertQQ(bot)+'/'+sid
  const text=['---','type: folder-ownership','status: claimed','owner: '+owner,'session_id: '+sid,
    'folder: '+folder,'bot_qq: '+bot,'chat_kind: '+kind,'qq: '+qq,'read_only: true','---','',
    '# 会话目录归属声明','',
    '我负责此目录内的会话记忆。仅允许桥接层按本会话的授权写入。其他会话只能读取获准共享的内容，不得改写本目录或本声明。',
    '临时接管不改变归属。更换会话时，请由桥接完成校验、交接和旧目录标记。',''].join('\n')
  return {owner,text,folder}
}
export function verifyFolder(root,binding,bot){
  const {owner,text,folder}=ownership(binding,bot)
  const dir=checkDirectory(join(checkDirectory(root),folder))
  if(safeText(join(dir,'OWNER.md'),8192)!==text)throw Error('SUPER_OWNER_MISMATCH')
  const {checksum,...record}=JSON.parse(safeText(join(dir,'MEMORY_BINDING.json'),8192))
  if(record.schema!==1||record.key!==identity(binding)||record.claimed!==owner||record.ready!==true||
      checksum!==sha256(JSON.stringify(record)))throw Error('SUPER_BINDING_MISMATCH')
  return record
}

// A confirmed binding is a restart. The migration journal is checked before
// this function so an interrupted publication cannot masquerade as a restart.
export function discover(root,binding,bot,previous,excludePublished=false){
  checkDirectory(root)
  const folder=folderName(binding)
  assertQQ(bot)
  if(previous!==undefined)assertSid(previous)
  if(exists(join(root,folder+retired)))throw Error('SUPER_RETIRED_OWNER')
  if(!excludePublished&&exists(join(root,folder))){
    verifyFolder(root,binding,bot)
    return {mode:'RESTART'}
  }
  const candidates=[]
  for(const name of readdirSync(root)){
    if(name.endsWith(retired)||name.startsWith('.')||excludePublished&&name===folder)continue
    if(!name.startsWith('session-'))continue
    const [sid,kind,qq,...extra]=name.split('+')
    if(sid===binding.sid)throw Error('SUPER_BINDING_REUSED')
    if(kind!==binding.kind||qq!==binding.qq)continue
    if(extra.length)throw Error('SUPER_BINDING_MISMATCH')
    verifyFolder(root,{sid,kind,qq},bot)
    candidates.push(sid)
  }
  if(candidates.length>1)return {mode:'CONFLICT'}
  if(candidates.length){
    if(previous!==undefined&&previous!==candidates[0])throw Error('SUPER_BINDING_MISMATCH')
    return {mode:'REPLACE',previous:candidates[0]}
  }
  return previous===undefined?{mode:'NEW'}:{mode:'ROLLOUT',previous}
}
