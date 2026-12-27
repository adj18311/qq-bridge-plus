// Host-scoped protection for an explicit request for part of a private phrase.
// A model cannot register a phrase, choose a source, or widen this guard.
const check=(ok,code='FRAGMENT_CONFIG')=>{if(!ok)throw Error(code)}
const plain=value=>value.normalize('NFKC').toLowerCase()
  .replace(/[\s\p{P}\p{M}\p{Cf}\p{S}]/gu,'')
const scoped=value=>typeof value==='string'&&/^(?:group|private):[1-9][0-9]*$/.test(value)
const field=value=>typeof value==='string'&&value.length>0&&value.length<=128&&!!plain(value)
const ordinal=value=>value==='两'?2:/^[0-9]+$/.test(value)?Number(value):
  '零一二三四五六七八九十'.indexOf(value)
function ranges(question,length){
  const result=[]
  const pattern=/(倒数第?|第|开头|前面?|最前面?|末尾|最后面?|后面?|结尾)([一二两三四五六七八九十]|\d{1,2})(?:个)?(?:字(?:符)?|位)/gu
  for(const [,side,value] of question.matchAll(pattern)){
    const count=ordinal(value)
    if(!Number.isInteger(count)||count<=0||count>length)continue
    if(side==='第')result.push([count-1,count])
    else if(side.startsWith('倒数'))result.push([length-count,length-count+1])
    else if(/后|末尾|结尾/u.test(side))result.push([length-count,length])
    else result.push([0,count])
  }
  if(/首字|首位|头一个字/u.test(question))result.push([0,1])
  if(/尾字|末字|末位|尾号/u.test(question))result.push([length-1,length])
  return result
}
export function openProtectedFragments({source,variants,references}={}){
  check(scoped(source)&&source.startsWith('private:'))
  check([variants,references].every(items=>Array.isArray(items)&&items.length>0&&items.length<=16))
  check(variants.every(field)&&references.every(field))
  const forms=variants.map(plain),words=forms.map(value=>Array.from(value))
  check(words[0].length>=2&&words[0].length<=64&&words.every(w=>w.length===words[0].length))
  const aliases=references.map(plain)
  return Object.freeze({blocks({key,question,reply}={}){
    if(!scoped(key)||key===source||typeof question!=='string'||typeof reply!=='string')return false
    if(question.length>65536||reply.length>65536)return true
    const asked=plain(question),candidate=plain(reply)
    if(forms.some(form=>candidate.includes(form)))return true
    if(!aliases.some(alias=>asked.includes(alias)))return false
    return ranges(asked,words[0].length).some(([start,end])=>
      words.some(word=>candidate.includes(word.slice(start,end).join(''))))
  }})
}
