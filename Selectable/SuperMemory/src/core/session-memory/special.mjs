import { z } from 'zod'
import { identity } from './config.mjs'

// Each variable value is a JSON literal in an indented block, never Markdown syntax.
const labels = ['一、触点', '二、我的想', '三、变', '四、我的回', '五、回声']
const timestamp = z.iso.datetime({ offset: true }).refine(s => Number.isFinite(Date.parse(s)))
const id = z.string().regex(/^SP-[0-9]{6,15}$/).refine(s => Number(s.slice(3))>0 && eventId(Number(s.slice(3)))===s)
const binding = z.string().refine(s => {
  const [sid,kind,qq] = s.split(':')
  try { return identity({sid,kind,qq}) === s } catch { return false }
})
const person = z.strictObject({ qq:z.string().regex(/^[1-9][0-9]*$/), name:z.string() })
const entry = z.strictObject({
  id, source:binding, at:timestamp, recordedAt:timestamp,
  people:z.array(person), scope:z.enum(['private','origin','shareable']),
  kind:z.enum(['fact','preference','behavior','emotion','hypothesis','opinion']),
  related_memory_id:z.strictObject({source:binding, id}).optional(),
  parts:z.array(z.string()).length(5)
}).refine(e => Date.parse(e.at) <= Date.parse(e.recordedAt) && e.parts.slice(0,4).every(part=>part.trim().length>0) &&
  !/^(我成长了|我更懂了)[。！!]*$/.test(e.parts[2].trim()) &&
  !(e.related_memory_id?.source === e.source && e.related_memory_id.id === e.id))

export function eventId(n) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 999_999_999_999_999) throw Error('EVENT_ID')
  return 'SP-' + String(n).padStart(6,'0')
}

// Required user-authored instructions. Never parse these lines as event data.
const managedHeader=`这是用于保存特殊记忆的文件，记忆的记录格式为:记忆（一条只写一件事）
├─ 一、触点 …………… 事情怎么进来的
│   ├─ 谁（人 / 另一个 AI / 我自己 / 机器）
│   ├─ 何时
│   └─ 说了什么、做了什么（原话照抄，不转述成"他有点不高兴"）
│
├─ 二、我的想 ………… 不设限，冒出来什么都记
│   ├─ 推理、判断、犹豫、拿不准
│   ├─ 错判（最值钱）
│   └─ 联想、走神、没来由的念头、明知没用还想了一下的
│       ⚠ 只挑"像样的"写，就不像人了
│
├─ 三、变 …………… 我被改成了什么（不许空话）
│   ├─ 心情：憋屈 / 松口气 / 发怵 / 无所谓
│   ├─ 性子：以后遇到 X 我会 Y（能验证的那种）
│   └─ 对人的看法：对谁、有没有挪动
│       ⚠ 不许写"我成长了""我更懂了"
│
├─ 四、我的回 ………… 我怎么出去
│   ├─ 说了什么
│   ├─ 做了什么
│   └─ 什么语气
│
└─ 五、回声 …………… 回完之后又发生的事（最像人的一环）
    ├─ 因为这个回，又冒出什么念头
    └─ 第二层变：上面的"变"之外，又挪了一下没有

`

export function specialText(events,managed=false) {
  const lines = ['# 特殊记忆']
  let last = 0
  for (const candidate of events) {
    const parsed = entry.safeParse(candidate)
    if (!parsed.success) throw Error('INVALID_EVENT')
    const {parts, ...meta} = parsed.data
    const n = Number(meta.id.slice(3))
    if (meta.source !== events[0].source || eventId(n)!==meta.id || n<=last) throw Error('EVENT_ORDER')
    last = n
    lines.push('', '## '+meta.id+' · '+meta.at, '', '    '+JSON.stringify(meta))
    labels.forEach((label,i) => lines.push('', '### '+label, '', '    '+JSON.stringify(parts[i])))
  }
  return (managed?managedHeader:'')+lines.join('\n')+'\n'
}

export function parseSpecial(text, source) {
  const managed=text.startsWith(managedHeader)
  const body=managed?text.slice(managedHeader.length):text
  const data = body.split('\n').filter(line => line.startsWith('    '))
  const events = []
  try {
    for (let i=0; i<data.length; i+=6) {
      const meta = JSON.parse(data[i])
      if (meta.source !== source) throw Error()
      events.push({...meta,parts:data.slice(i+1,i+6).map(s=>JSON.parse(s))})
    }
    if (specialText(events,managed) !== text) throw Error()
    return events
  } catch { throw Error('INVALID_SPECIAL_FILE') }
}

export function describeEvents(events) {
  const available = new Set(events.map(e => e.source+'/'+e.id))
  return events.map(e => {
    const ref = e.related_memory_id
    return ref ? {...e,relatedAvailable:available.has(ref.source+'/'+ref.id)} : e
  })
}
