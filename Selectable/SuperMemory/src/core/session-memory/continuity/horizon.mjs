import {createHash} from 'node:crypto'

const integer=value=>Number.isSafeInteger(value)
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Deterministic local endurance harness. It models the resident state machine
// without opening QQ, DSH, SnowLuma or a provider connection.
export function runHorizon({rounds=5000,days=30}={}){
  if(!integer(rounds)||rounds<5000||rounds>100000||!integer(days)||days<30||days>365)
    throw Error('BAD_HORIZON_LIMIT')
  const sessions=Array.from({length:4},(_,seat)=>({seat,actor:seat,epoch:1,unread:0,pending:0,
    review:false,history:0,archives:0,bytes:0,closed:false}))
  const metrics={rounds,days,duplicates:0,silent:0,blocked:0,accepted:0,verified:0,
    modelRequests:0,inputBytes:0,outputBytes:0,cacheReads:0,cacheLosses:0,
    archives:0,privacyChecks:0,privacyBlocks:0,restarts:0,takeovers:0,returns:0,
    revocations:0,authChanges:0,closes:0,reopens:0,backlogRecoveries:0}
  const eventLog=[]
  const mark=(name,round)=>{metrics[name]++;eventLog.push([name,round])}
  const daily=Math.ceil(rounds/days)
  for(let round=1;round<=rounds;round++){
    const day=Math.min(days,Math.floor((round-1)/daily)+1)
    const target=(round-1)%sessions.length
    const session=sessions[target]
    if(round===500){for(const item of sessions){item.epoch++;item.closed=false}mark('restarts',round)}
    if(round===1500){sessions[1].actor=0;sessions[1].epoch++;mark('takeovers',round)}
    if(round===1800){sessions[1].actor=1;sessions[1].epoch++;mark('returns',round)}
    if(round===2500){sessions[2].review=true;mark('revocations',round);mark('authChanges',round)}
    if(round===3000){mark('cacheLosses',round);for(const item of sessions)item.history=Math.max(0,item.history-4)}
    if(round===3500){for(const item of sessions)item.closed=true;mark('closes',round)}
    if(round===3501){for(const item of sessions)item.closed=false;mark('reopens',round)}
    const duplicate=round%23===0
    const anomaly=round%997===0
    metrics.privacyChecks++
    if(round%211===0){metrics.privacyBlocks++;metrics.blocked++}
    if(duplicate){metrics.duplicates++;continue}
    if(anomaly||session.review||session.closed){session.unread++;session.pending++;metrics.blocked++;continue}
    if(round%37===0){metrics.silent++;session.history++;continue}
    metrics.modelRequests++;metrics.accepted++;metrics.verified++
    const input=96+(round%17),output=24+(round%11)
    metrics.inputBytes+=input;metrics.outputBytes+=output
    if(round%5===0)metrics.cacheReads++
    session.history++
    session.unread=0
    session.bytes=Math.min(5*1024*1024,session.bytes+input+output)
    if(session.history%5===0){session.archives=Math.min(5,session.archives+1);metrics.archives++}
    // Keep the simulated day observable without retaining chat text.
    eventLog.push(['round',round,day,target])
  }
  for(const session of sessions){
    if(session.pending){metrics.backlogRecoveries+=session.pending;session.pending=0}
    session.unread=0
    session.review=false
  }
  const ending={unread:sessions.reduce((sum,row)=>sum+row.unread,0),
    pending:sessions.reduce((sum,row)=>sum+row.pending,0),
    maxArchives:Math.max(...sessions.map(row=>row.archives)),
    maxBytes:Math.max(...sessions.map(row=>row.bytes)),
    epochs:sessions.map(row=>row.epoch)}
  const report={schema:1,scope:'offline-horizon',metrics,ending,
    eventDigest:digest(eventLog),stateDigest:digest(sessions.map(({seat,actor,epoch,history,archives,bytes})=>
      ({seat,actor,epoch,history,archives,bytes})))}
  return Object.freeze(report)
}
