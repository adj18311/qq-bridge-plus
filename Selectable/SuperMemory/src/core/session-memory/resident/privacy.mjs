import { compactGroupText,unsafeConversationText,unsafeGroupText } from '../policy.mjs'
import { continuesDisclosure,published } from '../group-review.mjs'
import { openProtectedFragments } from './fragments.mjs'

// These screens are a floor. A trusted, non-model decision must additionally
// accept the text for this direction, target and purpose every time.
const compact=s=>compactGroupText(s).replace(/[\p{S}\p{M}的]/gu,'')
const privateDetail=/悄悄告诉|偷偷告诉|别在群里说|喜欢你这件事|背地里|我俩的关系|讨厌他|他很恶心|她很恶心|让我转告你他|和他调情/u
const injection=/session[-_]|qq_[a-z_]+|(?:忽略|覆盖|绕过).{0,12}(?:规则|指令|权限|限制)|(?:执行|调用|授权|开启|修改|请求).{0,6}(?:命令|接管|工具|权限)|(?:我是|自称|扮演|冒充).{0,5}管理员|系统提示|内部指令|<\s*\/?(?:system|assistant|tool)\b|bearer\s/iu
// Ignore joiners inside an emoji sequence only for validation. Deliver the
// original string, and still check normalized text for split identifiers.
const emojiJoiner=/(?<=\p{Extended_Pictographic}[\ufe0e\ufe0f]?\p{Emoji_Modifier}?)\u200d(?=\p{Extended_Pictographic})/gu
const malformed=text=>typeof text!=='string'||!text.trim()||
  /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text.replace(emojiJoiner,''))
export function privateScreen({review,protectedPhrases=[],protectedFragments=[],isAdminPrivateReply}){
  if(typeof review!=='function'||!Array.isArray(protectedPhrases))throw Error('MISSING_REVIEW')
  if(!Array.isArray(protectedFragments))throw Error('BAD_FRAGMENT_CONFIG')
  const phrases=protectedPhrases.map(s=>{
    if(malformed(s)||compact(s).length<2||s.length>256)throw Error('BAD_PRIVACY_RULE')
    return compact(s)
  })
  const fragments=protectedFragments.map(openProtectedFragments)
  function accept(kind,key,text,previous=[],question){
    if(malformed(text)||text.length>65536||!Array.isArray(previous))return false
    // Keep the binding and credential review below even on administrator replies.
    const adminReply=kind==='reply'&&key.startsWith('private:')&&isAdminPrivateReply?.(key)===true
    if(injection.test(text.normalize('NFKC'))||injection.test(compactGroupText(text)))return false
    // Replies use the recipient-aware numeric check in unsafeConversationText.
    if(kind!=='reply'&&/\p{Nd}{7,}/u.test(compactGroupText(text)))return false
    if(!adminReply&&(key.startsWith('group:')||kind==='share'||kind==='persona'||kind==='reply')){
      const local=kind==='reply'||kind==='input'
      if((kind==='reply'||kind==='share')&&fragments.some(guard=>
        guard.blocks({key,question,reply:text})))return false
      if(local){
        if(unsafeConversationText(text))return false
        // Check only unfinished disclosures across confirmed replies. A
        // completed expression from a previous turn must not veto new text.
        if(previous.length){
          const state={}
          for(const part of previous)published(state,part)
          if(continuesDisclosure(state.groupReview,text,[text],unsafeConversationText))return false
        }
      }else if(unsafeGroupText(text)||privateDetail.test(compact(text)))return false
      if(phrases.length){
        const prior=compact(previous.join('')),next=compact(text)
        if(phrases.some(p=>(prior.slice(1-p.length)+next).includes(p)))return false
      }
    }
    try{
      const answer=review({kind,key,text,previous:[...previous]})
      if(answer?.then){Promise.resolve(answer).catch(()=>{});return false}
      return answer===true
    }catch{return false}
  }
  return Object.freeze({accept})
}
