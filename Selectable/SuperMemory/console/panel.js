(function () {
  'use strict';
  const shell = window.qqbConsoleShell;
  const root = document.getElementById('supermemoryPanel');
  if (!root || typeof shell?.api !== 'function') return;
  const get = selector => root.querySelector(selector);
  const base = '/api/console/supermemory';
  const form = get('#smConfig'), controls = get('fieldset'), reload = get('#smRefresh');
  const filter = get('#smLogFilter'), msg = get('#supermemoryMsg');
  const recover = get('#smRecoverPaused');
  let pausedCount = 0;
  const fields = [
    ['every','普通记忆生成间隔','轮',1],
    ['keep','每个会话保留的普通记忆','份',1],
    ['crossReadEvery','交叉读取间隔','轮',1],
    ['specialMaxBytes','特殊记忆上限（最大 100 MB）','字节',1,100 * 1024 * 1024],
    ['takeoverTail','接管时读取最近对话','轮',0,1024],
    ['replacementTail','新会话读取上一任对话','轮',0,1024]
  ];
  const events = {config:'配置变更','release-all':'全部归还',takeover:'接管申请',control:'控制权变更',
    'cross-read':'交叉读取',special:'特殊记忆写入','special-notice':'管理员通知',archive:'普通记忆归档',session:'新会话建立',
    processor:'处理器状态',recovery:'会话恢复'};
  const results = {ok:'成功',success:'成功',failed:'失败',partial:'未全部完成',paused:'已暂停',
    PENDING:'等待接管',CONTROLLED:'已接管',RETURNED:'已归还',WITHDRAWN:'已撤回'};
  const reasons = {SPECIAL_LIMIT:'特殊记忆已满',NOTICE_UNAVAILABLE:'管理员通知未确认',SYNC_PENDING:'有来源等待读取重试',DELIVERY_FAILED:'本次投递未确认，保留待注入内容',
    DISABLED:'接管已关闭',TAKEOVER_LIMIT:'接管名额已满',TAKEOVER_CYCLE:'循环接管',PENDING_NOT_CURRENT:'预约已变更',
    PERSIST_FAILED:'配置未保存',UNAVAILABLE:'会话不可用',CONFLICT:'多个有效目录',REJECTED:'操作被拒绝',
    VERIFY_FAILED:'校验失败',HISTORY_UNAVAILABLE:'无法读取历史',RETIRED_OWNER:'会话已废弃',STALE:'会话已变化',
    BAD_HISTORY:'历史校验失败',HISTORY_TIMEOUT:'历史读取超时',WRITE_FAILED:'写入失败',BUSY:'等待当前轮次完成',
    DESKTOP_UNAVAILABLE:'无法连接或核验 DSH 会话',DESKTOP_TIMEOUT:'DSH 检查超时',DESKTOP_BINDING:'DSH 会话或工作目录不匹配',
    DESKTOP_RECOVERING:'等待 DSH 空闲，确认后自动恢复',
    NOT_IDLE:'DSH 正忙或无法确认会话空闲',MODEL_MISMATCH:'DSH 模型与配置不一致',MODEL_SELECTION_UNCONFIRMED:'模型切换未确认',
    HISTORY_PARTIAL:'旧版发送回执不完整',HISTORY_FORMAT:'历史格式不匹配',HISTORY_COUNT:'历史条数校验失败',
    HISTORY_WRONG_CHAT:'历史所属聊天不符',HISTORY_WRONG_ACTOR:'历史发言人不符',HISTORY_WRONG_SOURCE:'历史来源不符',
    HISTORY_CONFLICT:'历史记录冲突',HISTORY_GAP:'历史不连续',HISTORY_DUPLICATE:'历史编号重复',HISTORY_ORDER:'历史顺序异常',
    ATTACH_FAILED:'暂存来信交接失败',RECONCILE:'等待核对发送结果',REPLACEMENT_TIMEOUT:'会话更换超时',
    MISSING_DONOR:'原记忆目录缺失',MISSING_QUEUE:'暂存队列缺失',CHANGED:'记忆内容已变化',MISSING_SEED:'回填检查点缺失',
    BOOK_MISSING:'特殊记忆文件缺失',PREVIOUS_HANDOFF:'上次移交尚未完成',PREFLIGHT_RETRY:'初始化检查重试中',
    MODEL_FAILED:'模型处理失败',PROVIDER_FAILED:'会话处理器创建失败',TOOL_FAILED:'工具调用失败',
    WAIT_FAILED:'等待消息失败',PROCESSOR_FAILED:'处理器停止',MODEL_REVIEW_REQUIRED:'等待人工核对未完成任务',
    CONTEXT_CLEAR_REQUIRED:'旧上下文释放未确认，当前会话已暂停',
    WAIT_CREDENTIALS:'等待会话凭据',INITIALIZING:'等待初始化',PAUSED:'已暂停',WAIT_LOGIN:'等待机器人登录',
    WAIT_TOOLS:'等待启用必要工具',WAIT_ADMIN:'等待管理员处理',REVIEW:'等待人工核查',CLOSED:'已关闭',
    MODEL_TIMEOUT:'模型处理超时',MODEL_RETRY_EXHAUSTED:'模型重试次数已用完',RESTORE_REQUIRED:'等待上下文恢复',
    BAD_DECISION:'模型响应格式异常',SEND_UNCERTAIN:'发送结果待核对',SEND_INCOMPLETE:'部分消息未确认',
    CONTEXT_INVALIDATED:'会话上下文已变化'};
  const phases={STARTING:'正在启动',RESTORING:'恢复上下文',CHECKING:'检查接管',WAITING:'等待消息',
    SUSPENDED:'等待归还',PROCESSING:'处理消息',SENDING:'发送中',COMPLETING:'完成本轮',BACKOFF:'等待重试'};
  const categories = {takeover:['takeover','control','release-all'],read:['cross-read'],
    write:['archive','special','special-notice'],session:['session'],processor:['processor'],recovery:['recovery'],config:['config']};
  const labels = {NEW:'新建',REPLACE:'更换会话',ROLLOUT:'首次启用',CONFLICT:'目录冲突'};
  const date = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',
    minute:'2-digit',second:'2-digit',hour12:false});
  const time = value => value && Number.isFinite(+new Date(value)) ? date.format(new Date(value)) : '—';
  const yes = flag => flag ? '是' : '否';
  const chat = key => key ? String(key).replace(/^private:/,'私聊 ').replace(/^group:/,'群聊 ') : '全局';
  const inputList = () => [...root.querySelectorAll('[data-key]')];
  let saved = null, logs = [], busy = false, dirty = false;
  function notice(text,tone='') { msg.textContent=text; msg.dataset.tone=tone; }
  function element(tag, text, className) {
    const node=document.createElement(tag);
    if (text !== undefined) node.textContent=String(text);
    if (className) node.className=className;
    return node;
  }
  function initFields() {
    for (const [key,label,unit,min,max=Number.MAX_SAFE_INTEGER] of fields) {
      const wrap=element('label',label,'sm-field');
      const value=element('span',undefined,'sm-value');
      const el=element('input');
      Object.assign(el,{type:'number',min,max,step:1,required:true});
      el.dataset.key=key;
      el.setAttribute('aria-label',label);
      value.append(el,element('span',unit,'sm-unit'));
      wrap.append(value);
      get('#smFields').append(wrap);
    }
  }
  function fill(config) {
    saved=config;
    for (const el of inputList()) {
      const value=config[el.dataset.key];
      if (el.type==='checkbox') el.checked=value;
      else el.value=String(value);
    }
    dirty=false;
  }
  function render(target, rows, cols, message) {
    const body=get(target);
    const buffer=document.createDocumentFragment();
    if (!rows.length) {
      const empty=element('td',message,'sm-empty');
      empty.colSpan=cols;
      const tr=element('tr'); tr.append(empty); buffer.append(tr);
    }
    for (const cells of rows) {
      const tr=element('tr');
      for (const value of cells) {
        const td=element('td');
        if (value instanceof Node) td.append(value);
        else td.textContent=String(value??'—');
        tr.append(td);
      }
      buffer.append(tr);
    }
    body.replaceChildren(buffer);
  }
  function renderLogs() {
    const types=categories[filter.value];
    const rows=logs.filter(r=>!types||types.includes(r.type)).map(r=>{
      const title=r.type==='cross-read'&&r.manual?'主动交叉读取':r.action==='release'?'申请归还':r.action==='withdraw'?'撤回预约':events[r.type]||'其他';
      const reason=r.type==='session'&&r.reason==='REJECTED'?'旧记录未注明初始化失败原因':reasons[r.reason]||'';
      let detail=reason||'—',result=results[r.result]||r.result;
      if (r.type==='cross-read') {
        if (!r.stage) {
          detail=reason||'旧记录未统计读取和注入数量';
          if (r.result==='ok') result='旧记录';
        } else {
          if (r.result==='ok') {
            if (r.stage==='inject') result=r.injected?'已注入':'未注入';
            else if (r.stage==='restore') result='已重新读取';
            else result=r.filesRead?'已读取，待注入':'无增量';
          }
          const why=r.reason==='PERSIST_FAILED'?'交叉读取进度未保存':reason;
          detail='读取 '+r.filesRead+' 个文件 · 其中特殊事件 '+r.eventsRead+' 条 · 注入 '+r.injected+' 条'+(why?' · '+why:'');
        }
      } else if (r.type==='recovery') {
        detail=(r.requeued?'已重排 '+r.requeued+' 条来信 · ':r.skipped?'已跳过失败回合 · ':'')+'读取 '+r.rounds+' 轮'+(reason?' · '+reason:'');
      } else if (r.type==='session') {
        detail=element('details',undefined,'sm-long');
        const gap=r.reason==='HISTORY_PARTIAL'&&r.omitted?'，跳过 '+r.omitted+' 批':'';
        detail.append(element('summary',(labels[r.mode]||'建立会话')+' · 读取 '+r.rounds+' 轮'+(reason?' · '+reason:'')+gap));
        for(const text of ['旧会话 '+(r.previous||'无'),'新会话 '+(r.next||'无'),'QQ 号 '+r.qq,
          '发现同号目录 '+yes(r.sameDirectory),'完成回填 '+yes(r.backfilled),'多个有效目录 '+yes(r.conflict)]) {
          detail.append(element('div',text,'sm-caption'));
        }
      } else if (r.actor) detail=element('div',(reason?reason+' · ':'')+r.actor,'sm-long');
      const tone=r.result==='failed'?'sm-err':['paused','partial','PENDING'].includes(r.result)?'sm-wait':'sm-ok';
      return [time(r.at),chat(r.session),title,element('span',result,tone),detail];
    });
    render('#smLogs',rows,5,'暂无相关操作');
  }
  const replaceNotes={TAKEOVER:'请先归还或撤回接管',NOT_READY:'等待会话就绪',REVIEW:'请先核对异常',
    BUSY:'等待本轮结束',IN_PROGRESS:'正在新建',UNAVAILABLE:'暂不可用',STALE:'会话已变化，请刷新核对'};
  const result=get('#smReplaceResult');
  const replaceButtons=new Set();
  let pausedReplacement=null, statusCheckRunning=false, operationVersion=0;
  function syncPauseNotice(rows) {
    if(!pausedReplacement)return false;
    const row=rows.find(r=>r.key===pausedReplacement);
    let text='',tone='';
    if(!row||row.initialization==='已就绪')pausedReplacement=null;
    else {
      const title=chat(row.key)+' · ';
      if(row.initialization==='已暂停'){
        const reason=reasons[row.reason];
        text=title+'会话已暂停'+(reason?'，'+reason:'')+'。请核对最近日志。';
        tone='sm-err';
      } else {
        text=title+(row.initialization==='初始化中'?'正在恢复会话。':'会话状态暂不可用。');
        tone='sm-wait';
      }
    }
    if(result.textContent===text&&result.className===tone)return false;
    result.textContent=text;
    result.className=tone;
    return true;
  }
  function replacementButton(row) {
    const action=row.replacement;
    const cause=action?.blocked||(!action?.version?'UNAVAILABLE':'');
    const box=element('div');
    const button=element('button','新建会话','small sm-replace');
    button.type='button';
    button.setAttribute('aria-label','为'+chat(row.key)+'新建会话');
    button.disabled=!!cause||busy;
    box.append(button);
    if(row.interruptedRecovery?.version){
      const retry=element('button',row.interruptedRecovery.count?'恢复并重排来信':'恢复会话','small sm-replace');
      retry.type='button';
      retry.disabled=busy;
      retry.setAttribute('aria-label','恢复'+chat(row.key)+(row.interruptedRecovery.count?'并重排未发送的来信':''));
      replaceButtons.add(retry);
      retry.addEventListener('click',()=>recoverInterrupted(row,retry));
      box.append(retry);
    }
    if(cause) {
      const hint=replaceNotes[cause]||'暂不可用';
      box.append(element('span',hint,'sm-cause'));
      button.title=hint;
    } else {
      replaceButtons.add(button);
      button.addEventListener('click',()=>replaceSession(row,button));
    }
    return box;
  }
  function recoverInterrupted(row,button) {
    if(busy||button.disabled||!replaceButtons.has(button))return;
    const title=chat(row.key),action=row.interruptedRecovery;
    const question=action.count?'恢复'+title+'，并把 '+action.count+' 条未回复的来信放回队列？桥接会重新处理这些来信。':
      '恢复'+title+'？桥接会核对 DSH 状态并重新启动该会话的处理器。';
    if(!window.confirm(question))return;
    return operation(async()=>{
      pausedReplacement=null;
      result.textContent=title+' · 正在核对 DSH 状态和发送记录。';
      result.className='sm-wait';
      try {
        const r=await shell.api(base+'/recover-interrupted','POST',{key:row.key,version:action.version});
        result.textContent=title+' · '+(r?.ok?(r.requeued?'已恢复，重排 '+r.requeued+' 条来信。':'已恢复。'):
          '暂未恢复，'+(reasons[r?.reason]||'请刷新后核对。'));
        result.className=r?.ok?'sm-ok':'sm-err';
      } catch {
        result.textContent=title+' · 恢复请求未能确认，请刷新核对。';
        result.className='sm-err';
      }
      try {await update(false);}
      catch {result.textContent+=' 状态刷新失败，请手动刷新。';}
    });
  }
  function replaceSession(row,button) {
    if(busy||button.disabled||!replaceButtons.has(button))return;
    const title=chat(row.key);
    const tail=saved?.replacementTail;
    const history=tail===0?'已关闭上一任对话回填。':'按已保存的设置读取上一任最近'+(tail==null?'的':(' '+tail+' 轮'))+'对话。';
    if(!window.confirm('为'+title+'新建 DSH 会话？\n\n新会话会继承本会话的普通记忆和特殊记忆。'+history+
      '\n切换成功后，原记忆目录将标为“已废弃，勿读”。其他会话不变。'))return;
    return operation(async()=>{
      pausedReplacement=null;
      const show=(text,tone)=>{result.textContent=title+' · '+text;result.className=tone;};
      button.textContent='新建中…';
      show('正在创建 DSH 会话并继承记忆，请勿重复操作。','sm-wait');
      try {
        const reply=await shell.api(base+'/replace-session','POST',{key:row.key,version:row.replacement.version});
        const reason=reasons[reply?.reason]||'请查看最近日志';
        if(reply?.ok===true&&reply.state==='READY')show('新会话已就绪，记忆已继承。','sm-ok');
        else if(reply?.error==='replacement-paused'){
          pausedReplacement=row.key;
          show('会话已暂停，'+reason+'。请核对最近日志。','sm-err');
        }
        else if(reply?.error==='replacement-blocked')show('本次未新建，'+(replaceNotes[reply.reason]||reason)+'。','sm-wait');
        else if(reply?.error==='admin-required')show('需要管理员权限。','sm-err');
        else show('未能确认新会话状态，'+reason+'。请刷新核对。','sm-err');
      } catch {show('未能确认请求结果，请刷新核对会话状态和最近日志。','sm-err');}
      try {await update(false);}
      catch {
        replaceButtons.delete(button);
        button.textContent='请先刷新';
        result.textContent+=' 状态刷新失败，请手动刷新后再操作。';
      }
    });
  }
  function renderSessions(status) {
    replaceButtons.clear();
    const rows=status.sessions;
    const active=rows.filter(r=>r.status.includes('已接管')||r.status==='归还中').length;
    const ready=rows.filter(r=>r.initialization==='已就绪').length;
    const paused=rows.filter(r=>r.initialization==='已暂停').length;
    pausedCount=paused;
    recover.disabled=busy||pausedCount===0;
    syncPauseNotice(rows);
    get('#smSummary').textContent=rows.length+' 个会话 · '+ready+' 个已就绪 · '+paused+' 个已暂停 · '+active+' 个已接管';
    render('#smSessions',rows.map(r=>{
      const tone=r.status==='未接管'?'sm-idle':r.status==='已接管'?'sm-held':'sm-wait';
      const init=element('div',undefined,r.reason?'sm-long':'');
      const state=r.initialization||'不可用';
      const color=state==='已就绪'?'sm-ok':state==='初始化中'?'sm-wait':'sm-err';
      init.append(element('span',state,'sm-state '+color));
      if (r.reason) init.append(element('span',reasons[r.reason]||'初始化校验失败','sm-caption'));
      const processor=r.processor ? (r.processor.code==='AVAILABLE'?(phases[r.processor.phase]||'已运行'):
        (reasons[r.processor.code]||'处理器状态未知')) : '—';
      const queue=element('div',r.held>0?'排队 '+(r.queued??'—')+' 条':r.queued??'—');
      if (r.held>0) queue.append(element('div','断线暂存 '+r.held+' 条，待核对','sm-wait'));
      if (r.inboundPhase==='DISCONNECTED') queue.append(element('span','连接已断开','sm-caption'));
      if (r.inboundPhase==='UNRECORDED') queue.append(element('span','暂存状态不可用','sm-caption'));
      return [chat(r.key),init,element('span',processor,'sm-caption'),queue,element('span',r.status,'sm-state '+tone),
        r.takeover?.replaceAll('private:','私聊 ').replaceAll('group:','群聊 ')||'—',replacementButton(r)];
    }),7,'暂无会话');
  }
  function renderData(status,audit,retired) {
    renderSessions(status);
    logs=audit.entries.slice().reverse();
    renderLogs();
    render('#smRetired',retired.directories.map(d=>[element('span',d.name,'sm-long'),d.kind,d.qq,
      (d.estimated?'约 ':'')+time(d.abandonedAt)]),4,'暂无已废弃目录');
  }
  async function request(path,method='GET',body) {
    const reply=await shell.api(base+path,method,body);
    if (reply?.ok!==true) throw Error('REQUEST_FAILED');
    return reply;
  }
  async function update(loadConfig) {
    const [status,audit,retired,settings]=await Promise.all([
      request('/status'),request('/logs'),request('/deprecated'),loadConfig?request('/config'):null
    ]);
    if(settings)fill(settings.config);
    renderData(status,audit,retired);
  }
  async function checkPausedReplacement() {
    if(!pausedReplacement||busy||statusCheckRunning||document.hidden||root.closest('section')?.hidden)return;
    const key=pausedReplacement, version=operationVersion;
    statusCheckRunning=true;
    try {
      const status=await request('/status');
      if(!busy&&operationVersion===version&&pausedReplacement===key&&syncPauseNotice(status.sessions))
        renderSessions(status);
    } catch {
      // Keep the last confirmed state and check again on the next tick.
    } finally {statusCheckRunning=false;}
  }
  async function operation(action) {
    if(busy)return;
    busy=true;
    operationVersion++;
    recover.disabled=controls.disabled=reload.disabled=true;
    for(const button of replaceButtons)button.disabled=true;
    try { await action(); }
    finally {
      busy=false; controls.disabled=!saved; reload.disabled=false; recover.disabled=pausedCount===0;
      for(const button of replaceButtons)button.disabled=false;
    }
  }
  const refresh=()=>operation(async()=>{
    try {
      await update(!dirty);
      if(!pausedReplacement)result.textContent='';
      notice(dirty?'数据已刷新，未保存的配置已保留。':'');
    } catch { notice('读取失败，请检查管理权限或重新刷新。','err'); }
  });
  async function afterChange(text,tone) {
    try { await update(false); notice(text,tone); }
    catch { notice(text+'，状态刷新失败，请手动刷新。','err'); }
  }
  form.addEventListener('input',()=>{dirty=true;notice('有未保存的更改');});
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (!saved || !form.reportValidity()) return;
    const value={};
    for (const el of inputList()) {
      const key=el.dataset.key;
      const current=el.type==='checkbox'?el.checked:el.tagName==='SELECT'?Number(el.value):el.valueAsNumber;
      if(current!==saved[key])value[key]=current;
    }
    if (!Object.keys(value).length) {dirty=false;notice('配置没有变化');return;}
    operation(async()=>{
      notice('正在保存…');
      try {
        const reply=await request('/config','PUT',value);
        fill(reply.config);
        await afterChange('已保存，下一轮生效。','ok');
      } catch { notice('保存失败，请检查参数或管理权限。','err'); }
    });
  });
  get('#supermemoryRelease').addEventListener('click',()=>{
    if(!window.confirm('关闭接管工具并归还所有会话？待接管申请会撤回，正在处理的轮次完成后归还。'))return;
    operation(async()=>{
      try {
        const r=await request('/takeover/release-all','POST',{});
        saved.takeoverEnabled=false;
        get('[data-key="takeoverEnabled"]').checked=false;
        const summary='接管已关闭，已归还 '+r.released+' 个，撤回 '+r.withdrawn+' 个'
          +(r.deferred?'，等待归还 '+r.deferred+' 个':'')+(r.blocked?'，失败 '+r.blocked+' 个':'');
        await afterChange(summary,r.blocked?'err':'ok');
      } catch { notice('归还失败，请刷新核对状态。','err'); }
    });
  });
  recover.addEventListener('click',()=>operation(async()=>{
    if(!pausedCount)return;
    notice('正在核对 DSH 会话并读取上下文…');
    try {
      const r=await request('/recover-paused','POST',{});
      const text='已重新接入 '+r.recovered+' 个会话，读取 '+r.rounds+' 轮上下文。'
        +(r.remaining?'仍有 '+r.remaining+' 个会话未恢复，请查看下方日志。':'');
      await afterChange(text,r.remaining?'err':'ok');
    } catch { notice('恢复请求未能确认，请先刷新查看会话状态。','err'); }
  }));
  reload.addEventListener('click',refresh);
  filter.addEventListener('change',renderLogs);
  initFields();
  setInterval(checkPausedReplacement,3000);
  shell.registerPage('supermemory',{enter:refresh});
  if (!root.closest('section')?.hidden) refresh();
})();
