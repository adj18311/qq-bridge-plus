// Optional typed annotations for approved public round summaries. Nothing here
// infers identity, an accepted proposal or an action from a model's wording.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { sha256 } from '../archive.mjs'
const digest=value=>sha256(JSON.stringify(value))
const check=ok=>{if(!ok)throw Error('CONTINUITY_UNCONFIRMED')}
const stages={proposed:'提议',decided:'已决定',promised:'助手承诺',corrected:'已更正',reported:'声称完成',withdrawn:'已撤回'}
const ordinal=z.number().int().positive()
const verdict=z.strictObject({approved:z.literal(true),challenge:z.string(),digest:z.string(),
  topic:z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),stage:z.enum(Object.keys(stages)),
  by:z.enum(['input','sent']),index:ordinal,version:ordinal,latest:ordinal})
function synchronous(result){
  if(result?.then){Promise.resolve(result).catch(()=>{});check(false)}
  return result
}
const group=key=>key.split(':')[1]==='group'
const valid=v=>typeof v==='string'&&!!v.trim()||Number.isSafeInteger(v)&&v>=0
const day=ms=>{
  check(Number.isSafeInteger(ms)&&ms>=0&&ms<=253402271999999)
  return new Date(ms+8*3600000).toISOString().slice(0,10)
}
const guidance='按本轮 shared 中的先后顺序从一计数，分批恢复时接续计数。日期按北京时间。来源和事项序号只在本轮有效。'+
  '以本群当前称呼为准。提议未必采纳，承诺未必完成，声称完成不等于核实。存在分歧或无证据时保留不确定性。'
const pathId=(target,source)=>digest([target,source]).slice(0,24)
const projection=(row,revision)=>digest([revision,row.id,row.kind,row.text])
export function openContinuity(base,stores,settings){
  if(settings?.enabled!==true)return {policy:base,describe:()=>undefined}
  check(typeof settings.revision==='function'&&typeof settings.review==='function'&&typeof base.project==='function')
  const roster=new Map(stores.map(s=>[s.key,s]))
  check(roster.size===stores.length)
  // Kept only for the same projection generation. No native message body or
  // name survives here. The underlying reader still owns expiry and deletion.
  const markers=new Map()
  let last
  function revision(){
    const parent=base.revision,v=synchronous(settings.revision())
    check(valid(v)&&valid(parent))
    const id=digest(['public-annotations-v1',parent,v])
    if(last!==id){markers.clear();last=id}
    return id
  }
  function project(item,opts){
    const generation=revision()
    const p=synchronous(base.project(item,opts))
    check(generation===revision())
    if(!p)return null
    const {id,source,target,record,suggestion}=item
    check(roster.has(source)&&roster.has(target)&&source!==target&&p.id===id&&typeof p.text==='string')
    if(!group(source)||!group(target)||!id.startsWith('round:'))return p
    check(suggestion&&record.target===source&&id==='round:'+record.no&&Number.isSafeInteger(record.no)&&record.no>0)
    const pos=record.input.findIndex(m=>m.seq===suggestion.seq)
    check(pos>=0)
    // The host can match prior approval against a fingerprint of the actual
    // source, including the confirmed reply. It receives only the approved text.
    const request={source,target,id,text:p.text,revision:generation,
      basis:digest([record.no,record.id,record.actor,record.input,record.sent,suggestion.seq])}
    const query=Object.freeze({...request,digest:digest(request),challenge:randomUUID()})
    const answer=synchronous(settings.review(query))
    let metadata
    if(answer!==null){
      const result=verdict.safeParse(answer)
      check(result.success)
      const mark=result.data,{stage,topic,by,index,version,latest}=mark
      check(mark.digest===query.digest&&mark.challenge===query.challenge&&version<=latest&&
        (by!=='input'||index===pos+1)&&(stage!=='promised'||by==='sent'))
      const witness=record[by][index-1]
      check(witness&&generation===revision())
      if(version<latest)return null
      metadata={topic,version,state:stages[stage],stage,date:day(witness.at),speaker:by==='sent'?'助手':'原群成员'}
    }
    check(generation===revision())
    const path=pathId(target,source)
    if(!markers.has(path))markers.set(path,new Map())
    const records=markers.get(path),prior=records.get(id),hash=projection(p,generation)
    // A changed interpretation of the same text also needs a new revision.
    check(!prior||prior.hash!==hash||digest(prior.metadata??null)===digest(metadata??null))
    records.set(id,{hash,metadata})
    const {every,keep}=roster.get(source).settings
    if(records.size>every*(keep+1)){
      const first=Math.max(...[...records.keys()].map(k=>Number(k.slice(6))))-every*keep
      for(const k of records.keys())if(Number(k.slice(6))<=first)records.delete(k)
    }
    return p
  }
  function describe(target,accepted,shared){
    const generation=revision()
    check(roster.has(target)&&Array.isArray(accepted)&&Array.isArray(shared)&&accepted.length===shared.length)
    if(!group(target)||!accepted.length)return
    const origins=new Map([...roster.keys()].filter(k=>k!==target).map(k=>[pathId(target,k),k]))
    const items=[],names=new Map(),topics=new Map(),seen=new Set()
    const number=(map,key)=>{if(!map.has(key))map.set(key,map.size+1);return map.get(key)}
    for(const [index,row] of accepted.entries()){
      const {source,id}=row,original=origins.get(source),ref=source+'/'+id
      check(original&&row.text===shared[index]&&!seen.has(ref))
      seen.add(ref)
      if(!group(original)||!id.startsWith('round:'))continue
      const mark=markers.get(source)?.get(id)
      check(mark&&mark.hash===projection(row,generation))
      if(!mark.metadata)continue
      const {topic,speaker,date,state,stage}=mark.metadata
      items.push({shared:index+1,origin:'公开来源'+number(names,source),speaker,date,state,
        standing:stage==='withdrawn'?'已撤回':'有效',subject:number(topics,topic)})
    }
    if(!items.length)return
    const counts=new Map()
    for(const row of items)counts.set(row.subject,(counts.get(row.subject)??0)+1)
    for(const row of items)if(counts.get(row.subject)>1)row.standing='有分歧'
    check(generation===revision())
    return {guidance,items}
  }
  function rebind(old,store){
    for(const key of roster.keys()){
      markers.delete(pathId(key,old.key))
      markers.delete(pathId(old.key,key))
    }
    roster.delete(old.key)
    roster.set(store.key,store)
  }
  return Object.freeze({describe,rebind,policy:Object.freeze({get revision(){return revision()},project,
    maySend:d=>base.maySend(d),...(base.maySendBatch?{maySendBatch:(...a)=>base.maySendBatch(...a)}:{})})})
}
