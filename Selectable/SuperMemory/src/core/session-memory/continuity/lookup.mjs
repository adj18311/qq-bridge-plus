// Standalone, host-only archive experiment. Nothing in the resident, restore
// window or Desktop hook opens it. The grant is for a specific delivered
// window, actor, durable handoff epoch and permission version, never a chat
// argument. A result is temporary material, not permission to send or cache it.
import { assertSid } from '../config.mjs'
import { openArchiveReader } from './lookup-read.mjs'
import { privateScreen } from '../resident/privacy.mjs'
import { compactGroupText } from '../policy.mjs'

const unavailable=()=>({status:'UNAVAILABLE'})
const check=ok=>{if(!ok)throw Error('ARCHIVE_UNAVAILABLE')}
const positive=n=>Number.isSafeInteger(n)&&n>0
function sync(value){
  if(value?.then){Promise.resolve(value).catch(()=>{});check(false)}
  return value
}
function fields(value,keys){
  return !!value&&Object.getPrototypeOf(value)===Object.prototype&&Reflect.ownKeys(value).every(k=>{
    const d=Object.getOwnPropertyDescriptor(value,k)
    return keys.includes(k)&&d?.enumerable&&Object.hasOwn(d,'value')
  })
}

// Both an authorization check and a projection can re-enter through another
// capability for the same target. Invalidate both requests on that path.
const active=new Map()
function exclusive(target,stop,run){
  if(active.has(target)){active.get(target)();check(false)}
  active.set(target,stop)
  try{return run()}finally{active.delete(target)}
}

function material(rows,binding,project,guard,contains){
  const [,kind,peer]=binding.target.split(':'),key=kind+':'+peer
  const rounds=[],previous=[],names=new Map(),members=new Map()
  const messages=rows.flatMap(r=>[...r.input,...r.sent])
  check(messages.length<=32)
  const ids=[peer,...messages.map(m=>m.uid).filter(Boolean)]
  const internal=/local-test-|(?:private|group):\d|D52-[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/iu
  for(const {no,input,sent} of rows){
    const keep=contains===undefined||[...input,...sent].some(m=>m.text.includes(contains))
    // A refused line anywhere in the requested interval vetoes the result.
    // Skipped rounds must not break review of adjacent, returned fragments.
    const trail=keep?previous:[...previous]
    function line({text,uid},side,index){
      guard()
      check(Buffer.byteLength(text)<=8192&&!internal.test(text.normalize('NFKC')))
      const plain=compactGroupText(trail.join('')+text)
      check(!ids.some(id=>plain.includes(id)))
      if(side==='input'&&kind==='private')check(uid===peer)
      let name=side==='sent'?'我':kind==='private'?'对方':'访客'
      const screen=privateScreen({review(){
        const event={binding,no,side,index:index+1,uid,text,previous:Object.freeze([...trail])}
        const view=sync(project(Object.freeze(event)))
        check(fields(view,['text','member'])&&view.text===text)
        if(view.member!==undefined){
          const alias=view.member
          check(side==='input'&&kind==='group'&&uid&&typeof alias==='string'&&/^成员[1-9]\d{0,5}$/u.test(alias))
          check(!ids.some(id=>alias.includes(id)))
          check((names.get(uid)??alias)===alias&&(members.get(alias)??uid)===uid)
          names.set(uid,alias)
          members.set(alias,uid)
          name=alias
        }
        return true
      }})
      check(screen.accept('input',key,text,trail))
      trail.push(text)
      return {name,text}
    }
    const row={no,input:input.map((m,i)=>line(m,'input',i)),sent:sent.map((m,i)=>line(m,'sent',i))}
    if(keep)rounds.push(row)
  }
  const result=rounds.length?{status:'FOUND',rounds}:{status:'NO_EVIDENCE'}
  check(Buffer.byteLength(JSON.stringify(result))<=8192)
  return result
}

// current(binding) must authorize old archives from the live registry.
// Neither callback needs to consult a store reader or hydrate a transcript.
// project(event) must approve the original text for this target, returning
// {text, member?} with an optional host-generated group alias, or refuse it.
// Both callbacks are synchronous. Neither the binding nor native IDs leave
// this boundary. No match or an evicted range gives no evidence either way.
export function openArchiveLookup(options){
  if(options?.enabled!==true)return null
  try{
    const {store,current,project}=options
    const {target,actor,epoch,version,first}=options.binding
    check(target===store.key&&assertSid(actor)&&positive(epoch)&&positive(first)&&
      (Number.isSafeInteger(version)&&version>=0||typeof version==='string'&&version.length<=256&&!!version.trim())&&
      typeof current==='function'&&typeof project==='function')
    const binding=Object.freeze({target,actor,epoch,version,first})
    let stopped=false
    function stop(){stopped=true}
    const authorized=()=>!stopped&&sync(current(binding))===true&&!stopped
    const select=exclusive(target,stop,()=>openArchiveReader(store,binding,authorized))
    return function lookup(query){
      try{
        return exclusive(target,stop,()=>{
          if(!fields(query,['from','to','contains']))return unavailable()
          const {from,to,contains}=query
          if(!positive(from)||!positive(to)||from>to||to-from>=4||to>=first||
            contains!==undefined&&(typeof contains!=='string'||!contains.trim()||contains.length>48))return unavailable()
          const {rows,verify}=select(from,to)
          const result=material(rows,binding,project,verify,contains)
          verify()
          return result
        })
      }catch{
        // A revoked handle stays stopped even if a previous grant resurfaces.
        stop()
        return unavailable()
      }
    }
  }catch{return unavailable}
}
