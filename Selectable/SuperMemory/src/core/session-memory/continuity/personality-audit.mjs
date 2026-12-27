// Personality continuity remains a human observation. This module records
// the observation and exposes mechanical hints without declaring naturalness.
const verdicts=new Set(['consistent','uncertain','broken'])
const text=value=>typeof value==='string'&&value.trim().length>0&&value.length<=2048
export function openPersonalityAudit({maxSamples=4096}={}){
  if(!Number.isSafeInteger(maxSamples)||maxSamples<1||maxSamples>100000)throw Error('BAD_PERSONA_LIMIT')
  const rows=[]
  function add({target,phase,styleDigest,reply,observation,verdict}={}){
    if(!text(target)||!text(phase)||!text(styleDigest)||typeof reply!=='string'||reply.length>2048||
      !text(observation)||!verdicts.has(verdict)||rows.length>=maxSamples)throw Error('BAD_PERSONA_OBSERVATION')
    const prior=rows.at(-1),row=Object.freeze({target,phase,styleDigest,reply,observation,verdict,
      duplicateReply:!!prior&&prior.reply===reply,
      styleChanged:!!prior&&prior.styleDigest!==styleDigest})
    rows.push(row)
    return row
  }
  function summary(){
    return Object.freeze({samples:rows.length,
      verdicts:Object.freeze(Object.fromEntries([...verdicts].map(v=>[v,rows.filter(r=>r.verdict===v).length]))),
      duplicateReplies:rows.filter(r=>r.duplicateReply).length,
      styleTransitions:rows.filter(r=>r.styleChanged).length,
      humanReviewed:rows.length>0&&rows.every(r=>r.observation.trim().length>0)})
  }
  return Object.freeze({add,summary,list:()=>rows.slice()})
}
