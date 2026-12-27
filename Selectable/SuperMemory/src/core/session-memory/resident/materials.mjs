// Trusted model guidance only. Never infer adoption from a receipt, or
// persist an interpretation in the conversation or in a shared projection.
export const historyGuide='回忆时区分来源。history 的 input 是来信，sent 是你自己说过的话。按原话核对说话人，转述时从你现在的视角说，别照搬对方的“我”和“你”。建议、提问、猜测不代表已采纳或已发生。未确认的细节略去，追问时说明仍是提议。明确采纳才算决定，有更正以最新更正为准。'

// Reassemble only the pages supplied by the runtime's restore/readRecent
// barrier. A parse error is reported without a parser excerpt from the chat.
const need=ok=>{if(!ok)throw Error('INCOMPLETE_MATERIAL')}
export function decodePages(pages,target,special=false){
  const joined=new Map(),rows=[],events=[]
  need(pages.length>0)
  for(const [idx,page] of pages.entries()){
    need((special||page.target_session_id===target)&&page.pages===pages.length&&page.page===idx+1)
    for(const part of page.items){
      const item=joined.get(part.id)??{count:part.parts,data:[]}
      need(Number.isSafeInteger(part.parts)&&item.count===part.parts&&
        part.part===item.data.length+1&&part.part<=item.count&&typeof part.data==='string')
      item.data.push(part.data)
      joined.set(part.id,item)
    }
  }
  for(const [id,item] of joined){
    need(item.data.length===item.count)
    let data
    try{data=JSON.parse(item.data.join(''))}catch{need(false)}
    if(!special&&id.startsWith('round:')){
      need(id==='round:'+data.no&&Number.isSafeInteger(data.no)&&data.no>0&&
        follows(data,rows.at(-1))&&Array.isArray(data.input)&&Array.isArray(data.sent))
      rows.push(data)
    }else{
      need(id===(special?'':'event:')+data.id&&/^SP-\d+$/.test(data.id)&&data.parts?.length===5)
      events.push(data)
    }
  }
  return {rows,events}
}
export function recentRows(read,target){
  const first=read(1)
  need(Number.isSafeInteger(first?.pages)&&first.pages>=1&&first.pages<=4096)
  const pages=[first]
  for(let i=2;i<=first.pages;i++)pages.push(read(i))
  return decodePages(pages,target).rows
}

// Only host-selected gaps carry an explicit distance from a verified predecessor.
export function follows(row,previous){
  if(!previous)return row.omitted===undefined
  if(row.omitted===undefined)return row.no===previous.no+1
  return Number.isSafeInteger(row.omitted)&&row.omitted>0&&row.no-previous.no-1===row.omitted
}
export function mergeRows(previous,recent,retain,managed=false){
  const byNo=new Map(previous.map(item=>[item.no,item]))
  for(const row of recent){
    const prior=byNo.get(row.no)
    if(prior){
      const {omitted,...data}=prior
      need(JSON.stringify(managed?data:prior)===JSON.stringify(row))
    }
    byNo.set(row.no,row)
  }
  const rows=[...byNo.values()]
  if(managed){
    // Only verified, intentionally bounded snapshots reach this path. Keep
    // their true round numbers and identify any omitted span explicitly.
    rows.sort((a,b)=>a.no-b.no)
    return rows.filter(r=>r.no>=retain).map(({omitted,...r},i,list)=>{
      const skipped=i?r.no-list[i-1].no-1:0
      return skipped?{...r,omitted:skipped}:r
    })
  }
  need(rows.every((v,i)=>!i||v.no===rows[i-1].no+1))
  return rows.slice(-retain)
}
