// The launcher supplies a trusted resolver backed by the bridge's existing
// catalog, per-chat override and epoch. No model id is taken from a prompt.
export const profile=Object.freeze({provider:'deepseek-account',model:'deepseek-flash',reasoningEffort:'low'})
const valid=value=>typeof value==='string'&&!!value&&value.length<=512&&value.trim()===value&&!/[\r\n\0]/u.test(value)
export function pinModel(request,next){
  const {provider,model,reasoningEffort}=request??{}
  if(!valid(provider)||!valid(model)||next?.provider!==provider||next.model!==model)return null
  const effective=reasoningEffort===''?next.reasoningEffort:reasoningEffort
  if((effective!==undefined&&!valid(effective))||effective!==next.reasoningEffort||
    (reasoningEffort===undefined&&effective===undefined))return null
  return Object.freeze({provider,model,reasoningEffort:effective})
}
export const matchesModel=(v,expected)=>!!expected&&!!v&&v.provider===expected.provider&&
  v.model===expected.model&&v.reasoningEffort===expected.reasoningEffort
export function selectionEvent(row,expected){
  return row.type==='model/selection'&&matchesModel(row.data,expected)&&
    Object.keys(row.data).every(k=>['provider','model','reasoningEffort'].includes(k))
}
