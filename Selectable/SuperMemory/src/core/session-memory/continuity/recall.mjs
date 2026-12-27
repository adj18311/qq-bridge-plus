// Optional Desktop prepare hook. Refer to the exact received lines in place.
// These are lexical cues, never a fact ledger, a chronology of real actions
// or a reason to rewrite, discard or merge a participant's statement.
const evidence='仅索引本轮材料中的原话。no 为空表示当前来信，index 从 1 开始。'+
  '“我”通常指该条说话人，引语除外。同名不证明同一人，群聊中的“你、他、她”指向未定。'+
  '标记只反映措辞。计划、提议、采纳和发出消息都不代表已经完成。声称完成也只是一方的说法。'+
  '更正只涉及原话对应的事项。没有早期记录或没有证据不等于事情没发生。'

// The same result verb can mark a precondition ("挂好了再来") or a
// near-future outcome ("快挂好了"). Inspect its immediate context.
const completion=/(?:已完成|(?:完成|做完|办完|做好|办妥|搞定|寄出|交付|送到|发出|贴好|贴完|挂好|订好|买好|放好)了)/u
const pending=new RegExp(
  '(?:等|待|一旦|快|马上|即将|就要|差(?:一)?点|差不多|还差|接近|以为|应该)[^。！？!?\\n]{0,24}'+completion.source+
  '|'+completion.source+'(?:以后|之后|的话|[，,]?\\s*(?:[我你他她咱]们?|大家)?(?:再|就|才|请|记得|告诉)|[吧呢])','u')
const uncertain=[
  ['条件或未完成',pending],
  ['提问',/[?？]|吗|是否|有没有|是不是|行不行|能不能|谁|哪天/u],
  ['提议',/建议|提议|要不|不如|可以试|要不要|考虑一下/u],
  ['猜测',/我猜|猜测|估计|可能|大概|也许|好像|似乎|没准|说不定|应该是/u],
  ['玩笑',/玩笑|逗你|逗大家|闹着玩|瞎说|骗人的/u],
  ['转述或引语',/听说|据说|转述|传闻|[他她你们]说|有人说|(?<!确定叫|定为|就叫|就用)[“「『"‘]|说[：:]/u],
  ['假设',/如果|假如|要是|只要|万一|假设/u]
]
function cues(text,group){
  if(text==='[内容未提供]')return ['内容未提供']
  const tags=uncertain.filter(([,pattern])=>pattern.test(text)).map(([name])=>name)
  // Only the whole question or idiom absorbs its negative particle.
  // In “我还是不同意” the preceding 是 by itself says nothing about 不.
  const rest=text.replace(/是不是|行不行|能不能|有没有|要不要|要不|不如|说不定/gu,' ')
  if(/不|别[选用去做再]|未(?!来)|没(?!准)|并非|否认|作废|取消|撤回/u.test(rest))tags.push('否定')
  const tentative=tags.length>0
  if(group&&/[你他她]/u.test(text))tags.push('指代待核')
  if(/更正|说错|纠正|改成|改为|改到|改在|作废|撤回|口误/u.test(text))tags.push('更正')
  const future=/计划|打算|准备|预计|将会|将要|将于|我(?:们)?会|我来|要去|稍后|晚点|待会|等会|回头|到时|改天|明[天晚早日]|后天|下(?:个)?(?:周|星期|月)|以后/u.test(text)
  if(future)tags.push('计划或将来')
  if(!tentative){
    if(/采纳|敲定|拍板|决定|定下|定了|定在|定为|确定叫|选定|就按|就用|就选|就这么[定办]|同意/u.test(text))tags.push('采纳措辞')
    if(!future&&completion.test(text))tags.push('声称完成')
  }
  return tags
}

function speaker(message,side,group){
  if(side==='sent')return '助手'
  if(!group)return '对方'
  // Resident uses the generated alias in name only when no display label
  // was supplied. Arbitrary or duplicate display names are never join keys.
  const alias=message.member??message.name
  return /^成员[1-9]\d{0,5}$/u.test(alias)?alias:'群友（未关联）'
}

export function recallData(packet,scope){
  const {target,kind,history}=packet
  if(scope?.target!==target||scope.kind!==kind)throw Error('RECALL_SCOPE')
  // Desktop's data guard excludes long numbers. An array reference still
  // points at the actual no in the original packet beyond that threshold.
  const ref=i=>history[i].no<1e6?history[i].no:'history['+i+'].no'
  const count=history.length,group=kind==='group'
  const coverage={first:count?ref(0):null,last:count?ref(count-1):null,count,
    earlierMissing:count?history[0].no>1:null}
  const sources=[]
  let shortened=false
  // Index the newest lines first, then restore reading order. The original
  // complete lines and any earlier, unindexed corrections stay in history.
  scan:for(let i=count;i>=0;i--){
    const row=i===count?packet:history[i],no=i===count?null:ref(i)
    for(const side of ['sent','input']){
      const list=row[side]??[]
      for(let j=list.length-1;j>=0;j--){
        if(sources.length===96){shortened=true;break scan}
        const m=list[j]
        sources.push({no,side,index:j+1,speaker:speaker(m,side,group),cues:cues(m.text,group)})
      }
    }
  }
  const data={coverage,evidence,shortened,sources:sources.reverse()}
  // Never turn a valid near-limit prompt into an error for optional metadata.
  const bytes=Buffer.byteLength(JSON.stringify(packet).replace(/[\u2028\u2029]/gu,'000000'))
  const space=2*1024*1024-bytes-8192
  if(Buffer.byteLength(JSON.stringify(data))<=space)return data
  const short={coverage,evidence,shortened:true,sources:[]}
  if(Buffer.byteLength(JSON.stringify(short))<=space)return short
}
