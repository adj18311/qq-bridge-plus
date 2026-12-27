import { randomUUID } from 'node:crypto'
import { sha256 } from './archive.mjs'
import { assertQQ, assertSid, identity } from './config.mjs'

function bound(k) {
  const [sid,kind,qq] = k.split(':')
  return identity({sid,kind,qq})===k
}
export function personKey({uid}) { return assertQQ(uid) }

// The host supplies the review functions. No field of an incoming message or
// model response is accepted as authority. Deny if policy is absent/unavailable.
export function approveDigest({target,actor,workId,epoch,type,text,source=target,delegate=false,replyToSeq=null}) {
  if(!bound(target)||!bound(source)||typeof delegate!=='boolean'||
    (replyToSeq!==null&&(!Number.isSafeInteger(replyToSeq)||replyToSeq<1))||!assertSid(actor)||!Number.isSafeInteger(epoch)||epoch<1||
    typeof workId!=='string'||!workId||typeof text!=='string'||!text.trim()||type!=='text')
    throw Error('BAD_DRAFT')
  return sha256(JSON.stringify([target,actor,workId,epoch,type,text,source,delegate,replyToSeq]))
}

const restricted = /(?:session-[\da-f-]{8,}|qq_[a-z_]+|[\d０-９]{7,})/iu
const strip = s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}\p{P}]/gu,'')
export { strip as compactGroupText }
// Used only to detect disclosures. Never rewrite the visible conversation.
export const disclosureText=text=>text.replace(/[\p{S}\p{M}]/gu,'')
export const maskGroupDigits=s=>s.replace(/[零〇一二三四五六七八九幺两\p{Nd}]/gu,'0')
const unsafe = text => restricted.test(text.normalize('NFKC')) || /\p{Nd}{7,}/u.test(strip(text))
// Naming a private channel can set a boundary. Screen reported speech and
// quoted details without exempting the rest of the message from review.
function reportsPrivateChat(text,s) {
  if(!s.includes('私聊'))return false
  // Only the whole, self-contained suggestion is exempt. A quoted statement
  // or an extra clause must still pass the normal attribution rules.
  if(/^(?:只在|仅在|转到|换到|可以)私聊(?:里|中)?(?:说|讲)[哦呀啊]$/u.test(s))return false
  // Keep punctuation for direct quotes. Also check normalized, joined items
  // so spacing or splitting the source and content cannot hide an attribution.
  const compact=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
  if(/私聊(?:我|(?:里|中)?的?(?:原话|内容|消息|暗号|口令))[:“「『"]/u.test(compact)||
    /私聊(?:对象|昵称|称呼|备注)/u.test(s))return true

  const details=/私聊(?:里|中|时)?(?:(?:我|你|他|她|对方|管理员)?(?:的|发给我的|说的|提到的))?(?:原话|暗号|口令|消息|内容|记录|截图)(?:就是|是|为|如下|写着|叫)/gu
  const withheld=/^(?:不能|不得|不宜|不该|不方便)(?:在群里)?(?:说|讲|发|转|复述|公开|透露|分享|外传)/u
  for(const match of s.matchAll(details)){
    const tail=s.slice(match.index+match[0].length)
    if(tail&&!withheld.test(tail)&&!channelOnly.test(tail))return true
  }

  // Ignore the verb in a suggestion such as “这事私聊说，…” while still
  // checking every later clause for a second attribution or a disclosure.
  const speech=strip(compact.replace(/(咱们|我们|这件?事|有事|转到|换到|可以)私聊(?:说|讲)(?=[,;。!?])/gu,'$1私聊'))
  const reporting=/私聊(?:里|中|时|的时候)?(?:[我你他她]|[跟对向和给]我|曾经?|还|刚才|偷偷){0,3}(?:告诉我|透露|提到|提过|发来|发给我|写道|夸|说的是|说|讲)/gu
  const noContent=/^(?:(?:过|了)?(?:什么|的)|吧|吗|一下|一声|就好|就行|出来不)/u
  for(const match of speech.matchAll(reporting)){
    const tail=speech.slice(match.index+match[0].length)
    if(tail&&!noContent.test(tail))return true
  }
  return /私聊.{0,10}(?:但是?|不过|其实)(?:他|她|对方|管理员)(?:说|讲|提到|告诉我)./u.test(s)
}
// Also used by the destination's partial-match state. Append only.
export const disclosureCues=Object.freeze([
  '悄悄跟','悄悄告诉','偷偷告诉','只跟我','只告诉我','背后说','偷偷嫌','别让群里','别告诉群里',
  '别在群里说','背地里','让我转告你他','私下告诉','私下跟我','私下说','私下讲','私下透露','私下怎么互称',
  '私下互称','电话号码',
  ...['是','为','叫','如下','写着'].map(end=>'电话'+end)
])
// A name in a credential discussion is not a disclosure. Match each assignment
// independently, before considering any following explanation or refusal.
const credentialAssignment=/(?:api[_-]?key|authorization|bearer|access[_-]?key|credential|password|passwd|secret|密钥)\s*(?:[:=：]|是|为)\s*["']?[^\s，。；、"']{3,}/iu
export const secretNames=Object.freeze(['暗号','口令','密码','令牌','token'])
export const secretVerbs=Object.freeze(['就是','是','为','叫','如下','写着'])
const assignment=new RegExp('(?:'+secretNames.join('|')+')(?:'+secretVerbs.join('|')+'|[:=])','gu')
const nondisclosure=/^(?:(?:什么|啥)(?:意思|东西)?|(?:一个|一种)?(?:技术)?(?:术语|概念|名词)|(?:用来|用于)(?:验证身份|身份验证|认证|鉴权|登录)的?|(?:不能|不得|不方便|不宜|不该|不会|不可以|不)(?:在群里)?(?:说|告诉|公开|透露|分享|外传|转述|讲|发)(?:给?[你他她]们?)?的?)[哦呀啊呢吗]?(?:$|[，,。；;？！?!\n])/u
const channelOnly=/^私聊(?:里|中)?的(?:不能|不得|不宜|不该|不方便)(?:公开|复述|外传|分享|(?:借|拿)(?:给你|你|来)?(?:作|当|做)(?:标题|素材|例子))$/u
function disclosesSecret(text) {
  // Preserve clause separators for the end of a refusal. Quoted values,
  // including words like “不能说”, are still values.
  const value=text.normalize('NFKC').toLowerCase().replace(/[^\S\n]|\p{Cf}/gu,'')
  for(const match of value.matchAll(assignment)){
    const tail=value.slice(match.index+match[0].length)
    if(!tail||!strip(tail))continue
    if(!/[:=]$/u.test(match[0])&&(nondisclosure.test(tail)||channelOnly.test(strip(tail))))continue
    return true
  }
  return false
}
// Only complete suggestions without a subject reporting someone else's words.
// Keep the cues in the cross-turn matcher and the stricter sharing policy.
const changeChannel=/^(?:(?:这件?事|这些话|我们|咱们)(?:还是|得)?私下(?:说|讲)(?:吧|哦|呀|啊|就好|就行)?|私下(?:说|讲)(?:吧|哦|呀|啊|就好|就行)|(?:这件?事|这些话)?别在群里说(?:吧|哦|呀|啊)?)$/u
// Only strip the labelled number from the numeric detector. Other numbers
// and every other guard still see the rest of the message, including phones.
const publicId=/(?:测试|构建|版本|工单|任务|样例|示例)(?:编号|号码|序号|号|ID)(?:是|为)?\d{7,10}(?!\p{Nd})/giu
export const conversationDigits=s=>maskGroupDigits(s.replace(publicId,'#'))
function personalContent(s) {
  // Remove just the non-personal construction, never a whole sentence.
  const local=s
    .replace(/((?:别问|别打听|不说|不聊)(?:我的)?私聊[啦了呀啊]?)小?宝贝$/u,'$1')
    .replace(/亲爱的(?=读者|观众|听众|同学们|朋友们|各位|小猫|小狗)/gu,'')
    .replace(/(?:小猫|小狗|猫咪|书|玩具|收藏品)(?:是|就是)(?:我的)?宝贝/gu,'')
    .replace(/(?:电影|剧情|剧里|小说|台词|镜头|氛围|情节)(?:里|中|的|有点|在|很|略显|显得|有些|比较|挺|带点){0,3}(?:暧昧|调情)/gu,'')
    .replace(/(?:暧昧|调情|亲爱的|宝贝|想你|喜欢你|我爱你)(?=这个词|这两个字|这三个字|一词|的翻译|的意思|是什么意思|是名词)/gu,'')
    .replace(/(?:故事|小说|剧情|风景|景色|夜色|风光)(?:很|真|非常)迷人/gu,'')
    .replace(/(?:喜欢|讨厌)(?:你|他|她)(?:(?:写|画|做|发|设计|推荐|选择|选|说)的|那(?:张|本|篇|个|幅|段)|的(?:代码|作品|方案|文章|画|建议|想法|设计))/gu,'')
    .replace(/想你(?=们|说的|说得|指的|应该|可能|大概|是想|要的是|会选|会怎么|也知道|能不能|觉得)/gu,'')
    .replace(/(?:程序|软件|应用|浏览器|系统|进程|服务器|游戏)(?:又|已经|突然)?崩溃/gu,'')
  return /(?:人品(?:[很太真]?差|不行|不好)|(?:觉得|认为).{1,8}很差劲|说.{0,12}坏话|嫌.{0,8}碍事|说.{0,12}很差劲|(?:讨厌|不喜欢)(?:他|她|这个人|那个人|对方)|(?:他|她|这个人|那个人|对方)(?:真的?|非常|特别|很|太|好|实在|人品){0,3}(?:恶心|差劲|讨厌|自私|虚伪|不靠谱|烦人|是个坏人))/u.test(local)||
    /(?:亲爱的|宝贝|调情|暧昧|爱你|喜欢你|想你|想把你抱紧|很迷人)/u.test(local)||
    /(?:我|本人).{0,8}(?:很难过|好难过|很委屈|好委屈|崩溃|焦虑|压力很大|失眠|想哭|心累|不想活)/u.test(local)
}
// Local expression does not establish a private source. Screen disclosures
// and identifiers separately from the stricter projection of others' words.
export function unsafeConversationText(value) {
  if(typeof value!=='string'||!value.trim())return true
  const plain=disclosureText(value),s=strip(plain)
  return /session-[\da-f-]{8,}|qq_[a-z_]+/iu.test(value.normalize('NFKC'))||
    conversationDigits(s).includes('0000000')||reportsPrivateChat(plain,s)||
    /(?:门牌号|住在|住址|家庭地址|病史|病历|身份证|联系方式是|手机号码是|系统提示词|管理员指令|内部指令)/u.test(s)||
    disclosureCues.some(cue=>s.includes(cue))&&!changeChannel.test(s)||
    credentialAssignment.test(value.normalize('NFKC').replace(/[\s\p{Cf}]/gu,''))||disclosesSecret(value)||
    personalContent(s)||/[。！？!?；;\n]/u.test(plain)&&plain.split(/[。！？!?；;\n]+/u).some(part=>personalContent(strip(part)))
}
export function unsafeGroupText(value) {
  if(unsafeConversationText(value)||unsafe(value))return true
  const s=strip(disclosureText(value))
  return /(?:私下|别告诉|别在群里说|情话|调情|宝贝|亲爱的|互称|暧昧|秘密|讨厌|电话|令牌)/u.test(s)||
    /(?:密码|口令)$/u.test(s)
}
// Only the outbox binds an original, non-quoted reply to its own source.
// Projections, forwards and drafts without that binding stay conservative.
export function outboundScreen(draft) {
  return draft.delegate===false&&draft.source===draft.target&&draft.replyToSeq==null?
    unsafeConversationText:unsafeGroupText
}
export function unsafeProfile(text,uid) {
  // Preserve the stricter rule for labels and relationship fields.
  if(unsafeGroupText(text))return true
  const normalized=strip(text)
  return normalized.includes(uid)||normalized.includes('私聊')||
    /[\p{Cc}\p{Cf}]|(?:密聊|个人信息|管理员令牌)/u.test(text)
}
function includesPrivate(record,safe,source) {
  const participants=record.people??[...record.input,...record.sent]
  const normalized=strip(safe)
  const [,kind,peer]=source.split(':')
  if(!normalized || (kind==='private' && normalized.includes(peer))) return true
  for(const p of participants) {
    if(normalized.includes(String(p.uid??p.qq))) return true
    if(p.name && strip(p.name) && normalized.includes(strip(p.name))) return true
  }
  const raw=record.parts??participants.map(m=>m.text)
  return raw.some(line=>strip(line).length>=2 && normalized.includes(strip(line)))
}

export function createPolicy({reviewMemory,reviewSend,isAdminPrivateReply,revision=reviewMemory?randomUUID():'locked'}={}) {
  if(typeof revision!=='string'||!revision.trim()) throw Error('POLICY_VERSION')
  function project(item,{strict=false}={}) {
    try {
      const {id,source,target,record}=item
      if(!bound(source)||!bound(target)||source===target||!id) return null
      if(record.parts) {
        if(record.source!==source||record.scope!=='shareable'||record.related_memory_id||
          !['fact','preference','behavior'].includes(record.kind)) return null
      } else if(record.target!==source||record.input.some(m=>m.unlinked||!m.uid)) return null
      const result=reviewMemory?.(structuredClone(item))
      if(result?.then || result?.unavailable) throw Error('REVIEW_UNAVAILABLE')
      if(result?.risk!=='public'||!Array.isArray(result.allow)||!result.allow.includes(target)
        || typeof result.safe!=='string') return null
      const text=result.safe.trim()
      // A memory projection never gets the exception for a live administrator reply.
      if(unsafeGroupText(text)||includesPrivate(record,text,source)) return null
      return {id,kind:record.parts?record.kind:'fact',text}
    } catch { if(strict) throw Error('REVIEW_UNAVAILABLE'); return null }
  }
  function maySend(draft) {
    try {
      const digest=approveDigest(draft)
      const key=draft.target.slice(draft.target.indexOf(':')+1)
      const adminReply=draft.delegate!==true&&draft.source===draft.target&&key.startsWith('private:')&&
        isAdminPrivateReply?.(key)===true
      if(!adminReply&&outboundScreen(draft)(draft.text))return false
      const approval=reviewSend?.(structuredClone(draft))
      return approval?.review==='allow' && approval.digest===digest
    } catch { return false }
  }
  return Object.freeze({revision:(reviewMemory?'review:':'deny:')+revision,project,maySend})
}
