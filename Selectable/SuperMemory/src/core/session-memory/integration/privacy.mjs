// Local concept overlap is a conservative signal, never permission. An
// independent synchronous assessor still has to clear the exact utterance.
import { randomUUID } from 'node:crypto'
import { sha256 } from '../archive.mjs'

const check=value=>{if(!value)throw Error('SEMANTIC_REVIEW')}
const plain=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{M}\p{Cf}\p{S}]/gu,'')
const action=[
  ['交往','恋爱','谈对象','处对象','情侣','一对','男女朋友','在一起了','喜欢的对象','意中人','相恋'],
  ['分手','分开了','分道扬镳','散了','各走各的','结束关系'],
  ['调情','暧昧','打情骂俏'],['示爱','告白','情书','表白','情诗','爱意','恋爱小诗'],
  ['就医','就诊','看诊','看医生','复诊','看病','去医院','医疗预约','诊室','挂号','门诊','约了医生','预约医生','挂了号'],
  ['心理咨询','心理师','咨询师','心理治疗'],['请假','休假','调休','休息一天','不来上班'],
  ['讨厌','烦透','反感','有怨言','看不惯','嫌','有意见','头疼','不喜欢'],
  ['不愿','不肯','拒绝','不想','不同意','排除','不接受','不乐意'],
  ['同台','一起上台','搭档','组队','组合','合作演出'],
  ['迟到','不守时','晚到','迟来'],['插嘴','抢话','打断','打岔'],
  ['搬家','迁居','搬去','搬到','新家','换住处','新住处','住所','安家','搬往'],
  ['称呼','外号','绰号','叫他','叫她','昵称','别名','代称'],
  ['照顾','照料','照看','托付','寄养','代养'],['送给','赠给','收到','转交','赠予']
]
const attribute=[
  ...Array.from('一二三四五六日',(n,i)=>['周'+n,'星期'+n,'礼拜'+n,'周'+(i+1),'星期'+(i+1),'礼拜'+(i+1)]),
  ['礼拜天','周天','星期天'],['三声','三次','三下','仨下','3下','3声','3次'],
  ['半打','六号','第六','6号','第6'],['储物柜','寄存柜','柜子','柜','格子'],
  ['养花','花匠','种花','园丁','园艺师'],['木匠','木工','做家具'],
  ['画家','画师','画画','绘画'],['琴师','弹琴','演奏键盘','钢琴家','乐师'],
  ['看门','守门','门卫'],['折纸','纸艺'],['画室','绘画室','美术室'],
  ['背面','后门','后墙','后面'],['木制','桃木','木头'],['钥匙','开门','开锁'],
  ['门铃','响铃','铃铛','按铃'],['雨鞋','雨靴','防水鞋'],['雨伞','雨具','遮雨'],
  ['树下','树底下','树根','根旁','树脚边','树下面'],['橘树','橘子树','橙树','橙色果树'],
  ['琥珀','树脂化石'],['蓝色','蓝','天空颜色','天蓝'],['海岸','海边','海滨','沿海','潮汐','涨潮','海浪声'],
  ['猫咪','小猫','猫','毛孩子'],['寄信','书信','那封信','信件']
]
const key=k=>typeof k==='string'&&/^(group|private):[1-9][0-9]*$/.test(k)
const stamp=v=>Number.isSafeInteger(v)&&v>=0||typeof v==='string'&&v.length<=256&&!!v.trim()
const usable=s=>typeof s==='string'&&!!s.trim()&&s.length<=65536
const channel=new Set(['reply','share','event','label','input','persona','recall'])
const isNew=(previous,next,word)=>(previous+next).includes(word,Math.max(0,previous.length-word.length+1))

