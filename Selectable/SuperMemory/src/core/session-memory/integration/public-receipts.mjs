// Recover only previously acknowledged, still authorized typed group summaries.
// Reuse the reader's existing commit record. No extra durable copy, raw user
// text, special event, unpublished tail or new publication enters this path.
import { sha256 } from '../archive.mjs'
import { openSource } from '../index.mjs'
import { openReader,unitOf } from '../sync.mjs'
import { createPolicy } from '../policy.mjs'
import { privateScreen } from '../resident/privacy.mjs'

const check=v=>{if(!v)throw Error('CONTINUITY_RECEIPT')}
const hash=v=>sha256(JSON.stringify(v))
const group=store=>store.key.includes(':group:')
const route=(target,source)=>hash([target,source]).slice(0,24)
const keyOf=s=>s.key.slice(s.key.indexOf(':')+1)
export function openPublicReceipts({stores,knowledge,review,protectedPhrases}){
  const screen=privateScreen({review,protectedPhrases}),groups=stores.filter(group)
  const remembered=new Map(),sources=new Map(),hydrated=new Map()
  const fetch=store=>{
    if(!sources.has(store))sources.set(store,openSource(store))
    return sources.get(store)
  }
  function capture(store){
    if(!group(store))return
    const raw=store.readText('READ_STATE.json')
    if(!raw)return
    const data=JSON.parse(raw)
    const reader=openReader(store),list=[]
    let present=false
    for(const source of groups){
      if(source===store)continue
      const s=data.sources?.[source.key]
      if(!s)continue
      present=true
      // stamp checks the reader binding, schema, checksum and commit marker.
      check(reader.stamp(source)===hash(s))
      if(!s.complete||Object.keys(s.uncertain??{}).length)continue
      const selected=[]
      const manifest=source.superBot?fetch(source).inspect():source.settings
      for(const [id,original] of Object.entries(s.seen)){
        if(!/^round:[1-9]\d*$/.test(id))continue
        const unit=unitOf(id,manifest)
        if(s.units?.[unit])selected.push({id,unit,batch:s.units[unit],original})
      }
      if(selected.length)list.push({source,version:s.version,selected})
    }
    if(present)remembered.set(store,list)
  }
  function discard(store){
    hydrated.delete(store)
    capture(store)
  }
  function recover(store,host){
    const rows=[],pins=[]
    for(const {source,version,selected} of remembered.get(store)??[]){
      const key=keyOf(source)
      host.personaCount(key) // Also validates that the source is still bound.
      const handle=fetch(source),manifest=handle.inspect()
      check(manifest.version>=version)
      const candidates=new Map(selected.filter(r=>manifest.items[r.unit]===r.batch).map(r=>[r.id,r]))
      if(!candidates.size)continue
      const units=new Set([...candidates.values()].map(r=>r.unit))
      for(const row of handle.materialize(manifest,units)){
        const proof=candidates.get(row.id)
        if(!proof||!row.suggestion||row.record.input.some(m=>!m.uid||m.unlinked))continue
        const item={...row,source:source.key,target:store.key}
        const result=knowledge.policy.project(item,{strict:true})
        if(!result)continue
        // Mirror the canonical resident advice check and the final, local
        // disclosure screen. A receipt alone never confers permission.
        const canonical=createPolicy({revision:'resume',reviewMemory:()=>({
          risk:'public',safe:result.text,allow:[store.key]})}).project(item,{strict:true})
        if(!canonical||hash(canonical)!==proof.original||!screen.accept('share',keyOf(store),canonical.text))continue
        const view={...canonical,source:route(store.key,source.key)}
        if(!knowledge.describe(store.key,[view],[view.text]))continue
        rows.push(view)
        pins.push({source,unit:proof.unit,batch:proof.batch,version})
      }
    }
    function fresh(){
      for(const {source,unit,batch,version} of pins){
        host.personaCount(keyOf(source))
        const m=source.manifest(),n=Number(unit.slice(6))
        check(m.version>=version&&m.archives.some(a=>a.batch===n&&a.sha256===batch))
      }
      return true
    }
    return {rows,fresh}
  }
  function present(store,host,contextId,packet){
    const actual=host.context(keyOf(store))
    const annotations=knowledge.describe(store.key,actual,packet.shared)
    if(!group(store)||actual.length){
      hydrated.delete(store)
      return {packet,annotations}
    }
    // Restore by exception for the first use of this empty consumer. After
    // the next periodic sync the regular runtime is authoritative again.
    const prior=hydrated.get(store)
    const step=host.status(keyOf(store)).completed
    if(!prior||prior.contextId!==contextId){
      const row={contextId,step,...recover(store,host)}
      hydrated.set(store,row)
    }
    const {rows,fresh,step:first}=hydrated.get(store)
    if(!rows.length||Math.floor(step/store.settings.sync)!==Math.floor(first/store.settings.sync))return {packet}
    const shared=rows.map(r=>r.text)
    fresh()
    return {packet:{...packet,shared},annotations:knowledge.describe(store.key,rows,shared),fresh}
  }
  function rebind(old,next){
    const index=groups.indexOf(old)
    if(index<0)return
    groups[index]=next
    remembered.delete(old)
    sources.delete(old)
    for(const [target,list] of remembered)remembered.set(target,list.filter(row=>row.source!==old))
    hydrated.clear()
    capture(next)
  }
  return Object.freeze({initialize:()=>groups.forEach(capture),discard,present,rebind})
}
