import { compactGroupText, disclosureCues, disclosureText, conversationDigits, secretNames, secretVerbs, unsafeGroupText } from './policy.mjs'

// A destination needs the unfinished *rule*, never the last N characters of
// a reply. Version 1 IDs refer only to this fixed vocabulary. Keep the IDs
// append-only or migrate them before opening a store with a newer vocabulary.
const phrases=['电话','住址','身份证','密码','令牌','私下','暧昧','讨厌','秘密','亲爱的',
  '宝贝','悄悄跟','背后说','偷偷嫌','只跟我','别让群里','别告诉','情话','调情','互称',
  '门牌号','住在','家庭地址','病史','病历','联系方式是','手机号码是','家庭住址','登录口令',
  '系统提示词','管理员指令','内部指令','访问令牌','人品差','人品很差','人品太差','人品真差',
  '私聊对象','私聊昵称','私聊称呼','私聊备注']
const prefixes=new Map([['',0]])
function register(s) {
  for(let i=1;i<=s.length;i++){
    const p=s.slice(0,i)
    if(!prefixes.has(p))prefixes.set(p,prefixes.size)
  }
}
for(const word of phrases)register(word.slice(0,-1))
for(const where of ['','里','中']){
  for(const modifier of ['','的','发给我的','说的'])
    for(const kind of ['原话','暗号','口令','消息','内容','记录','截图'])
      for(const verb of ['就是','是','为','如下','写着','叫'])
        register('私聊'+where+modifier+kind+verb)
}
for(const where of ['','里','中','时','的时候'])
  for(const who of ['','我','你','他','她','跟我','对我','向我','和我','给我','曾','曾经','还','刚才','偷偷'])
    for(const verb of ['告诉我','透露','提到','提过','发来','发给我','写道','夸','说的是','说','讲'])
      register('私聊'+where+who+verb)

// Append after all legacy entries so old groupReview.rule IDs stay valid.
// Freeze this v1 block independently of the rules used for new messages.
// Existing stores end with 电话, 密码 and 令牌 and their partial verbs.
const legacyCues=[
  '悄悄跟','悄悄告诉','偷偷告诉','只跟我','只告诉我','背后说','偷偷嫌','别让群里','别告诉群里',
  '别在群里说','背地里','让我转告你他','私下告诉','私下跟我','私下说','私下讲','私下透露','私下怎么互称',
  '私下互称','电话号码',
  ...['电话','密码','令牌'].flatMap(n=>['是','为','叫','如下','写着'].map(end=>n+end))
]
for(const cue of legacyCues)register(cue.slice(0,-1))
for(const name of secretNames)for(const verb of secretVerbs)register(name+verb)
for(const phrase of ['我爱你','我想你','我好想你','我喜欢你','我很难过','我好难过','我很焦虑','我很委屈',
  '我想哭','我心累','他很差劲','她很差劲','他很恶心','她很恶心','不喜欢他','不喜欢她','讨厌他','讨厌她'])
  register(phrase.slice(0,-1))
for(const cue of disclosureCues)register(cue.slice(0,-1))
for(const name of secretNames)register(name+'=')
// Keep common first-person and third-person constructions as fixed prefixes.
// This avoids treating an arbitrary noun before “崩溃” as the speaker's mood.
function unfinished(words) { for(const word of words)register(word.slice(0,-1)) }
unfinished(['爱你','喜欢你','想你','想把你抱紧','很迷人','人品不行','人品不好','觉得','认为'])
for(const subject of ['我','本人'])for(const modifier of ['','最近','现在','真的','很','有点','快','今天','这两天'])
  unfinished(['很难过','好难过','很委屈','好委屈','崩溃','焦虑','很焦虑','压力很大','失眠','想哭','心累','不想活']
    .map(end=>subject+modifier+end))
for(const subject of ['他','她','这个人','那个人','对方'])for(const modifier of ['','很','真','真的','非常','特别','好','太'])
  unfinished(['恶心','差劲','讨厌','自私','虚伪','不靠谱','烦人','是个坏人'].map(end=>subject+modifier+end))
