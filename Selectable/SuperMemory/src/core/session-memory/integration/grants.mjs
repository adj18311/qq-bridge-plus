// Match an independently issued right in addition to the existing reviewer.
// The ledger is not an approver. Losing its stamp stops this generation.
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from '../archive.mjs'
import { assertAuthority,permission } from './authority.mjs'
const hash=value=>sha256(JSON.stringify(value))

export function bindGrants(options,settings){
  const {authority:db,stores,people,isolation,...rest}=settings
  const roster=stores.map(s=>s.key),base=options.policy
  assertAuthority(db,options.root,roster)
  const target=k=>roster[options.keys.indexOf(k)]
  const generation=()=>db.anchor()
  function stamped(value){
    if(!((typeof value==='string'&&value.length)||Number.isSafeInteger(value)&&value>=0))throw Error('AUTHORITY_REVISION')
    return hash([generation(),value])
  }
  function permitted(key,approve){
    const before=generation()
    if(!db.allowed(key))return null
    const ack=approve()
    if(ack?.then){Promise.resolve(ack).catch(()=>{});return null}
    return isDeepStrictEqual(before,generation())?ack:null
  }
  const policy=Object.freeze({
    get revision(){return stamped(base.revision)},
    project(item,opts){
      const before=generation()
      const view=base.project(structuredClone(item),opts)
      if(view?.then){Promise.resolve(view).catch(()=>{});throw Error('REVIEW_UNAVAILABLE')}
      if(!view||!isDeepStrictEqual(before,generation()))return null
      return permitted(permission.share(item.source,item.target,item.id,view.text),()=>view)
    },
    maySend:draft=>base.maySend(draft),
    ...(base.maySendBatch?{maySendBatch:(...args)=>base.maySendBatch(...args)}:{})
  })
  const registry={...people,review:e=>e.operation==='withdraw'?people.review(e):
    permitted(permission.person(e),()=>people.review(e))}
  const guarded={...isolation,
    resolve(q,purpose){
      if(purpose==='forget')return db.original(q.contextId)
      const before=generation(),row=isolation.resolve(q,purpose)
      if(row?.then){Promise.resolve(row).catch(()=>{});return null}
      if(!row||!(typeof row.version==='string'&&row.version.length||
        Number.isSafeInteger(row.version)&&row.version>=0))return null
      return db.context(before,{...row,version:hash([before,row.version])})
    },
    retire(req){
      const {challenge,nonce,action,...row}=req
      if(action!=='forget'||!challenge||!nonce)return null
      db.retire(row)
      // The pin stays retired even if a separate local cache needs a retry.
      // Its acknowledgement is still checked by the scope against this attempt.
      return isolation.retire===undefined?{...req,retired:true}:isolation.retire(req)
    },
    reviewer:e=>e.kind==='event'?
      permitted(permission.event(target(e.key),e.text),()=>isolation.reviewer(e)):isolation.reviewer(e)
  }
  return {options:{...options,policy},settings:{...rest,stores,people:registry,isolation:guarded}}
}
