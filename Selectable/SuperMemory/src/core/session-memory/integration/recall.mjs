// The only model-controlled value is whether to use this one-time offer.
// The range, current work, identity and query approval remain host-side.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { archiveName,sha256 } from '../archive.mjs'
import { cell } from '../state.mjs'
import { openArchiveLookup } from '../continuity/lookup.mjs'
const check=ok=>{if(!ok)throw Error('RECALL_UNCONFIRMED')}
const requestPrefix='〔补查旧档-'
export const hasMarker=response=>typeof response?.reply==='string'&&response.reply.includes(requestPrefix)
const code=()=>Array.from(randomBytes(20),b=>String.fromCharCode(65+b%26)).join('')
function sync(value){
  if(value?.then){Promise.resolve(value).catch(()=>{});check(false)}
  return value
}
function readWork(store,actor,epoch){
  return store.withLock(()=>{
    const state=cell(store,'HOST_STATE.json',null).read()
    const tx=cell(store,'HOST_TX.json',null).read()
    check(state&&tx?.committed===sha256(JSON.stringify(state))&&state.work?.actor===actor&&
      state.work.epoch===epoch&&!state.freeze&&!state.work.finishing&&!state.work.sending&&!state.work.receipts.length)
    return state.work.work_id
  })
}
function fingerprint(store,from,to,ranges){
  const dir=store.dir,n=store.settings.every
  const files=['MEMORY_BINDING.json','MEMORY_INDEX.json','HANDOFF.json','PENDING.json','JOBS.json','OWNER.md']
  if(ranges)for(const e of ranges)files.push(join('memories',archiveName(e.batch)))
  else for(let i=Math.ceil(from/n);i<=Math.ceil(to/n);i++)files.push(join('memories',archiveName(i)))
  check(files.length<=8)
  return files.map(name=>{
    const st=lstatSync(join(dir,name),{bigint:true,throwIfNoEntry:false})
    if(!st)return null
    check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n)
    return [st.dev,st.ino,st.birthtimeNs,st.ctimeNs,st.mtimeNs,st.size].join(':')
  })
}
export function openRecallTurn({enabled,store,key,actor,epoch,version,first,guard,authorize,project,review}={}){
  if(enabled!==true)return null
  check(store&&[guard,authorize,project,review].every(fn=>typeof fn==='function')&&
    store.key.slice(store.key.indexOf(':')+1)===key&&Number.isSafeInteger(first)&&first>=1)
  if(first===1)return null
  const to=first-1
  const ranges=store.superBot?store.manifest().archives.filter(e=>e.start<=to&&e.end>=first-4).slice(-2):null
  const from=Math.max(1,first-4,ranges?(ranges[0]?.start??1):(Math.ceil(to/store.settings.every)-2)*store.settings.every+1)
  const target=store.key,workId=readWork(store,actor,epoch)
  const binding=Object.freeze({target,actor,epoch,version,first})
  const permit=Object.freeze({...binding,key,workId,from,to,operation:'recall'})
  const authorized=()=>sync(authorize(permit))===true
  if(!authorized())return null
  const nonce=code(),request=requestPrefix+nonce+'〕'
  const offer=Object.freeze({available:true,request,from,to,
    usage:'仅在缺少这段旧记录且本轮确有需要时，将 request 的值单独填入 reply 申请补查，不附加其他建议。否则照常回答。'})
  let used=false,files
  const valid=()=>!files||isDeepStrictEqual(files,fingerprint(store,from,to,ranges))
  function fresh(){
    check(authorized()&&guard()===true&&valid())
    return true
  }
  function read(response){
    check(!used&&isDeepStrictEqual(response,{reply:request}))
    used=true
    check(readWork(store,actor,epoch)===workId&&fresh())
    files=fingerprint(store,from,to,ranges)
    const find=openArchiveLookup({enabled:true,store,binding,current:()=>authorized()&&valid(),
      project:e=>{
        check(authorized()&&sync(review(e))===true)
        const view=sync(project(e))
        check(authorized())
        return view
      }})
    const result=find({from,to})
    check(['FOUND','NO_EVIDENCE'].includes(result.status)&&fresh()&&readWork(store,actor,epoch)===workId)
    return Object.freeze({available:false,result,usage:'仅按这次获准的原话和时间顺序作答。没有找到、信息冲突或身份不明时明说不确定，不再请求补查。'})
  }
  function verifySend(draft){
    try{return used&&draft.workId===workId&&draft.epoch===epoch&&draft.actor===actor&&draft.target===target&&
      authorized()&&valid()}catch{return false}
  }
  return Object.freeze({offer,read,fresh,verifySend,contains:r=>hasMarker(r)||JSON.stringify(r).includes(nonce)})
}
