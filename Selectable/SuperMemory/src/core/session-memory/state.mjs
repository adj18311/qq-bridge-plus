import { sha256 } from './archive.mjs'

// Auxiliary data is never trusted across restarts without a binding and digest.
export function cell(store,name,initial) {
  const sum=x=>sha256(JSON.stringify([store.key,name,1,x]))
  return {
    read(){
      const raw=store.readText(name)
      if(raw===null)return structuredClone(initial)
      const {value,hash}=JSON.parse(raw)
      if(hash!==sum(value))throw Error('STATE_INTEGRITY '+name)
      return value
    },
    write(value){
      store.writeText(name,JSON.stringify({value,hash:sum(value)}))
    }
  }
}
