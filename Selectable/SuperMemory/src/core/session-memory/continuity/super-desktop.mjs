import {join} from 'node:path'
import {config,identity} from '../config.mjs'
import {bindProject,installProjectMemory,preparedLaunch} from '../project.mjs'
import {enabled,projectRoot} from './super-start.mjs'
import {folderName} from './super-files.mjs'
import {openEventLocator} from './auto-locate.mjs'
import {recordPoint,historyResolver} from './history-index.mjs'
import {openHistoryGuide} from './super-guide.mjs'
import {desktopPreflight,assertDesktopIdle} from './desktop.mjs'
import {projectDesktopIO} from './desktop-io.mjs'

const check=ok=>{if(!ok)throw Error('SUPER_DESKTOP_BINDING')}
export const needsStores=options=>enabled(options)&&!options[preparedLaunch]

// The guide itself advances Desktop's event cursor. Constructing the normal
// model adapter afterwards keeps its strict foreign-turn detection intact.
// All user records go through the same host, grant and projection checks.
export function deferDesktop(options,settings,compose,features=[]){
  const desktop=settings.desktop
  const keys=Object.freeze([...options.keys]),ids=Object.freeze([...desktop.ids])
  const root=projectRoot(options)
  check(keys.length>0&&keys.length===ids.length&&new Set(keys).size===keys.length&&
    new Set(ids).size===ids.length&&!!desktop.io!==!!desktop.client&&typeof options.allow==='function')
  const bindings=keys.map((key,i)=>{
    const [kind,qq]=key.split(':'),binding={sid:ids[i],key,kind,qq}
    check(kind+':'+qq===key&&identity(binding))
    return binding
  })
  if(settings.stores!==undefined)check(Array.isArray(settings.stores)&&settings.stores.length===keys.length&&
    bindings.every((b,i)=>settings.stores[i].key===identity(b)&&settings.stores[i].dir===join(root,folderName(b))&&
      settings.stores[i].superBot===options.botQQ))
  const cfg=config(options.settings)
  const launchOptions={...options,root,keys,settings:cfg}
  let app,opening=false
  async function openResident(bridge,credential){
    check(!app&&!opening&&typeof credential==='function')
    opening=true
    let prepared
    try{
      // The ordinary desktop client has one revocable capability per live
      // binding. A retired id stays available only through readSource.
      const clientFor=id=>desktop.io??projectDesktopIO({...desktop,ids:[id]})
      const clients=new Map(ids.map(id=>[id,clientFor(id)]))
      const current=id=>{
        const binding=bindings.find(b=>b.sid===id)
        check(!!binding&&clients.has(id)&&bridge.session(binding.key)===id&&bridge.allowed(binding.key)===true)
        return clients.get(id)
      }
      const io=Object.freeze({
        call:(name,payload,signal)=>current(payload?.sessionId).call(name,payload,signal),
        isRunning:(id,signal)=>current(id).isRunning?.(id,signal),
        read:(id,signal)=>current(id).read(id,signal),
        wait:(id,...rest)=>current(id).wait(id,...rest)
      })
      function onBound({index,key,previous,next}){
        check(bindings[index]?.key===key&&bindings[index].sid===previous&&!clients.has(next)&&bridge.session(key)===next)
        const client=clientFor(next)
        clients.delete(previous)
        clients.set(next,client)
        bindings[index].sid=next
      }
      // A predecessor gets a single read capability. Never grant its sid to
      // the ordinary prompt client or accept a source nominated by QQ text.
      const read=options.superMemory.readSource??(!desktop.synthetic&&desktop.client?
        (source,signal)=>projectDesktopIO({...desktop,ids:[source]}).read(source,signal):undefined)
      const locate=options.superMemory.locate??(read?openEventLocator({cwd:desktop.cwd,read,
        maxTurns:1024,resolve:historyResolver({root,bot:options.botQQ,settings:cfg})}):undefined)
      const selectModel=typeof bridge.selectModel==='function'?async(id,signal)=>{
        const binding=bindings.find(b=>b.sid===id)
        const valid=()=>!!binding&&!signal?.aborted&&bridge.allowed(binding.key)===true&&bridge.session(binding.key)===id
        check(valid())
        const result=await bridge.selectModel(binding.key,id,signal)
        check(valid())
        return result
      }:undefined
      const guide=options.superMemory.guide??openHistoryGuide({io,cwd:desktop.cwd,locate,selectModel,
        authorized:({sessionId,chat})=>{
          const b=bindings.find(item=>item.key===chat)
          return !!b&&b.sid===sessionId&&bridge.session(chat)===sessionId&&bridge.allowed(chat)===true&&
            options.allow({actor:sessionId,key:chat,target:identity(b),operation:'restore'})===true
        }})
      const boot=desktopPreflight({io,cwd:desktop.cwd,selectModel})
      async function prepareSeat({key,sid,signal,current,recover=false}){
        check(current()&&!signal.aborted)
        // Selection on a running bridge verifies the registry and catalog
        // without invoking a stale-session retirement as a side effect.
        const actual=await (bridge.confirmBound??bridge.ensure)(key,signal)
        check(actual===sid&&current()&&!signal.aborted)
        let idleTurn
        const result=await boot.check(sid,signal,recover?key:undefined,turn=>{idleTurn=turn})
        check(current()&&!signal.aborted)
        bridge.basic?.confirmedIdle?.(key,sid,idleTurn)
        return result
      }
      async function checkCandidate({key,previous,next,signal}){
        const valid=()=>!signal.aborted&&bindings.some(b=>b.key===key&&b.sid===previous)&&
          bridge.session(key)===previous&&bridge.allowed(key)===true&&!clients.has(next)
        check(valid())
        assertDesktopIdle(await clientFor(next).read(next,signal),next,desktop.cwd)
        check(valid())
      }
      // A pre-enrolled grant database is bound to an exact immutable roster.
      // Refuse before allocating a new id or changing a credential.
      const qualified={...launchOptions,superMemory:{...options.superMemory,guide,prepareSeat,onBound,
        checkCandidate,retryManagedHistory:typeof read==='function'&&!options.superMemory.guide&&!options.superMemory.locate,
        fixedRoster:settings.authority!==undefined}}
      const bound=await bindProject(qualified,bridge,ids)
      prepared=bound.prepared
      const stores=bindings.map(b=>prepared.store(b))
      function onPoint({seat,workId,...data}){
        const i=Number(seat.slice(1))-1
        check(bindings[i]?.sid===data.id&&bridge.session(keys[i])===data.id&&bridge.allowed(keys[i])===true)
        recordPoint(stores[i],workId,data,1024)
      }
      prepared.register(({index,store,next})=>()=>{
        stores[index]=store
        bindings[index].sid=next
      })
      const paused=id=>{
        const b=bindings.find(item=>item.sid===id)
        return !b||!!prepared.public.status(b.key).paused
      }
      app=await compose({...qualified,[preparedLaunch]:bound},{...settings,stores,
        desktop:{...desktop,client:undefined,io,ids,onPoint,selectModel,paused,register:prepared.register,seed:boot.seed}})
      check(app?.openResident)
      return await app.openResident(bridge,credential)
    }catch(e){
      prepared?.close()
      app=undefined
      throw e
    }finally{opening=false}
  }
  const methods=['verify','stats','counts','cost',...features]
  return Object.freeze({openResident,...Object.fromEntries(methods.map(name=>[name,(...args)=>{
    check(typeof app?.[name]==='function')
    return app[name](...args)
  }])),...(desktop.synthetic?{}:{install:()=>installProjectMemory({...launchOptions,openResident})})})
}
