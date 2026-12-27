import { isDeepStrictEqual } from 'node:util'
import { recallData } from '../continuity/recall.mjs'

// Desktop's generic guide names kind and scope but does not enumerate their
// values. Advertise only the data contract. This conveys no permission to
// publish a fact or edit a memory, and never extends the accepted schema.
export function formatMaterial(packet,scope){
  const data=recallData(packet,scope)
  if(!packet.memory?.choices?.includes('add'))return data
  return {...data,eventFormat:hint()}
}
export const optionalEventFormat=value=>isDeepStrictEqual(value,hint())
function hint(){
  return {action:'add',index:1,
    kind:['fact','preference','behavior','emotion','hypothesis','opinion'],
    scope:['origin','shareable'],
    fields:'kind 从列出的英文值中选一个。scope 可省略，默认 origin，记忆归原会话所有。notes 为三个短字符串组成的数组。'}
}