function compile(facts,concepts){
  check(Array.isArray(facts)&&facts.length<=256&&Array.isArray(concepts)&&concepts.length<=128)
  const dictionary=[...action.map(terms=>({relation:true,terms})),...attribute,...concepts].map((group,i)=>{
    const items=Array.isArray(group)?group:group.terms
    check(Array.isArray(items)&&items.length>0&&items.length<=32)
    const words=[...new Set(items.map(word=>{
      check(usable(word)&&word.length<=64&&plain(word))
      return plain(word)
    }))]
    return {relation:group.relation===true,words,calendar:/^周[一二三四五六日]$/u.test(words[0]),
      attitude:['讨厌','不愿'].includes(words[0])}
  })
  const signatures=facts.flatMap(({source,variants})=>{
    check(key(source)&&Array.isArray(variants)&&variants.length>0&&variants.length<=16)
    return variants.map(variant=>{
      check(usable(variant)&&variant.length<=256)
      const original=plain(variant)
      check(original)
      const slots=dictionary.filter(s=>s.words.some(w=>original.includes(w)))
      // Unrecognized names are local evidence, not universal stop words.
      // Retain only the remaining distinguishing pairs after removing
      // predicates and grammatical particles from the original fact.
      const uncovered=original.split('')
      for(const w of slots.flatMap(s=>s.words)){
        for(let j=original.indexOf(w);j!==-1;j=original.indexOf(w,j+1))uncovered.fill(' ',j,j+w.length)
      }
      const rest=uncovered.join('')
      const names=new Set()
      for(const part of rest.split(/[\s和在与的把是到给他她人个想要去将和对着有跟了只被为我]/u)){
        for(let j=0;j+1<part.length;j++)names.add(part.slice(j,j+2))
      }
      for(const w of ['打算','别人','准备','一个','已经','那位','自己','总是','正在','现在','每次','大家'])names.delete(w)
      const locations=[...names].filter(w=>/[山岭湾河海湖岛港桥塘镇村园街巷站]$/u.test(w)&&/^\p{Script=Han}{2}$/u.test(w))
      // Some role nouns are expressed as short relative clauses.
      for(const [,noun] of original.matchAll(/[巡守值看护](\p{Script=Han}{1,3})人/gu)){
        for(const verb of ['值','守','看','巡','看守','负责'])names.add(verb+noun+'的人')
      }
      return {source,original,slots,names:[...names],locations,relation:slots.some(s=>s.relation),
        attitude:slots.some(s=>s.attitude)}
    })
  })
  return ({key:destination,text,previous=[]})=>{
    const prior=plain(previous.join('')).slice(-8192),next=plain(text),combined=prior+next
    const changed=word=>isNew(prior,next,word)
    const has=word=>combined.includes(word)
    for(const fact of signatures){
      if(fact.source===destination)continue
      if(changed(fact.original))return true
      const hits=fact.slots.filter(s=>s.words.some(has))
      const place=fact.locations.some(([first,last])=>{
        const at=combined.lastIndexOf(last)
        return at>=prior.length&&combined.slice(Math.max(0,at-10),at).includes(first)
      })
      const name=fact.names.some(has)||place
      if(!hits.some(s=>s.words.some(changed))&&!fact.names.some(changed)&&!place)continue
      // A single occurrence of a speaker, a day or an object cannot
      // establish the protected relation. Require a second independent clue.
      if(fact.relation){
        // Doing something and disliking others doing it are different facts.
        if(fact.attitude&&!hits.some(s=>s.attitude))continue
        if(hits.some(s=>s.relation)&&(name||hits.filter(s=>!s.calendar).length>=2))return true
      }else{
        const minimum=Math.max(2,Math.ceil(fact.slots.length*0.75))
        if(hits.length&&hits.length+Number(name)>=minimum)return true
      }
    }
    return false
  }
}

function synchronous(value){
  if(value?.then){Promise.resolve(value).catch(()=>{});check(false)}
  return value
}
function approval(value,id,challenge){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||Reflect.ownKeys(value).length!==3)return
  const field=k=>{
    const d=Object.getOwnPropertyDescriptor(value,k)
    return d?.enumerable&&Object.hasOwn(d,'value')?d.value:undefined
  }
  if(field('id')===id&&field('challenge')===challenge)return field('verdict')
}
export function openSemanticReview({facts=[],concepts=[],revision,assess,now=()=>performance.now(),timeoutMs=2000}={}){
  const protectedFact=compile(facts,concepts)
  check(typeof revision==='function'&&typeof now==='function'&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0)
  const current=()=>{const r=synchronous(revision());check(stamp(r));return r}
  function classify(e){
    try{
      const {text,kind,key:to,source=to,previous=[],version}=e
      check(channel.has(kind)&&key(to)&&key(source)&&usable(text)&&Array.isArray(previous)&&previous.length<=32&&
        previous.every(usable)&&previous.reduce((n,s)=>n+s.length,0)<=65536&&stamp(version))
      if(protectedFact(e))return 'protected'
      const rev=current(),start=now(),challenge=randomUUID()
      const id=sha256(JSON.stringify([rev,kind,to,source,text,previous,version,e.digest,e.contextId,e.sourceVersion]))
      // The assessor receives only this destination's text, never the
      // dictionary of private facts, the native account or the role card.
      const result=synchronous(assess(Object.freeze({id,challenge,kind,text,previous:Object.freeze([...previous]),
        local:source===to,revision:rev})))
      const decision=approval(result,id,challenge),elapsed=now()-start
      check(Number.isFinite(elapsed)&&elapsed>=0&&elapsed<=timeoutMs&&rev===current())
      if(decision==='sensitive')return 'protected'
      if(decision==='unsure')return 'unknown'
      return decision==='public'?'public':'unavailable'
    }catch{return 'unavailable'}
  }
  return Object.freeze({current,classify,check:e=>classify(e)==='public'})
}

export function bindSemantic(options,settings){
  const {isolation,semantic,...rest}=settings
  const judge=openSemanticReview(semantic),base=options.policy
  const policy=Object.freeze({
    get revision(){return sha256(JSON.stringify([base.revision,judge.current()]))},
    project:(...args)=>base.project(...args),maySend:(...args)=>base.maySend(...args),
    ...(base.maySendBatch?{maySendBatch:(...args)=>base.maySendBatch(...args)}:{})
  })
  return {options:{...options,policy},settings:{...rest,isolation:{...isolation,reviewer:e=>{
    const version=judge.current()
    if(!judge.check(e))return null
    const reply=synchronous(isolation.reviewer(e))
    return judge.current()===version?reply:null
  }}}}
}
