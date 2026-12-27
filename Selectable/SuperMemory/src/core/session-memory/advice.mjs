// Public candidates are local, unapproved suggestions. Only the trusted
// projector may decide what to share. No model-selected identity or path.
import { z } from 'zod'
import { cell } from './state.mjs'
import { sha256 } from './archive.mjs'
const positive=z.number().int().positive()
const schema=z.strictObject({seq:positive,summary:z.string().trim().min(1).max(240)})
const row=z.strictObject({no:positive,digest:z.string().regex(/^[a-f0-9]{64}$/),proposal:schema})
const ledger=store=>cell(store,'ADVICE.json',[])
const hash=(record,no)=>sha256(JSON.stringify([record.target,no,record.id,
  record.input.map(m=>[m.id,m.seq,m.at,sha256(m.text)])]))
const checked=(store,entries)=>{
  const limit=store.superBot?store.position().total:store.settings.every*(store.settings.keep+1)
  const parsed=z.array(row).max(limit).safeParse(entries)
  if(!parsed.success||parsed.data.some((r,i,a)=>i&&a[i-1].no>=r.no))throw Error('INVALID_ADVICE')
  return parsed.data
}
export function validateSuggestion(round,value){
  if(!value)return
  const parsed=schema.safeParse(value)
  if(!parsed.success||round.input.some(m=>!m.uid||m.unlinked)||
    !round.input.some(m=>m.seq===parsed.data.seq))throw Error('BAD_SUGGESTION')
  return parsed.data
}
// Called under the same target lock and replayable JOBS intent as the round.
export function publishSuggestion(store,record,no,proposal){
  const {every,keep}=store.settings
  if(!store.superBot&&!proposal&&no%every!==0)return
  const state=ledger(store),prior=checked(store,state.read())
  const first=store.superBot?(store.manifest().archives[0]?.start??1):Math.max(0,Math.floor(no/every)-keep)*every+1
  const next=prior.filter(old=>old.no>=first&&old.no<no)
  if(proposal)next.push({no,digest:hash(record,no),proposal:validateSuggestion(record,proposal)})
  if(JSON.stringify(next)!==JSON.stringify(prior))state.write(next)
}
export function suggestionsFor(store,records){
  if(!records.length)return records
  const map=new Map(checked(store,ledger(store).read()).map(item=>[item.no,item]))
  return records.map(item=>{
    const {record}=item
    const advice=map.get(record.no)
    if(!advice)return item
    if(advice.digest!==hash(record,record.no))throw Error('ADVICE_MISMATCH')
    return {...item,suggestion:validateSuggestion(record,advice.proposal)}
  })
}