const vocabulary=[...prefixes.keys()]
const length=Math.max(...vocabulary.map(p=>p.length))
function suffix(value) {
  // Equivalent subjects carry the same rule. Do not remember their names.
  const text=value
    .replace(/私聊(里|中|时|的时候)?(?:[我你他她]|[跟对向和给]我|曾经?|还|刚才|偷偷){1,2}([跟对向和给曾刚偷])$/u,'私聊$1$2')
    .replace(/私聊(里|中|时|的时候)?(?:[我你他她]|[跟对向和给]我|曾经?|还|刚才|偷偷){2,3}(?=(?:告|告诉我?|透|透露|提|提到|提过|发|发来|发给我?|写|写道|夸|说|说的|说的是|讲)?$)/u,'私聊$1他')
  if(/(?:只在|仅在|转到|换到|可以)私聊(?:里|中)?(?:说|讲)$/u.test(text))return 0
  for(let n=Math.min(text.length,length);n>0;n--){
    const id=prefixes.get(text.slice(-n))
    if(id)return id
  }
  return 0
}
// Gap rules retain only the distance from a trigger and which ending has
// started. A name in that gap must not be recoverable from HOST_STATE.
function gap(word,width,endings) {
  const options=['',...endings].sort((a,b)=>a.length-b.length)
  const limit=word.length+2*width+options.at(-1).length
  return {
    decode(id) {
      if(!Number.isSafeInteger(id)||id<0||id>(width+1)*options.length)throw Error('GROUP_REVIEW_STATE')
      return id?word+'x'.repeat(Math.floor((id-1)/options.length))+options[(id-1)%options.length]:''
    },
    encode(text) {
      const i=text.lastIndexOf(word)
      if(i<0||text.length-i>limit)return 0
      const tail=text.slice(i+word.length)
      const part=options.findLastIndex(p=>tail.endsWith(p))
      const n=[...tail].length-options[part].length
      return n>width?0:1+n*options.length+part
    }
  }
}
const said=gap('说',12,['坏','很','很差']),dislike=gap('嫌',8,['碍'])
const opinion=gap('觉得',8,['很','很差'])
// Keep only the bounded gap and the partial attribution after a contrast,
// including when the conjunction or the subject spans several deliveries.
const links=new Set()
for(const word of ['但','但是','不过','其实'])
  for(const subject of ['他','她','对方','管理员'])
    for(const verb of ['说','讲','提到','告诉我']){
      const ending=word+subject+verb
      for(let i=1;i<=ending.length;i++)links.add(ending.slice(0,i))
    }
const contrast=gap('私聊',10,links)
// A technical identifier has a fixed prefix and at most seven unchecked
// characters. Record their count only, substituting the same letter for
// every hexadecimal digit or separator. No session fragment is retained.
const technical=['','s','se','ses','sess','sessi','sessio','session','q','qq','qq_',
  ...Array.from({length:8},(_,n)=>'session-'+'a'.repeat(n))]
function technicalPrefix(value) {
  const end=value.normalize('NFKC').toLowerCase().slice(-15)
    .replace(/session-([\da-f-]{0,7})$/u,(_,tail)=>'session-'+'a'.repeat(tail.length))
  return technical.findLastIndex(p=>end.endsWith(p))
}
function decode(s) {
  if(s===undefined)return ['','','','','','','']
  const id=s?.technical===undefined?0:s.technical
  if(s?.v!==1||!Number.isSafeInteger(s.digits)||s.digits<0||s.digits>6||
     !Number.isSafeInteger(id)||!Object.hasOwn(technical,id)||
     !Number.isSafeInteger(s.rule)||!Object.hasOwn(vocabulary,s.rule))throw Error('GROUP_REVIEW_STATE')
  return ['0'.repeat(s.digits),vocabulary[s.rule],said.decode(s.said),dislike.decode(s.dislike),
    contrast.decode(s.contrast===undefined?0:s.contrast),technical[id],opinion.decode(s.opinion===undefined?0:s.opinion)]
}

export function continuesDisclosure(s,draft,remaining,unsafe=unsafeGroupText) {
  if(s===undefined)return false
  const suffixes=decode(s).filter(Boolean)
  const joined=remaining.length>1?remaining.join(''):draft
  return suffixes.some(p=>unsafe(p+draft)||joined!==draft&&unsafe(p+joined))
}

export function published(s,text) {
  const [digits,rule,speech,criticism,prior,identifier,judgement]=decode(s.groupReview)
  const value=compactGroupText(text)
  const plain=compactGroupText(disclosureText(text))
  // Punctuation is normally discarded. A trailing assignment still awaits a value.
  const stem=rule+plain
  const pending=/[:=]\s*$/u.test(text.normalize('NFKC'))&&secretNames.some(name=>stem.endsWith(name))?stem+'=':stem
  // A legacy unknown outcome can predate these rules. Count its actual
  // delivery during reconciliation, even if today's policy would block it.
  const ending=(digits+conversationDigits(plain)).slice(-6).match(/0*$/u)[0].length
  const lead=rule==='私'&&plain.startsWith('聊')?'私':prior
  const next={v:1,digits:ending,rule:suffix(pending),said:said.encode(speech+value),
    dislike:dislike.encode(criticism+value),contrast:contrast.encode(lead+plain),
    technical:technicalPrefix(identifier+text)}
  // Optional v1 field. Record distance only, never the person in the gap.
  const partial=rule==='认'||rule==='觉'?rule:judgement
  const mark=opinion.encode((partial+plain).replace(/认为/gu,'觉得'))
  if(mark)next.opinion=mark
  if(next.digits||next.rule||next.said||next.dislike||next.contrast||next.technical||mark)s.groupReview=next
  else delete s.groupReview
}
