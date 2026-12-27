// Trusted, explicit composition. Opening a plan never installs it globally.
import { resolve } from 'node:path'
import {folderName} from '../continuity/super-files.mjs'
import {deferDesktop,needsStores} from '../continuity/super-desktop.mjs'
import {preparedLaunch} from '../project.mjs'
import { isDeepStrictEqual } from 'node:util'
import { config,identity } from '../config.mjs'
import { openPeopleRegistry } from '../continuity/people.mjs'
import { bindPeople } from '../continuity/people-host.mjs'
import { bindSpecial } from '../continuity/special-host.mjs'
import { openScreenedDesktop } from '../continuity/screened.mjs'
import { formatMaterial } from './format.mjs'
import { bindGrants } from './grants.mjs'
import { bindSemantic } from './privacy.mjs'
import { openManaged } from './managed.mjs'

const check=ok=>{if(!ok)throw Error('INTEGRATION_BINDING')}
export async function openIntegrated(options,settings){
  if(options?.enabled!==true||settings?.enabled!==true)return null
  const {enabled,people,special,control,isolation:provided,desktop,stores,...rest}=settings
  check(provided?.enabled===true&&control?.enabled===true&&desktop&&
    desktop.synthetic!==true&&!['confirmIsolation','confirmScope','current'].some(k=>k in desktop)&&
    !['review','memory','model'].some(k=>k in rest)&&options.authorizeConsumer===undefined)
  // Pick only bridge-owned capabilities before composing adapters. Spreading
  // a legacy proof backend here can initialize a provider even without a call.
  const isolation={enabled:true,resolve:provided.resolve,reviewer:provided.reviewer,
    facts:provided.facts,retire:provided.retire}
  check(isolation.retire===undefined||typeof isolation.retire==='function')
  check([people?.revision,people?.review,special?.revision,special?.review,control.approve,
    isolation.resolve,isolation.reviewer,options.allow,options.policy?.project,
    options.policy?.maySend].every(fn=>typeof fn==='function'))
  const managed=rest.budget!==undefined||rest.recall?.enabled||rest.continuity?.enabled
  if(needsStores(options))return deferDesktop(options,settings,openIntegrated,
    ['people',...(managed?['evict','budgetStats']:[])])
  check(Array.isArray(options.keys)&&options.keys.length>0&&Array.isArray(desktop.ids)&&
    Array.isArray(stores)&&typeof options.root==='string'&&options.root.length)
  const keys=Object.freeze([...options.keys]),ids=Object.freeze([...desktop.ids])
  check(keys.length===stores.length&&ids.length===keys.length&&new Set(keys).size===keys.length&&
    new Set(ids).size===keys.length)
  const cfg=config(options.settings)
  for(const [i,key] of keys.entries()){
    const [kind,qq]=key.split(':'),store=stores[i]
    check(key===kind+':'+qq&&store?.key===identity({sid:ids[i],kind,qq})&&
      (options[preparedLaunch]?.prepared.store({key,sid:ids[i],kind,qq})===store||
       store.dir===resolve(options.root,options.superMemory?.enabled===true?
        folderName({sid:ids[i],kind,qq}):ids[i]))&&isDeepStrictEqual(store.settings,cfg)&&
      (options.superMemory?.enabled!==true||store.superBot===options.botQQ))
  }
  const source={...options,keys,settings:cfg}
  const local={...rest,enabled,people,special,control,isolation,desktop,stores}
  const rights=local.authority===undefined?{options:source,settings:local}:bindGrants(source,local)
  const joint=local.semantic===undefined?rights:bindSemantic(rights.options,rights.settings)
  const register=options[preparedLaunch]?.prepared.register
  const retired=new WeakSet()
  const peopleFor=store=>openPeopleRegistry(store,{...joint.settings.people,enabled:true,
    current:()=>!retired.has(store)})
  const registries=stores.map(peopleFor)
  const known=bindPeople(joint.options,{enabled:true,ids,registries,register,peopleFor,
    revoke:store=>retired.add(store),onRegistry:(index,registry)=>{registries[index]=registry}})
  const bound=bindSpecial(known,{enabled:true,stores,register,revision:special.revision,review:special.review})
  const {authority,semantic,...assistant}=rest
  const open=managed?openManaged:openScreenedDesktop
  const plan=await open(bound.options,{...assistant,stores:[...stores],control:{...control},isolation:joint.settings.isolation,
    memory:bound.memory,desktop:{prepare:formatMaterial,...desktop,ids}})
  // Registry access is host-only. No management call is added to the model protocol.
  return Object.freeze({...plan,people:key=>registries[keys.indexOf(key)]})
}
