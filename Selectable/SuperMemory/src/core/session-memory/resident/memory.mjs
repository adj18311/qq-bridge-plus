// The adapter decides what to suggest. The host supplies who, where, when,
// verbatim input and confirmed response. Never persist model scratch work.
import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { decodePages } from './materials.mjs'
import { createPolicy } from '../policy.mjs'
const number=z.number().int().positive()
const id=z.string().regex(/^SP-[0-9]{6,15}$/)
const note=z.string().trim().min(1).max(320)
const notes=z.tuple([note,note,z.string().trim().max(320)])
const choice=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('ordinary')}),
  z.strictObject({action:z.literal('public'),index:number,summary:z.string().trim().min(1).max(240)}),
  z.strictObject({action:z.literal('add'),index:number,notes,kind:z.enum([
    'fact','preference','behavior','emotion','hypothesis','opinion']),
    scope:z.enum(['origin','shareable']).optional(),related:id.optional()}),
  z.strictObject({action:z.literal('revise'),id,version:number,notes}),
  z.strictObject({action:z.literal('remove'),id,version:number})
])
function exact(fn,value){
  try{
    const answer=fn(structuredClone(value))
    if(answer?.then){Promise.resolve(answer).catch(()=>{});return false}
    return answer===true
  }catch{return false}
}
export function openAdvice({settings,screen,policy,allow}){
  if(settings?.enabled!==true||typeof settings.approve!=='function')throw Error('BAD_MEMORY_ADVISOR')
  const staged=new Map()
  const sourceBound=settings.sourceBound===true
  function forget(key){staged.delete(key)}
  function suggestionFor({key,actor,workId,epoch}){
    const pending=staged.get(key)
    if(pending&&pending.actor===actor&&pending.id===workId&&pending.epoch===epoch&&
      pending.revision===policy.revision)return pending.proposal
  }
  // Only the host-side proposal for this exact work can reach the journal.
  // Check after the last permission callback, including for silent replies.
  function authorizeSpecial({key,actor,workId,epoch,edits,version}){
    const pending=staged.get(key)
    return !!pending?.edits&&pending.actor===actor&&pending.id===workId&&pending.epoch===epoch&&
      pending.version===version&&isDeepStrictEqual(pending.edits,edits)&&pending.revision===policy.revision
  }
  // The ordinary policy remains a mandatory, independent, reader-bound gate.
  // Repeat the canonical source/identity checks even for custom host policies.
  function project(item,opts){
    if(!item.record.parts&&!item.suggestion)return null
    const answer=policy.project(structuredClone(item),opts)
    if(answer?.then){Promise.resolve(answer).catch(()=>{});throw Error('REVIEW_UNAVAILABLE')}
    if(!answer||answer.id!==item.id)return null
    return createPolicy({revision:'checked',reviewMemory:()=>({
      risk:'public',safe:answer.text,allow:[item.target]})}).project(item,opts)
  }
  async function present(v,work,helper){
    forget(v.key)
    const prior=v.rejected??work.previous_special
    delete v.rejected
    const s=work.special
    const info={choices:['ordinary','public']}
    if(!s)return info
    const {version,editable,count,remaining_bytes}=s
    if(v.bookVersion!==version){
      let events=[]
      if(count){
        const pages=[]
        do{
          const page=await helper.readSpecial(pages.length+1)
          if(page?.action!=='SPECIAL'||page.version!==version||!Number.isSafeInteger(page.pages)||
            page.pages<1||page.pages>4096)throw Error('MEMORY_CHANGED')
          pages.push(page)
        }while(pages.length<pages[0].pages)
        events=decodePages(pages,null,true).events
        if(events.length!==count)throw Error('MEMORY_CHANGED')
      }
      v.events=events
      v.bookVersion=version
    }
    const events=[]
    for(const e of v.events){
      const {id,kind,scope,at,parts,related_id}=e
      if(!parts.every(p=>p===''||screen.accept('event',v.key,p)))continue
      events.push({id,kind,scope,at,parts:[...parts],...(related_id!==undefined?{related:related_id}:{})})
    }
    if(editable)info.choices.push('add','revise','remove')
    return {...info,version,remaining_bytes,events,...(prior?{previous:structuredClone(prior)}:{})}
  }
  function prepare(v,work,packet,value,reply){
    function reject(status='rejected'){
      v.rejected={status,created:[]}
      return {}
    }
    if(value===undefined)return {}
    const parsed=choice.safeParse(value)
    if(!parsed.success)return reject()
    const request=parsed.data
    const {action,index,summary,notes,kind,related,id,version}=request
    if(action==='ordinary')return {}
    const {key,actor,epoch}=v
    const target=work.target_session_id+':'+key
    if(!packet.memory.choices.includes(action)||!exact(allow,{actor,key,target,operation:'proposeMemory'}))return reject()
    if(version!==undefined&&version!==packet.memory.version)return reject('stale')
    const input=index?work.newMessages[index-1]:undefined
    const visible=n=>packet.memory.events?.find(e=>e.id===n)
    if(index&&(!input?.person||packet.input[index-1]?.text!==input.text)||
      id&&!visible(id)||related&&!visible(related))return reject()
    const existing=id?visible(id):undefined
    const revision=sourceBound?policy.revision:undefined
    if(!exact(settings.approve,{actor,key,target,action,request,input,existing,reply}))return reject()
    if(action==='public'){
      if(work.newMessages.some(m=>!m.person)||!screen.accept('share',key,input.text)||
        !screen.accept('share',key,summary))return reject()
      staged.set(key,{actor,epoch,id:work.work_id,revision:policy.revision,proposal:{seq:input.seq,summary}})
      return {}
    }
    function edit(change){
      const edits=[change]
      if(sourceBound)staged.set(key,{actor,epoch,id:work.work_id,revision,
        version:packet.memory.version,edits:structuredClone(edits)})
      return {special_edits:edits}
    }
    if(action==='remove')return edit({remove:id})
    const scope=existing?.scope??request.scope??(key.startsWith('private:')?'private':'origin')
    const parts=[existing?.parts[0]??input.text,notes[0],notes[1],existing?.parts[3]??reply??'未发言',notes[2]]
    if(!parts.every(p=>p===''||screen.accept('event',key,p)))return reject()
    if(scope==='shareable'&&(related||!['fact','behavior','preference'].includes(existing?.kind??kind)||
      !screen.accept('share',key,parts.join(''))))return reject()
    if(action==='revise')return edit({update:{id,parts}})
    return edit({add:{at:new Date(input.at).toISOString(),scope,kind,
      ...(sourceBound?{source_seq:input.seq}:{}),
      people:[input.person],parts,...(related?{related_id:related}:{})}})
  }
  return Object.freeze({suggestionFor,forget,prepare,present,project,...(sourceBound?{authorizeSpecial}:{})})
}
