import { z } from 'zod'
import { openSpecial } from './edit.mjs'
import { describeEvents,eventId,specialText } from './special.mjs'
import { fitsRestorePage,paginate } from './restore.mjs'

const id=z.string().regex(/^SP-[0-9]{6,15}$/)
const parts=z.array(z.string()).length(5)
const person=z.string().regex(/^[0-9a-f]{24}$/)
const addition=z.strictObject({
  at:z.string().min(1),scope:z.enum(['origin','private','shareable']),
  kind:z.enum(['fact','preference','behavior','emotion','hypothesis','opinion']),
  people:z.array(person).max(128),parts,related_id:id.optional(),source_seq:z.number().int().positive().optional()
})
export const edits=z.array(z.union([z.strictObject({add:addition}),
  z.strictObject({update:z.strictObject({id,parts})}),z.strictObject({remove:id})])).min(1).max(32)

export function openMaintenance(store,{people,permitted,limits,clock}) {
  const book=openSpecial(store)
  function summary(actor,current) {
    const max=store.settings.maxBytes
    return {version:current.version,editable:permitted(actor,'specialWrite'),
      next_id:current.maxId<999999999999999?eventId(current.maxId+1):null,
      remaining_bytes:Math.max(0,max-Buffer.byteLength(specialText(current.entries,current.managed))),capacity_bytes:max,
      count:current.entries.length}
  }
  function choice(actor) {
    if(!permitted(actor,'specialRead'))return {}
    return {special:summary(actor,book.read())}
  }
  function read(actor,{version,page}) {
    if(!permitted(actor,'specialRead'))throw Error('FORBIDDEN')
    const current=book.read()
    if(current.version!==version)return {action:'SPECIAL_STALE',special:summary(actor,current)}
    const groups=new Map()
    const items=describeEvents(current.entries).map(entry=>{
      const {id,at,scope,kind,parts}=entry
      const participants=entry.people.map(p=>({person:people.handle(p.qq),name:p.name}))
      const same=JSON.stringify([scope,kind,parts[0].normalize('NFKC').trim(),participants.map(p=>p.person).sort()])
      if(!groups.has(same))groups.set(same,[])
      groups.get(same).push(id)
      const record={id,at,scope,kind,parts,people:participants}
      if(entry.related_memory_id)record.related_id=entry.relatedAvailable?entry.related_memory_id.id:null
      return {id,data:JSON.stringify(record)}
    })
    const pages=paginate(items,limits)
    if(!pages[page-1])throw Error('BAD_PAGE')
    const result={action:'SPECIAL',version,...pages[page-1],merge_candidates:[]}
    if(!fitsRestorePage(result,limits))throw Error('RESTORE_LIMIT')
    for(const ids of groups.values()){
      if(ids.length<2||!result.items.some(item=>item.id===ids[0]))continue
      result.merge_candidates.push(ids.slice(0,8))
      if(!fitsRestorePage(result,limits)){result.merge_candidates.pop();break}
    }
    return result
  }
  function prepare(w,requests,expected) {
    const reject=status=>({status,changes:[],created:[]})
    if(!permitted(w.actor,'specialRead')||!permitted(w.actor,'specialWrite'))return reject('rejected')
    const current=book.read()
    if(expected!==current.version)return reject('stale')
    const live=new Map(current.entries.map(entry=>[entry.id,entry]))
    const users=new Map(w.input.filter(m=>m.uid).map(m=>[people.handle(m.uid),{qq:m.uid,name:m.name}]))
    const created=[],changes=[]
    const recordedAt=new Date(clock()).toISOString()
    let maxId=current.maxId
    for(const change of requests){
      if(change.add){
        const {people:handles,related_id,source_seq,...item}=change.add
        if(maxId>=999999999999999||new Set(handles).size!==handles.length||
          handles.some(handle=>!users.has(handle))||related_id&&!live.has(related_id))return reject('rejected')
        // A sender may rename themselves in a single work batch. Where a
        // source was bound, take the byline from that exact message only.
        let participants=handles.map(h=>users.get(h))
        if(source_seq!==undefined){
          const selected=w.input.find(m=>m.seq===source_seq)
          if(!selected?.uid||handles.length!==1||people.handle(selected.uid)!==handles[0]||
            selected.text!==item.parts[0]||new Date(selected.at).toISOString()!==item.at)return reject('rejected')
          participants=[{qq:selected.uid,name:selected.name}]
        }
        const put={...item,id:eventId(++maxId),source:store.key,recordedAt,people:participants}
        if(related_id)put.related_memory_id={source:store.key,id:related_id}
        changes.push({put})
        created.push(put.id)
      }else{
        const id=change.remove??change.update.id
        if(!live.has(id))return reject('rejected')
        if(change.remove){changes.push({remove:id});live.delete(id)}
        else changes.push({put:{...live.get(id),parts:change.update.parts,recordedAt}})
      }
    }
    return {changes,created}
  }
  return Object.freeze({choice,read,prepare})
}
