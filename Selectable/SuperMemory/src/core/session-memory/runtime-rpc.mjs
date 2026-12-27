import { z } from 'zod'
import { superMemoryTools } from './host.mjs'

export const superMemoryPath='/api/socialV2/session-memory'
const key=z.string().regex(/^(private|group):[1-9]\d*$/)
const envelope=z.strictObject({key,name:z.string(),args:z.record(z.string(),z.unknown())})
const denied='会话身份、权限或工作状态已变化，请重新检查。'

// Mounted inside the existing authenticated agent router. The key is only a
// claim. The runtime must verify its live agent token and resolve the session.
export async function serveSuperMemoryTool(runtime,{req,res,readBody,sendJson}) {
  const controller=new AbortController()
  let delivery
  const complete=accepted=>{
    const batch=delivery
    delivery=undefined
    if(accepted)batch?.commit()
    else batch?.release()
  }
  const cancel=()=>{controller.abort();complete(false)}
  res.once('close',cancel)
  try {
    const token=req.headers['x-agent-token']
    // This wire protocol has no isolated consumer or proof exchange.
    const cooperative=runtime?.requireDiscardProof===true
    if(!runtime||cooperative&&typeof runtime.basicControl!=='function'||req.method!=='POST'||
       req.headers['x-agent-call']!=='1'||typeof token!=='string'||!token)
      throw Error('FORBIDDEN')
    const data=envelope.parse(await readBody())
    if(controller.signal.aborted||res.destroyed)return
    // Never expose a resident driver, acknowledgements, delivery or delegation.
    const invoke=cooperative?runtime.basicControl:runtime.invoke.bind(runtime)
    const result=await invoke({key:data.key,token},data.name,data.args,controller.signal,batch=>{delivery=batch})
    if(controller.signal.aborted||res.destroyed){complete(false);return}
    if(delivery){
      res.once('finish',()=>complete(true))
      res.once('close',()=>complete(false))
    }
    sendJson({ok:true,result})
  } catch {
    complete(false)
    if(!controller.signal.aborted&&!res.destroyed)sendJson({ok:false,error:denied},403)
  } finally {res.off('close',cancel)}
}

// Dedicated MCP process. Keep both the normal agent-call marker (agentApi)
// and the per-chat token. Never pass either credential into the inbox.
const note=z.string().max(320)
const specialRequest=z.strictObject({
  action:z.enum(['read','add','revise','remove']),
  throughSeq:z.number().int().positive().optional(),version:z.number().int().nonnegative().optional(),
  id:z.string().regex(/^SP-[0-9]{6,15}$/).optional(),notes:z.array(note).length(3).optional(),
  kind:z.enum(['fact','preference','behavior','emotion','hypothesis','opinion']).optional()
})
export function parseSpecialRequest(raw){
  return specialRequest.parse(raw)
}
function controls(){
  return [superMemoryTools().find(tool=>tool.name==='qq_takeover'),
    {name:'qq_check_takeover',flag:'checkTakeover',description:'只查看本会话的接管状态。接管者继续使用 qq_wait_for_messages，按返回的 key 处理当前来信。被接管的一方收到 controlChanged 后结束本轮。',guidance:'',schema:z.strictObject({})},
    {name:'qq_supermemory_cross_read',flag:'supermemoryCrossRead',guidance:'',schema:z.strictObject({}),
      description:'自主交叉读取其他会话已归档的普通记忆和特殊事件，只返回增量。成功后从当前会话已完成轮数重新计时，无增量也重置。关闭、繁忙或失败时不重置。more 为真时还有内容。仅作回忆，保护私聊隐私。'},
    {name:'qq_supermemory_special',flag:'supermemorySpecial',guidance:'',schema:specialRequest,
      description:'本会话特殊记忆。read 查看版本和近期事件。由你自主决定是否记录，无需询问用户或等待确认。add 为追加操作，throughSeq 和 version 可省略，宿主会使用当前已展示来信和最新版本。若提供它们，宿主仍会校验来信归属。revise/remove 指定 id 并使用 read 返回的最新版本号。add/revise 的 notes 依次写简短结论、具体改变、后续反馈。返回 SAVED 即已写入，继续修改请使用新版本号。'}]
}
export function registerRuntimeTools(server,agentApi,flags={},cooperative=false) {
  for(const {name,flag,description,guidance,schema} of cooperative?controls():superMemoryTools()){
    if(flags[flag]===false)continue
    const takeover=name==='qq_takeover'
    const destination=takeover?' 目标优先用 target_key，群聊填 group:群号，私聊填 private:QQ号。已知 DSH 会话 ID 时可改用 target_session_id。两者只填一项，申请、撤回、解除均适用。':''
    const inputSchema=schema.extend({
      ...(takeover?{
        target_key:key.optional().describe('目标会话，如 group:123456 或 private:123456'),
        target_session_id:schema.shape.target_session_id.optional().describe('兼容已知的目标 DSH 会话 ID，与 target_key 二选一')
      }:{}),
      key:key.describe(cooperative&&name.startsWith('qq_supermemory_')
        ?'本轮来信的 key。接管期间使用桥接最近派发的 key，本次读写和计数归属该会话。'
        :'发起调用的本会话 key，接管后仍沿用本会话'),
      token:z.string().min(1).describe('本会话令牌，不使用目标会话的令牌')
    })
    server.registerTool(name,{inputSchema,description:description.replace('模拟发言','发言')+guidance+destination},
      async({key,token,...args},{signal}={})=>{
        if(takeover&&Object.hasOwn(args,'target_key')===Object.hasOwn(args,'target_session_id'))
          return {isError:true,content:[{type:'text',text:'请指定一个目标，只填 target_key 或 target_session_id。'}]}
        try {
          const timeoutMs=name==='qq_wait_for_messages'?(args.timeoutMs??30000)+15000:45000
          const response=await agentApi(superMemoryPath,{
            method:'POST',headers:{'x-agent-token':token},signal,timeoutMs,
            body:JSON.stringify({key,name,args})
          })
          if(response?.ok!==true||!response.result)throw Error('BAD_RESPONSE')
          return {content:[{type:'text',text:JSON.stringify(response.result)}]}
        } catch {
          return {isError:true,content:[{type:'text',text:denied}]}
        }
      })
  }
  return true
}
