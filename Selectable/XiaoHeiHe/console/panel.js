/*
 * 小黑盒控制台面板（模块自带前端）—— 由基础控制台在「本模块已接入且已就绪」时按需加载。
 *
 * 加载契约（基础控制台只认这几个全局，不认识「小黑盒」）：
 *   window.qqbConsoleShell.registerPage(page, { getView, mount, enter })
 *     page    专栏 id，必须与基础下发的 /api/modules 里的专栏描述一致
 *     getView 返回本专栏的 { 标题, 副标题, 描述 } 三元组（页头文案）
 *     mount   模块脚本真正执行时调用一次：绑定事件（幂等）
 *     enter   用户切到本专栏时调用
 *   以及基础控制台既有的 api() / esc() / showConsoleToast()。
 *
 * 未接入本模块时：基础控制台拿不到 /api/modules 里的专栏描述，本文件不会被请求，
 * 页面里也就没有本面板的任何元素、事件与网络请求。
 *
 * ── 迁移来源 ──────────────────────────────────────────────────────────────
 *   本文件由 public/console.html 的「小黑盒专栏」内建面板整体迁出：
 *     · section.html    ← 原 console.html :2572-2719（148 行 / 10,507 B）
 *     · 本文件 JS       ← 原 console.html 的 60 个 column* 函数 / 928 行
 *                        + 43 处顶层状态与常量 + 2 个事件绑定 IIFE
 *   迁移原则：**逻辑一行未改**，只改变「数据从哪来」与「挂在哪里」。
 *
 * ── 职责边界 ──────────────────────────────────────────────────────────────
 *   · 本面板只读写专栏配置与认证状态（/api/console/xiaoheihe-column/*）。
 *   · 它**不发起**任何贴吧抓取，不读 cookie。
 *   · 会话有效性一律以服务端 status 为准（切到本页重新拉取，不缓存）。
 *
 * ── 已知契约缺口（记录，不在本文件修复）──────────────────────────────────
 *   基础 console.html 的模块页契约只有 enter，**没有 leave**。
 *   因此「离开本页时停掉轮询」目前仍由基础层硬编码 'xiaoheihe' 分支处理
 *   （console.html 的 :4898-4910）。这属于 D05 的已知残留，需单独立卡解决。
 */
(function () {
  'use strict';

  /* ── 基础外壳注入的依赖（未注入则本模块不工作，绝不兜底）──────────────── */
  var shell = null;
  var api = null;
  var esc = null;

  /* ── 面板级常量（原 console.html 顶层，随面板一起迁入）────────────────── */
  var COLUMN_STATUS_POLL_MS = 5000;
  var COLUMN_DEGRADE_POLL_MS = 5000;
  var COLUMN_ABS_MS = 2 * 60 * 60 * 1000;
  var COLUMN_IDLE_MS = 15 * 60 * 1000;
  var COLUMN_MIN_PASSWORD = 10;

  var COLUMN_STATUS_PATH = '/api/console/xiaoheihe-column/auth/status';
  var COLUMN_SETUP_PATH = '/api/console/xiaoheihe-column/auth/setup';
  var COLUMN_VERIFY_PATH = '/api/console/xiaoheihe-column/auth/verify';
  var COLUMN_LOGOUT_PATH = '/api/console/xiaoheihe-column/auth/logout';
  var COLUMN_FORGOT_PATH = '/api/console/xiaoheihe-column/auth/forgot-reset';
  var COLUMN_SETTINGS_PATH = '/api/console/xiaoheihe-column/settings';
  var COLUMN_SETTINGS_APPLY_PATH = '/api/console/xiaoheihe-column/settings/apply';
  var COLUMN_AUDIT_PATH = '/api/console/xiaoheihe-column/audit';

  var COLUMN_DEGRADE_STATUS_PATH = '/api/degrade/status';
  var COLUMN_DEGRADE_RESEND_PATH = '/api/degrade/resend-notify';
  var COLUMN_DEGRADE_RECOVER_PATH = '/api/degrade/recover';
  var COLUMN_GUARD_RECOVER_PATH = '/api/identity-guard/recover';
  var COLUMN_GUARD_STATUS_PATH = '/api/status';

  var COLUMN_DEGRADE_CONDITIONS = [
    ['identity', '身份可判定（守卫可用、状态文件未损坏、身份模式为 mapper）'],
    ['qq-comms', 'QQ 通信已恢复'],
    ['report-receipt', '降级通知已收到发送接口成功回执'],
  ];
  var COLUMN_DEGRADE_LEVEL_TEXT = { normal: '正常', 'read-only': '降级只读', paused: '全部暂停' };
  var COLUMN_DEGRADE_TRIGGER_TEXT = {
    'identity-guard-unavailable': '身份守卫不可用',
    'identity-guard-load-failed': '身份守卫状态文件加载失败',
    'identity-mode-legacy': '身份模式退化为 legacy',
    'notify-failed': '降级通知发送失败',
    'notify-unknown': '降级通知结果未知',
    manual: '人工触发',
  };
  var COLUMN_DEGRADE_NOTIFY_TEXT = { delivered: '已送达', failed: '发送失败', unknown: '结果未知' };
  var COLUMN_CAPS = [['browse', '浏览（含搜索）'], ['post', '发帖'], ['comment', '评论'], ['reply', '回复']];
  var COLUMN_ACTIONS = [
    ['reset-all', '重置额度：全部'],
    ['reset-browse', '重置额度：浏览'],
    ['reset-post', '重置额度：发帖'],
    ['reset-comment', '重置额度：评论'],
    ['recover-write', '恢复：解除写暂停'],
    ['recover-access', '恢复：解除全部访问暂停'],
  ];

  /* ── 面板级可变状态（原 console.html 顶层）────────────────────────────── */
  var columnStatus = null;
  var columnVerifiedAt = 0;
  var columnLastActivityAt = 0;
  var columnLockedUntil = 0;
  var columnForgotOpen = false;
  var columnTickTimer = null;
  var columnStatusTimer = null;
  var columnDegradeStatus = null;
  var columnGuardStatus = null;
  var columnGuardBusy = false;
  var columnDegradeTimer = null;
  var columnDegradeBusy = false;
  var columnDegradeFetching = false;
  var columnSettingsSnapshot = null;
  var columnSettingsDirty = false;
  var columnSettingsBusy = false;
  var columnLogoutBusy = false;
  var columnSettingsDomReady = false;
  var columnSettingsLoadedOnce = false;
  var columnAuditLoadedOnce = false;
  var columnAuditRequestId = 0;

  /* ── 当前是否停在本专栏（替代主框架的 currentConsolePage 判定）────────── */
  var columnPageActive = false;

  function columnEl(id) { return document.getElementById(id); }

  function columnShow(id, visible) { const el = columnEl(id); if (el) el.hidden = !visible; }

  function columnMsg(id, message, kind) {
    const el = columnEl(id);
    if (!el) return;
    el.textContent = message || '';
    el.className = kind === 'err' ? 'err' : (kind === 'ok' ? 'ok' : 'meta');
  }

  async function columnApi(path, method, body, isCurrent) {
    // 同源请求默认带 Cookie；这里显式写死 credentials:'same-origin'，防止将来有人改成 omit
    // 把 Path=/api/ 的专栏会话 Cookie 丢掉（三个恢复端点会永久 403，见 task-87 报告）。
    const data = await api(path, method, body, 0, { credentials: 'same-origin' });
    // task-88 / task-87 契约：恢复类端点在专栏会话失效时返回 403 {error:'column-session-required'}。
    // 本阶段页面还不调用这些端点；这里统一兜底——将来接入时无需再「记得」处理，直接回到验证态。
    // 这也回应「expiresAt 不可信」：会话有效性只认服务器 status 与这类 403 回执，不靠本地倒计时。
    if (data && data.error === 'column-session-required' && (!isCurrent || isCurrent())) {
      columnSessionLost();
    }
    return data;
  }

  function columnEstimateRemainingMs() {
    if (columnVerifiedAt === 0) return 0;
    const now = Date.now();
    const absoluteLeft = COLUMN_ABS_MS - (now - columnVerifiedAt);
    const idleLeft = COLUMN_IDLE_MS - (now - (columnLastActivityAt || columnVerifiedAt));
    return Math.max(0, Math.min(absoluteLeft, idleLeft));
  }

  function columnSessionIsVerified() {
    return columnVerifiedAt !== 0 && columnEstimateRemainingMs() > 0;
  }

  function columnUpdateLiveText() {
    if (columnSessionIsVerified()) {
      const minutes = Math.max(1, Math.ceil(columnEstimateRemainingMs() / 60000));
      const tip = columnEl('columnVerifiedTip');
      if (tip) tip.textContent = '已通过验证（剩余 ' + minutes + ' 分钟）';
    }
    if (columnLockedUntil > Date.now()) {
      const secondsEl = columnEl('columnLockedSeconds');
      if (secondsEl) secondsEl.textContent = String(Math.max(0, Math.ceil((columnLockedUntil - Date.now()) / 1000)));
    } else if (columnLockedUntil !== 0) {
      columnLockedUntil = 0;
      refreshColumnStatus();
    }
  }

  function startColumnStatusPoll() {
    stopColumnStatusPoll();
    columnStatusTimer = setInterval(() => {
      if (columnPageActive !== true || document.hidden) return;
      refreshColumnStatus();
    }, COLUMN_STATUS_POLL_MS);
  }

  function stopColumnStatusPoll() {
    if (columnStatusTimer !== null) { clearInterval(columnStatusTimer); columnStatusTimer = null; }
  }

  function startColumnTick() {
    stopColumnTick();
    columnTickTimer = setInterval(columnUpdateLiveText, 1000);
  }

  function stopColumnTick() {
    if (columnTickTimer !== null) { clearInterval(columnTickTimer); columnTickTimer = null; }
  }

  function renderColumnView() {
    const status = columnStatus || { state: 'unset', agentPaused: {}, session: { valid: false } };
    const state = status.state || 'unset';
    const agentPaused = status.agentPaused || {};
    const verified = columnSessionIsVerified();
    if (state === 'untrusted') columnForgotOpen = true;
    const showForgot = !verified && state !== 'unset' && columnForgotOpen === true;
    columnShow('columnUnset', !verified && state === 'unset');
    columnShow('columnVerify', !verified && state !== 'unset');
    columnShow('columnVerified', verified);
    columnShow('columnForgot', showForgot);
    columnShow('columnUntrustedWarn', !verified && state === 'untrusted');
    const locked = !verified && (state === 'locked' || columnLockedUntil > Date.now());
    columnShow('columnLockedTip', locked);
    // 2026-10-29 用户口径（m30623）：门槛只认「二代仿真」页的「暂停二代 AI」。
    // 后台巡逻的暂停要改 config + 重启桥接，不能当交互式门槛，故不参与禁用判断，只如实显示。
    const pausedSocial = agentPaused.socialV2 === true;
    const setupButton = columnEl('columnSetSubmit');
    if (setupButton) setupButton.disabled = !pausedSocial;
    columnShow('columnSetPausedTip', !pausedSocial);
    const resetButton = columnEl('columnResetSubmit');
    if (resetButton) resetButton.disabled = !pausedSocial;
    columnShow('columnResetPausedTip', !pausedSocial);
    const verifyButton = columnEl('columnVerifySubmit');
    if (verifyButton) verifyButton.disabled = locked || state === 'untrusted';
    const pauseNote = columnEl('columnAgentPausedNote');
    if (pauseNote) {
      pauseNote.textContent = '当前暂停状态：二代仿真' + (pausedSocial ? '已暂停' : '运行中') + '；后台巡逻' + (agentPaused.backgroundPatrol === true ? '已暂停' : '运行中') + '（后台巡逻的暂停需改 config 并重启桥接，不参与本页门槛）。';
    }
    columnUpdateLiveText();
    // 阶段二：/api/degrade/* 三端点的门禁都是「专栏会话」，未通过验证时拉了也是 403，
    // 所以降级面板只在会话有效时展示；隐藏时顺手停表，避免后台空轮询。
    columnShow('columnDegradePanel', verified);
    columnShow('columnGuardPanel', verified);
    if (verified) refreshColumnGuard();
    columnShow('columnDegradeHint', !verified);
    columnShow('columnSettingsPanel', verified);
    columnShow('columnSettingsHint', !verified);
    // 首次拿到有效会话时补拉配置（进页时 status 还没回来，直接拉会 403）。
    if (verified && columnSettingsLoadedOnce !== true && typeof refreshColumnSettings === 'function') {
      columnSettingsLoadedOnce = true;
      refreshColumnSettings();
    }
    if (verified) {
      if (!columnAuditLoadedOnce) refreshColumnAudit();
    } else {
      clearColumnAudit();
      stopColumnDegradePoll();
    }
  }

  async function refreshColumnStatus() {
    try {
      const status = await columnApi(COLUMN_STATUS_PATH);
      columnStatus = status;
      const sessionValid = Boolean(status && status.session && status.session.valid === true);
      if (sessionValid) {
        if (columnVerifiedAt === 0) { columnVerifiedAt = Date.now(); columnLastActivityAt = Date.now(); }
        columnLastActivityAt = Date.now();
      } else {
        columnVerifiedAt = 0;
        // 状态轮询只更新服务端状态；不得关闭用户正在填写的忘记密码表单。
      }
      const lockedSeconds = status && Number.isFinite(status.lockedSeconds) ? status.lockedSeconds : 0;
      columnLockedUntil = lockedSeconds > 0 ? Date.now() + lockedSeconds * 1000 : 0;
      renderColumnView();
      // 阶段二：进页时 refreshColumnDegrade() 跑在 status 返回之前，那时会话还没确认，会直接 return；
      // 这里在服务端确认会话有效后补拉一次，并（重新）建立 5 秒轮询。
      if (columnPageActive === true && columnSessionIsVerified()) {
        if (columnDegradeStatus === null) refreshColumnDegrade();
        startColumnDegradePoll();
      }
    } catch (error) {
      columnMsg('columnVerifyMsg', '读取专栏密码状态失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  function columnSessionLost() {
    columnVerifiedAt = 0;
    columnStatus = null;
    columnLockedUntil = 0;
    columnForgotOpen = false;
    renderColumnView();
    columnMsg('columnVerifyMsg', '会话已失效，请重新输入专栏密码。', 'err');
  }

  function columnDegradeEl(id) { return document.getElementById(id); }

  function columnDegradeMsg(message, kind) {
    const el = columnDegradeEl('columnDegradeMsg');
    if (!el) return;
    el.textContent = message || '';
    el.className = kind === 'err' ? 'err' : (kind === 'ok' ? 'ok' : 'meta');
  }

  function columnDegradeTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const date = new Date(ms);
    const time = date.toLocaleTimeString('zh-CN', { hour12: false });
    const ago = columnFmtAgoMs(Date.now() - ms);
    return time + '（' + ago + '前）';
  }

  function columnDegradeLevelText(level) {
    if (typeof level !== 'string' || level === '') return '未知';
    return COLUMN_DEGRADE_LEVEL_TEXT[level] || level;
  }

  function columnDegradeTriggerText(trigger) {
    if (typeof trigger !== 'string' || trigger === '') return '—';
    return COLUMN_DEGRADE_TRIGGER_TEXT[trigger] || trigger;
  }

  function columnDegradeNotifyText(notify) {
    if (notify === null || typeof notify !== 'object' || Array.isArray(notify)) return '无记录';
    const status = typeof notify.status === 'string' && notify.status !== ''
      ? (COLUMN_DEGRADE_NOTIFY_TEXT[notify.status] || notify.status)
      : '尚未发送';
    const attempts = Number.isFinite(notify.attempts) ? notify.attempts : 0;
    const lastCode = typeof notify.lastCode === 'string' && notify.lastCode !== '' ? notify.lastCode : '';
    return status + ' · 尝试 ' + attempts + ' 次' + (lastCode === '' ? '' : ' · ' + lastCode);
  }

  function renderColumnDegradeConditions(data) {
    const box = columnDegradeEl('columnDegradeConditions');
    if (!box) return;
    const conditions = data && data.conditions !== null && typeof data.conditions === 'object' && !Array.isArray(data.conditions)
      ? data.conditions
      : {};
    const failed = data && Array.isArray(data.failed) ? data.failed : [];
    const messages = data && Array.isArray(data.messages) ? data.messages : [];
    const messageOf = (key) => {
      const byIndex = messages[failed.indexOf(key)];
      if (typeof byIndex === 'string' && byIndex !== '') return byIndex;
      const positional = messages[COLUMN_DEGRADE_CONDITIONS.findIndex(([name]) => name === key)];
      return typeof positional === 'string' ? positional : '';
    };
    const rows = [];
    for (const [key, label] of COLUMN_DEGRADE_CONDITIONS) {
      const passed = conditions[key] === true;
      const note = passed ? '' : columnMessageOf(key);
      rows.push('<div class="column-degrade-cond ' + (passed ? 'pass' : 'fail') + '">'
        + '<b>' + (passed ? '✓' : '✗') + '</b>'
        + '<span>' + esc(label) + (note === '' ? '' : '——' + esc(note)) + '</span></div>');
    }
    box.innerHTML = rows.join('');
  }

  function renderColumnDegrade() {
    const panel = columnDegradeEl('columnDegradePanel');
    if (!panel) return;
    const data = columnDegradeStatus;
    const levelEl = columnDegradeEl('columnDegradeLevel');
    const updatedEl = columnDegradeEl('columnDegradeUpdated');
    const available = data !== null && typeof data === 'object' && data.available === true;
    const degrade = available && data.degrade !== null && typeof data.degrade === 'object' && !Array.isArray(data.degrade)
      ? data.degrade
      : null;
    if (levelEl) {
      const level = degrade === null ? null : degrade.level;
      levelEl.textContent = level === null ? '无降级记录' : columnDegradeLevelText(level);
      levelEl.className = degrade === null ? '' : 'is-' + (typeof level === 'string' ? level : '');
    }
    if (updatedEl) {
      updatedEl.textContent = data === null
        ? '读取中…'
        : available ? '读取于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) : '降级层尚未初始化';
    }
    const triggerEl = columnDegradeEl('columnDegradeTrigger');
    if (triggerEl) triggerEl.textContent = degrade === null ? '—' : columnDegradeTriggerText(degrade.trigger);
    const sinceEl = columnDegradeEl('columnDegradeSince');
    if (sinceEl) sinceEl.textContent = degrade === null ? '—' : columnDegradeTime(degrade.since);
    const notifyEl = columnDegradeEl('columnDegradeNotify');
    if (notifyEl) notifyEl.textContent = degrade === null ? '—' : columnDegradeNotifyText(degrade.notify);
    // 身份模式：正常应是 mapper；null 表示守卫不可用，单独用红字说明原因（不吞掉错误）。
    const identityEl = columnDegradeEl('columnDegradeIdentity');
    if (identityEl) {
      const mode = available && typeof data.identityMode === 'string' && data.identityMode !== '' ? data.identityMode : null;
      identityEl.textContent = mode === null ? '不可用' : mode;
      identityEl.className = mode === 'mapper' ? 'ok' : 'err';
    }
    const guardWarn = columnDegradeEl('columnDegradeGuardWarn');
    if (guardWarn) {
      const reason = available && typeof data.identityGuardUnavailable === 'string' && data.identityGuardUnavailable !== ''
        ? data.identityGuardUnavailable
        : '';
      guardWarn.textContent = reason === '' ? '' : '身份守卫不可用：' + reason;
      guardWarn.hidden = reason === '';
    }
    renderColumnDegradeConditions(available ? data : null);
    // canRecover===false 时按钮禁用并显示原因；服务端仍会二次校验，这里只是省一次必然失败的点击。
    const canRecover = available && data.canRecover === true;
    const recoverBtn = columnDegradeEl('columnDegradeRecover');
    if (recoverBtn) recoverBtn.disabled = columnDegradeBusy || !canRecover;
    const blockedEl = columnDegradeEl('columnDegradeRecoverBlocked');
    if (blockedEl) {
      const failed = available && Array.isArray(data.failed) ? data.failed : [];
      blockedEl.textContent = canRecover || !available
        ? ''
        : '暂不能受控恢复：还有 ' + failed.length + ' 项前置条件未满足（见上方 ✗ 项）。';
      blockedEl.hidden = canRecover || !available;
    }
    const resendBtn = columnDegradeEl('columnDegradeResend');
    if (resendBtn) resendBtn.disabled = columnDegradeBusy || !available;
  }

  async function refreshColumnDegrade() {
    // 并发保护：5 秒轮询与「重发后立刻刷新」可能同时到达，重入只会让旧响应覆盖新结果。
    if (columnDegradeFetching) return;
    if (!columnSessionIsVerified()) return;
    columnDegradeFetching = true;
    try {
      const data = await columnApi(COLUMN_DEGRADE_STATUS_PATH);
      columnDegradeStatus = data !== null && typeof data === 'object' && !Array.isArray(data) ? data : null;
      renderColumnDegrade();
      // 守卫状态与降级层一起刷：两者都在这个面板里，分开刷会出现「降级正常但读不了」的割裂画面。
      await refreshColumnGuard();
    } catch (error) {
      // 读失败不清空上一次快照（面板保留最后已知状态），只提示原因。
      columnDegradeMsg('读取降级状态失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    } finally {
      columnDegradeFetching = false;
    }
  }

  function startColumnDegradePoll() {
    stopColumnDegradePoll();
    // 页面不可见时不建表：定时器停掉后返回本页会重新拉一次（setConsolePage 与 visibilitychange 都会触发）。
    if (typeof document !== 'undefined' && document.hidden === true) return;
    columnDegradeTimer = setInterval(refreshColumnDegrade, COLUMN_DEGRADE_POLL_MS);
  }

  function stopColumnDegradePoll() {
    if (columnDegradeTimer !== null) { clearInterval(columnDegradeTimer); columnDegradeTimer = null; }
  }

  async function columnDegradeRunNotified(result, okMessage) {
    // 恢复成功 / 失败都要把服务端的 reason/failed/messages 原样展示出来，不自己编结论。
    // 契约有两套失败形状：400 precondition-failed 用 {reason,failed,messages}；
    // 503（降级层未初始化）等用 {ok:false,error}——两者都要显示，否则用户只看到「操作失败」。
    const reason = result && typeof result.reason === 'string' && result.reason !== ''
      ? result.reason
      : (result && typeof result.error === 'string' ? result.error : '');
    const failed = result && Array.isArray(result.failed) ? result.failed : [];
    const messages = result && Array.isArray(result.messages) ? result.messages : [];
    const detail = [...messages, reason].filter((item) => typeof item === 'string' && item !== '').join('；');
    if (result && result.ok === true) {
      columnDegradeMsg(okMessage + (detail === '' ? '' : '（' + detail + '）'), 'ok');
      return;
    }
    const head = reason === 'precondition-failed'
      ? '前置条件未满足（' + failed.length + ' 项）'
      : '操作失败';
    columnDegradeMsg(head + (detail === '' ? '。' : '：' + detail), 'err');
  }

  async function columnDegradeResendNotify() {
    if (columnDegradeBusy) return;
    columnDegradeBusy = true;
    columnDegradeMsg('正在重发降级通知…', 'meta');
    renderColumnDegrade();
    try {
      const result = await columnApi(COLUMN_DEGRADE_RESEND_PATH, 'POST', {});
      const status = result && typeof result.notifyStatus === 'string' ? result.notifyStatus : '';
      if (result && result.ok === true) {
        const readable = status === '' ? '未知' : (COLUMN_DEGRADE_NOTIFY_TEXT[status] || status);
        columnDegradeMsg('已重发降级通知，发送接口回执：' + readable + '。', status === 'delivered' ? 'ok' : 'err');
      } else {
        columnDegradeMsg('重发失败：' + (result && result.error ? result.error : '未知原因'), 'err');
      }
      if (result && result.degrade !== null && typeof result.degrade === 'object' && columnDegradeStatus !== null) {
        columnDegradeStatus = Object.assign({}, columnDegradeStatus, { degrade: result.degrade });
      }
      await refreshColumnDegrade();
    } catch (error) {
      columnDegradeMsg('重发失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    } finally {
      columnDegradeBusy = false;
      renderColumnDegrade();
    }
  }

  async function columnDegradeRecover() {
    if (columnDegradeBusy) return;
    if (!columnDegradeStatus || columnDegradeStatus.canRecover !== true) {
      columnDegradeMsg('前置条件未全部满足，不能发起受控恢复。', 'err');
      return;
    }
    columnDegradeBusy = true;
    columnDegradeMsg('正在执行受控恢复…', 'meta');
    renderColumnDegrade();
    try {
      // 服务端完全不读请求体；这里按契约传 {}，不夹带任何本地判断结果。
      const result = await columnApi(COLUMN_DEGRADE_RECOVER_PATH, 'POST', {});
      await columnDegradeRunNotified(result, '受控恢复成功，当前级别 ' + columnDegradeLevelText(result && result.level));
      await refreshColumnDegrade();
    } catch (error) {
      columnDegradeMsg('受控恢复失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    } finally {
      columnDegradeBusy = false;
      renderColumnDegrade();
    }
  }

  function columnGuardStateText(state) {
    if (state === 'all-paused') return '全部暂停（含读取）';
    if (state === 'restricted') return '仅写入暂停';
    if (state === 'normal') return '正常';
    return state === null || state === undefined || state === '' ? '未知' : String(state);
  }

  function renderColumnGuard() {
    const data = columnGuardStatus;
    const stateEl = columnDegradeEl('columnGuardState');
    const updatedEl = columnDegradeEl('columnGuardUpdated');
    const state = data !== null && typeof data === 'object' && typeof data.effectiveState === 'string'
      ? data.effectiveState
      : (data !== null && typeof data === 'object' && typeof data.state === 'string' ? data.state : null);
    if (stateEl) {
      stateEl.textContent = data === null ? '—' : columnGuardStateText(state);
      stateEl.className = state === 'normal' ? 'ok' : (state === null ? '' : 'err');
    }
    if (updatedEl) {
      updatedEl.textContent = data === null
        ? '未读取'
        : '读取于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    }
    const anomalyEl = columnDegradeEl('columnGuardAnomaly');
    if (anomalyEl) {
      const id = data !== null && typeof data === 'object' && typeof data.anomalyId === 'string' ? data.anomalyId : '';
      anomalyEl.textContent = id === '' ? '—' : id;
    }
    const sinceEl = columnDegradeEl('columnGuardSince');
    if (sinceEl) {
      const since = data !== null && typeof data === 'object' && Number.isFinite(data.since) ? data.since : null;
      sinceEl.textContent = since === null ? '—' : new Date(since).toLocaleString('zh-CN', { hour12: false });
    }
    const notifyEl = columnDegradeEl('columnGuardNotify');
    if (notifyEl) {
      const notify = data !== null && typeof data === 'object' && data.notify !== null && typeof data.notify === 'object' ? data.notify : null;
      const status = notify === null || typeof notify.status !== 'string' ? null : notify.status;
      notifyEl.textContent = status === null
        ? '—'
        : (status === 'delivered' ? '已送达（真实回执）' : status === 'failed' ? '发送失败' : status);
      notifyEl.className = status === 'delivered' ? 'ok' : (status === null ? '' : 'err');
    }
    const identityEl = columnDegradeEl('columnGuardIdentity');
    if (identityEl) {
      const ok = data !== null && typeof data === 'object' && data.identityOk === true;
      identityEl.textContent = data === null ? '—' : (ok ? '是' : '否');
      identityEl.className = data === null ? '' : (ok ? 'ok' : 'err');
    }
    const recoverBtn = columnDegradeEl('columnGuardRecover');
    if (recoverBtn) {
      // 只有守卫停在非 normal 时才需要这个按钮；其余情况禁用（不是安全判定，只是省一次必然无意义的点击）。
      recoverBtn.disabled = columnGuardBusy || data === null || state === 'normal';
    }
  }

  async function refreshColumnGuard() {
    if (!columnSessionIsVerified()) return;
    try {
      const status = await api(COLUMN_GUARD_STATUS_PATH);
      const guard = status !== null && typeof status === 'object' && status.identityGuard !== null && typeof status.identityGuard === 'object'
        ? status.identityGuard
        : null;
      columnGuardStatus = guard;
      renderColumnGuard();
    } catch (error) {
      // 守卫的错误必须写在守卫自己的消息位（#columnGuardMsg）。
      // 旧写法走 columnDegradeMsg → #columnDegradeMsg：那是降级面板的位置，而守卫与降级是两套
      // 独立机制，降级面板此时可能是隐藏的，用户根本看不到这条错误。
      columnMsg('columnGuardMsg', '读取身份守卫状态失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  async function columnGuardRunRecover() {
    if (columnGuardBusy) return;
    columnGuardBusy = true;
    const failedEl = columnDegradeEl('columnGuardFailed');
    if (failedEl) { failedEl.hidden = true; failedEl.textContent = ''; }
    columnMsg('columnGuardMsg', '正在请求解除身份守卫…', 'meta');
    renderColumnGuard();
    try {
      // 服务端完全不读请求体；这里按契约传 {}，不夹带任何本地判断结果。
      const result = await columnApi(COLUMN_GUARD_RECOVER_PATH, 'POST', {});
      if (result && result.ok === true) {
        const state = result.state === null || result.state === undefined ? 'normal' : String(result.state);
        columnMsg('columnGuardMsg', '已解除，当前守卫状态：' + columnGuardStateText(state), 'ok');
      } else {
        const messages = result && Array.isArray(result.messages) ? result.messages : [];
        const failed = result && Array.isArray(result.failed) ? result.failed : [];
        const reason = result && typeof result.reason === 'string'
          ? result.reason
          : (result && typeof result.error === 'string' ? result.error : '未知原因');
        columnMsg('columnGuardMsg', '解除被拒绝（' + reason + '）', 'err');
        if (failedEl) {
          // 缺哪一条就照服务端的话说哪一条，不自己编结论。
          failedEl.textContent = messages.length > 0 ? messages.join('；') : ('未满足：' + failed.join('、'));
          failedEl.hidden = messages.length === 0 && failed.length === 0;
        }
      }
      await refreshColumnGuard();
    } catch (error) {
      columnMsg('columnGuardMsg', '解除失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    } finally {
      columnGuardBusy = false;
      renderColumnGuard();
    }
  }

  function columnSettingsEl(id) { return document.getElementById(id); }

  function ensureColumnSettingsDom() {
    if (columnSettingsDomReady) return;
    const caps = columnSettingsEl('columnSettingsCaps');
    if (caps) {
      for (const item of COLUMN_CAPS) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.id = 'columnCap' + item[0].charAt(0).toUpperCase() + item[0].slice(1);
        input.dataset.cap = item[0];
        input.addEventListener('change', columnSettingsMarkDirty);
        label.appendChild(input);
        label.appendChild(document.createTextNode(' ' + item[1]));
        caps.appendChild(label);
      }
    }
    const actions = columnSettingsEl('columnSettingsActions');
    if (actions) {
      for (const item of COLUMN_ACTIONS) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.id = 'columnAction' + item[0].replace(/-/g, '_');
        input.dataset.action = item[0];
        label.appendChild(input);
        label.appendChild(document.createTextNode(' ' + item[1]));
        actions.appendChild(label);
      }
    }
    const dirtyInputs = ['columnReadOnly', 'columnPatrolEnabled', 'columnPatrolStart', 'columnPatrolEnd', 'columnQuotaBrowse', 'columnQuotaPost', 'columnQuotaComment'];
    for (const id of dirtyInputs) {
      const el = columnSettingsEl(id);
      if (el) {
        el.addEventListener('input', columnSettingsMarkDirty);
        el.addEventListener('change', columnSettingsMarkDirty);
      }
    }
    const reload = columnSettingsEl('columnSettingsReload');
    if (reload) reload.addEventListener('click', function () { reloadColumnSettings(); });
    const auditRefresh = columnSettingsEl('columnAuditRefresh');
    if (auditRefresh) auditRefresh.addEventListener('click', refreshColumnAudit);
    columnSettingsDomReady = true;
  }

  function columnCapEl(cap) { return columnSettingsEl('columnCap' + cap.charAt(0).toUpperCase() + cap.slice(1)); }

  function columnSettingsCollect() {
    const caps = {};
    for (const item of COLUMN_CAPS) {
      const el = columnCapEl(item[0]);
      caps[item[0]] = Boolean(el && el.checked);
    }
    const num = function (id, fallback) {
      const el = columnSettingsEl(id);
      const value = el ? Number(el.value) : NaN;
      return Number.isInteger(value) ? value : fallback;
    };
    const text = function (id, fallback) {
      const el = columnSettingsEl(id);
      const value = el ? String(el.value || '').trim() : '';
      return /^\d{2}:\d{2}$/.test(value) ? value : fallback;
    };
    return {
      capabilities: caps,
      readOnly: Boolean(columnSettingsEl('columnReadOnly') && columnSettingsEl('columnReadOnly').checked),
      patrol: {
        enabled: Boolean(columnSettingsEl('columnPatrolEnabled') && columnSettingsEl('columnPatrolEnabled').checked),
        window: { start: text('columnPatrolStart', '07:00'), end: text('columnPatrolEnd', '23:00') },
      },
      quota: {
        browse: num('columnQuotaBrowse', 14),
        post: num('columnQuotaPost', 2),
        comment: num('columnQuotaComment', 12),
      },
    };
  }

  function columnSettingsJson(settings) { try { return JSON.stringify(settings); } catch (error) { return ''; } }

  function columnSettingsDiff(settings) {
    const before = columnSettingsSnapshot;
    if (!before || !settings) return [];
    const lines = [];
    for (const item of COLUMN_CAPS) {
      const b = before.capabilities && before.capabilities[item[0]] === true;
      const a = settings.capabilities && settings.capabilities[item[0]] === true;
      if (a !== b) lines.push(item[1] + '：' + (b ? '开' : '关') + ' → ' + (a ? '开' : '关'));
    }
    if (Boolean(before.readOnly) !== Boolean(settings.readOnly)) lines.push('只读模式：' + (before.readOnly ? '开' : '关') + ' → ' + (settings.readOnly ? '开' : '关'));
    const bp = before.patrol || {};
    const ap = settings.patrol || {};
    if (Boolean(bp.enabled) !== Boolean(ap.enabled)) lines.push('后台巡逻：' + (bp.enabled ? '开' : '关') + ' → ' + (ap.enabled ? '开' : '关'));
    const bw = bp.window || {};
    const aw = ap.window || {};
    if (bw.start !== aw.start || bw.end !== aw.end) lines.push('巡逻时段：' + (bw.start || '?') + '–' + (bw.end || '?') + ' → ' + (aw.start || '?') + '–' + (aw.end || '?'));
    const bq = before.quota || {};
    const aq = settings.quota || {};
    const quotaNames = { browse: '浏览额度', post: '发帖额度', comment: '评论额度' };
    for (const key of ['browse', 'post', 'comment']) {
      if (bq[key] !== aq[key]) lines.push(quotaNames[key] + '：' + String(bq[key]) + ' → ' + String(aq[key]));
    }
    return lines;
  }

  function columnSettingsSelectedActions() {
    const out = [];
    for (const item of COLUMN_ACTIONS) {
      const el = columnSettingsEl('columnAction' + item[0].replace(/-/g, '_'));
      if (!el || !el.checked) continue;
      if (item[0].indexOf('reset-') === 0) out.push({ type: 'reset', scope: item[0].slice('reset-'.length) });
      else out.push({ type: 'recover', scope: item[0].slice('recover-'.length) });
    }
    return out;
  }

  function columnSettingsMsg(message, kind) {
    const el = columnSettingsEl('columnSaveMsg');
    if (!el) return;
    el.textContent = message || '';
    el.className = kind === 'err' ? 'err' : (kind === 'ok' ? 'ok' : 'meta');
  }

  function columnSettingsProblems() {
    const problems = [];
    const timeRe = /^\d{2}:\d{2}$/;
    const startEl = columnSettingsEl('columnPatrolStart');
    const endEl = columnSettingsEl('columnPatrolEnd');
    for (const item of [[startEl, '开始时间'], [endEl, '结束时间']]) {
      const el = item[0];
      const value = el ? String(el.value || '').trim() : '';
      if (!timeRe.test(value)) problems.push(item[1] + '格式必须是 HH:MM');
    }
    for (const item of [
      ['columnQuotaBrowse', '浏览额度'],
      ['columnQuotaPost', '发帖额度'],
      ['columnQuotaComment', '评论额度'],
    ]) {
      const el = columnSettingsEl(item[0]);
      const raw = el ? String(el.value || '').trim() : '';
      const value = Number(raw);
      if (raw === '' || !Number.isInteger(value) || value < 0 || value > 99) problems.push(item[1] + '必须是 0–99 的整数');
    }
    return problems;
  }

  function columnSettingsActionSignature() {
    return columnSettingsSelectedActions().map(function (action) { return action.type + ':' + action.scope; }).join(',');
  }

  function columnSettingsClearActions() {
    for (const item of COLUMN_ACTIONS) {
      const el = columnSettingsEl('columnAction' + item[0].replace(/-/g, '_'));
      if (el && el.checked) el.checked = false;
    }
  }

  function columnSettingsMarkDirty() {
    if (!columnSettingsSnapshot) return;
    const now = columnSettingsJson(columnSettingsCollect());
    const before = columnSettingsJson(columnSettingsSnapshot);
    const actionsNow = columnSettingsActionSignature();
    columnSettingsDirty = now !== before || actionsNow !== '';
    const note = columnSettingsEl('columnDraftNote');
    if (note) note.hidden = !columnSettingsDirty;
    const problems = columnSettingsProblems();
    if (problems.length > 0) { columnSettingsMsg('输入无效：' + problems.join('；'), 'err'); return; }
    columnSettingsMsg(columnSettingsDirty ? '有未保存的修改' : '', 'meta');
  }

  function columnSettingsQuotaLive(controller) {
    const names = { read: '浏览', post: '发帖', comment: '评论' };
    if (!controller || typeof controller !== 'object') return '已用/上限：读取中…';
    const parts = [];
    for (const key of ['read', 'post', 'comment']) {
      const bucket = controller[key];
      if (bucket && typeof bucket === 'object') parts.push(names[key] + ' ' + String(bucket.used) + '/' + String(bucket.limit));
    }
    if (controller.writePaused === true) parts.push('写暂停中');
    if (controller.accessPaused === true) parts.push('访问暂停中');
    return parts.length > 0 ? '已用/上限：' + parts.join('　') : '已用/上限：—';
  }

  function renderColumnSettings(data) {
    ensureColumnSettingsDom();
    const settings = data && data.settings ? data.settings : null;
    if (!settings) { columnSettingsMsg('服务端未返回配置', 'err'); return; }
    const caps = settings.capabilities || {};
    for (const item of COLUMN_CAPS) {
      const el = columnCapEl(item[0]);
      if (el) el.checked = caps[item[0]] === true;
    }
    const readOnly = columnSettingsEl('columnReadOnly');
    if (readOnly) readOnly.checked = settings.readOnly === true;
    const patrol = settings.patrol || {};
    const patrolEnabled = columnSettingsEl('columnPatrolEnabled');
    if (patrolEnabled) patrolEnabled.checked = patrol.enabled === true;
    const windowInfo = patrol.window || {};
    const startEl = columnSettingsEl('columnPatrolStart');
    if (startEl) startEl.value = typeof windowInfo.start === 'string' ? windowInfo.start : '07:00';
    const endEl = columnSettingsEl('columnPatrolEnd');
    if (endEl) endEl.value = typeof windowInfo.end === 'string' ? windowInfo.end : '23:00';
    const quota = settings.quota || {};
    const map = { columnQuotaBrowse: 'browse', columnQuotaPost: 'post', columnQuotaComment: 'comment' };
    for (const id of Object.keys(map)) {
      const el = columnSettingsEl(id);
      const value = quota[map[id]];
      if (el) el.value = String(Number.isInteger(value) ? value : 0);
    }
    columnSettingsSnapshot = columnSettingsCollect();
    columnSettingsDirty = false;
    const note = columnSettingsEl('columnDraftNote');
    if (note) note.hidden = true;
    const live = columnSettingsEl('columnQuotaLive');
    if (live) live.textContent = columnSettingsQuotaLive(data ? data.controller : null);
    columnSettingsMsg('', 'meta');
    const steps = columnSettingsEl('columnSaveSteps');
    if (steps) { steps.hidden = true; steps.textContent = ''; }
  }

  async function refreshColumnSettings() {
    if (!columnSessionIsVerified()) return;
    ensureColumnSettingsDom();
    try {
      const data = await columnApi(COLUMN_SETTINGS_PATH);
      if (data && data.ok === true) {
        renderColumnSettings(data);
        columnSettingsLoadedOnce = true;
      } else {
        columnSettingsMsg('读取配置失败：' + ((data && (data.error || data.reason)) || '未知错误'), 'err');
      }
    } catch (error) {
      columnSettingsMsg('读取配置失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  async function reloadColumnSettings() {
    if (columnSettingsDirty && !confirm('放弃未保存的修改并重新读取服务端配置？')) return;
    await refreshColumnSettings();
  }

  function columnSaveStepsRender(steps) {
    const box = columnSettingsEl('columnSaveSteps');
    if (!box) return;
    box.hidden = false;
    box.textContent = '';
    const list = Array.isArray(steps) ? steps : [];
    for (const step of list) {
      const line = document.createElement('div');
      const ok = step && step.ok === true;
      line.className = ok ? 'ok' : 'err';
      const names = { 'save-settings': '保存配置', 'apply-quota': '下发额度', reset: '重置额度', recover: '恢复' };
      const label = names[step && step.type] || String((step && step.type) || '步骤');
      const scope = step && typeof step.scope === 'string' ? '（' + step.scope + '）' : '';
      line.textContent = (ok ? '✓ ' : '✗ ') + label + scope + (ok ? '' : '：' + String((step && step.reason) || '失败'));
      box.appendChild(line);
    }
  }

  async function columnSaveSettings() {
    if (columnSettingsBusy) return { ok: false, busy: true };
    // 配置还没读到（GET 失败）时没有基线可比，强行保存会把页面默认值当用户意图写回服务端。
    // 这时只允许退出、不保存——否则用户会被「保存失败」永久挡在页面上（旧版本就这样退不出去）。
    if (!columnSettingsSnapshot) return { ok: true, skipped: true, reason: 'no-snapshot' };
    const settings = columnSettingsCollect();
    const actions = columnSettingsSelectedActions();
    const problems = columnSettingsProblems();
    if (problems.length > 0) { columnSettingsMsg('输入无效，未保存：' + problems.join('；'), 'err'); return { ok: false, invalid: true, reason: problems.join('；') }; }
    const diff = columnSettingsDiff(settings);
    if (diff.length === 0 && actions.length === 0) { columnSettingsMsg('没有需要保存的修改。', 'meta'); return { ok: true, skipped: true, reason: 'no-changes' }; }
    const lines = [];
    if (diff.length > 0) { lines.push('配置变更：'); for (const line of diff) lines.push('· ' + line); }
    if (actions.length > 0) {
      lines.push('额外执行：');
      for (const action of actions) lines.push('· ' + (action.type === 'reset' ? '重置额度（' + action.scope + '）' : '恢复（' + action.scope + '）'));
    }
    lines.push('');
    lines.push('执行顺序：保存配置 → 下发额度 → 重置额度 → 恢复；一步失败立即停止，不回滚。');
    lines.push('确定保存并退出？');
    if (!confirm(lines.join('\n'))) return { ok: false, cancelled: true };
    columnSettingsBusy = true;
    columnSettingsMsg('正在保存…', 'meta');
    try {
      const result = await columnApi(COLUMN_SETTINGS_APPLY_PATH, 'POST', { settings: settings, actions: actions });
      columnSaveStepsRender(result ? result.steps : []);
      if (result && result.ok === true) {
        columnSettingsMsg('已保存并生效。', 'ok');
        columnSettingsSnapshot = result.settings ? JSON.parse(JSON.stringify(result.settings)) : columnSettingsCollect();
        columnSettingsDirty = false;
        // P3-1：动作已经执行过，必须清空勾选，否则下次会重复重置/恢复。
        columnSettingsClearActions();
        const note = columnSettingsEl('columnDraftNote');
        if (note) note.hidden = true;
        const live = columnSettingsEl('columnQuotaLive');
        if (live) live.textContent = columnSettingsQuotaLive(result.controller);
        await refreshColumnAudit();
        return { ok: true, saved: true };
      }
      const failed = result && result.failed ? String(result.failed) : ((result && (result.error || result.reason)) || '未知错误');
      const savedOk = Array.isArray(result && result.steps) && result.steps.some(function (step) { return step && step.type === 'save-settings' && step.ok === true; });
      const prefix = savedOk ? '配置已保存并生效，但' : '保存未完成：';
      const tail = savedOk ? '；开关/只读/时段已按新值执行，额度与动作未完成（再点一次「保存并退出」只会重试未完成的部分）' : '（已完成的步骤见上；未完成的不会继续执行）';
      columnSettingsMsg(prefix + failed + tail, 'err');
      return { ok: false, reason: prefix + failed };
    } catch (error) {
      const message = '保存请求失败：' + (error && error.message ? error.message : '未知错误');
      columnSettingsMsg(message, 'err');
      return { ok: false, reason: message };
    } finally {
      columnSettingsBusy = false;
    }
  }

  async function columnSaveAndExit() {
    const result = await columnSaveSettings();
    if (result.busy === true) return;
    if (result.cancelled === true) { columnMsg('columnLogoutMsg', '已取消保存，未退出。', 'meta'); return; }
    if (result.ok !== true) { columnMsg('columnLogoutMsg', '保存未完成，已留在本页：' + (result.reason || '请先处理上方提示'), 'err'); return; }
    if (result.skipped === true && result.reason === 'no-snapshot') {
      columnMsg('columnLogoutMsg', '配置尚未读取成功，本次不保存，直接退出。', 'meta');
    }
    await columnSubmitLogout(result.saved === true);
  }

  function clearColumnAudit() {
    ++columnAuditRequestId;
    columnAuditLoadedOnce = false;
    const msg = columnSettingsEl('columnAuditMsg');
    const box = columnSettingsEl('columnAuditTable');
    if (msg) msg.textContent = '';
    if (box) box.textContent = '';
  }

  async function refreshColumnAudit() {
    if (!columnSessionIsVerified()) return;
    // Only the latest request of the current session can update the audit view.
    columnAuditLoadedOnce = true;
    const requestId = ++columnAuditRequestId;
    const isCurrent = () => requestId === columnAuditRequestId && columnSessionIsVerified();
    const msg = columnSettingsEl('columnAuditMsg');
    const box = columnSettingsEl('columnAuditTable');
    if (msg) msg.textContent = '读取中…';
    try {
      const data = await columnApi(COLUMN_AUDIT_PATH + '?limit=50', undefined, undefined, isCurrent);
      if (!isCurrent()) return;
      if (!data || data.ok !== true) {
        if (box) box.textContent = '';
        if (msg) msg.textContent = '读取失败：' + ((data && (data.error || data.reason)) || '未知错误');
        return;
      }
      const entries = Array.isArray(data.entries) ? data.entries : [];
      if (msg) msg.textContent = String(data.day || '') + ' 共 ' + String(entries.length) + ' 条（最近在前）';
      if (!box) return;
      box.textContent = '';
      if (entries.length === 0) { box.textContent = '当日暂无审计记录。'; return; }
      const table = document.createElement('table');
      const head = document.createElement('tr');
      for (const title of ['时间', '平台', '动作', '结果', '原因']) {
        const th = document.createElement('th');
        th.textContent = title;
        head.appendChild(th);
      }
      table.appendChild(head);
      for (const entry of entries.slice().reverse()) {
        const row = document.createElement('tr');
        const at = Number.isFinite(entry.at) ? new Date(entry.at).toLocaleString('zh-CN', { hour12: false }) : '—';
        for (const value of [at, entry.platform || '—', entry.action || '—', entry.result || '—', entry.reason || '—']) {
          const td = document.createElement('td');
          td.textContent = String(value);
          row.appendChild(td);
        }
        table.appendChild(row);
      }
      box.appendChild(table);
    } catch (error) {
      if (!isCurrent()) return;
      if (box) box.textContent = '';
      if (msg) msg.textContent = '读取失败：' + (error && error.message ? error.message : '未知错误');
    }
  }

  function columnSettingsHasUnsaved() { return columnSettingsDirty === true; }

  function columnFailureMessage(reason) {
    const messages = {
      'agent-not-paused': '二代 AI 尚未暂停。请到「二代仿真」页点击「暂停二代 AI」；本次未做任何改动。',
      'password-too-short': '密码至少 10 个字符。',
      'password-equals-console-token': '密码不能与控制台访问令牌相同。',
      'already-set': '专栏密码已设置，请直接验证。',
      'state-untrusted': '密码状态不可信（本地密码文件已损坏或无法解析）。请直接使用「忘记密码」重新设置。',
      'persist-failed': '保存失败（磁盘写入失败），本次未做任何改动；请稍后重试。',
    };
    return messages[reason] || ('操作失败：' + (reason || '未知原因'));
  }

  async function columnHandleFailure(result, messageId) {
    const reason = result && result.reason;
    let text = columnFailureMessage(reason);
    if (reason === 'agent-not-paused' && result && result.agentPaused) {
      const still = [];
      if (result.agentPaused.socialV2 !== true) still.push('二代仿真（到「二代仿真」页点「暂停二代 AI」）');
      if (still.length > 0) text = '仍在运行：' + still.join('、') + '。请先暂停它们，再重新设置密码；本次未做任何改动。';
    }
    columnMsg(messageId, text, 'err');
    if (reason === 'already-set' || reason === 'state-untrusted') await refreshColumnStatus();
    else renderColumnView();
  }

  function columnPasswordsMatch(firstId, secondId, messageId) {
    const first = columnEl(firstId);
    const second = columnEl(secondId);
    const firstValue = first ? first.value : '';
    const secondValue = second ? second.value : '';
    if (firstValue.length < COLUMN_MIN_PASSWORD) {
      columnMsg(messageId, '密码至少 ' + COLUMN_MIN_PASSWORD + ' 个字符。', 'err');
      return null;
    }
    if (firstValue !== secondValue) {
      columnMsg(messageId, '两次输入的密码不一致。', 'err');
      return null;
    }
    return firstValue;
  }

  async function columnSubmitSetup() {
    const password = columnPasswordsMatch('columnSetPassword', 'columnSetConfirm', 'columnSetMsg');
    if (password === null) return;
    try {
      const result = await columnApi(COLUMN_SETUP_PATH, 'POST', { password });
      if (result && result.ok === true) {
        columnVerifiedAt = Date.now();
        columnLastActivityAt = Date.now();
        const first = columnEl('columnSetPassword'); if (first) first.value = '';
        const second = columnEl('columnSetConfirm'); if (second) second.value = '';
        columnMsg('columnSetMsg', '密码已设置。', 'ok');
        await refreshColumnStatus();
      } else {
        await columnHandleFailure(result, 'columnSetMsg');
      }
    } catch (error) {
      columnMsg('columnSetMsg', '设置失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  async function columnSubmitVerify() {
    const input = columnEl('columnVerifyPassword');
    const password = input ? input.value : '';
    if (password === '') { columnMsg('columnVerifyMsg', '请输入专栏密码。', 'err'); return; }
    try {
      const result = await columnApi(COLUMN_VERIFY_PATH, 'POST', { password });
      if (result && result.ok === true) {
        columnVerifiedAt = Date.now();
        columnLastActivityAt = Date.now();
        if (input) input.value = '';
        columnMsg('columnVerifyMsg', '', 'meta');
        await refreshColumnStatus();
        return;
      }
      const reason = result && result.reason;
      if (reason === 'locked') {
        columnLockedUntil = Date.now() + (Number.isFinite(result.lockedSeconds) ? result.lockedSeconds : 0) * 1000;
        columnMsg('columnVerifyMsg', '密码已锁定，请稍后再试。', 'err');
        renderColumnView();
      } else if (reason === 'wrong-password') {
        columnMsg('columnVerifyMsg', '密码错误（已失败 ' + (result.failedAttempts || 0) + ' 次）。', 'err');
      } else if (reason === 'untrusted' || reason === 'unset') {
        await refreshColumnStatus();
      } else {
        columnMsg('columnVerifyMsg', '验证失败：' + (reason || '未知原因'), 'err');
      }
    } catch (error) {
      columnMsg('columnVerifyMsg', '验证失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  async function columnSubmitLogout(saved) {
    if (columnLogoutBusy) return;
    columnLogoutBusy = true;
    try {
      // m35946：这里原本是 columnApi(COLUMN_LOGOUT_PATH, 'POST') 不带 body。api() 只在 body 为真时
      // 才设 content-type，而桥接对非 GET 一律要求 application/json（src/bridge.js 的 CSRF 门），
      // 于是退出请求被 415 拒掉，页面只会显示「退出失败，请重试」——这就是点了退不出去的原因。
      // 服务端这个路由根本不读 body，传空对象只是为了拿到正确的 content-type。
      const result = await columnApi(COLUMN_LOGOUT_PATH, 'POST', {});
      if (result && result.ok === true) {
        columnVerifiedAt = 0;
        columnLastActivityAt = 0;
        // 会话结束后配置快照作废：下次验证通过要重新从服务端读，不能拿上一次的当基线。
        columnSettingsLoadedOnce = false;
        columnSettingsSnapshot = null;
        columnSettingsDirty = false;
        clearColumnAudit();
        columnMsg('columnLogoutMsg', saved === true ? '已保存并退出专栏。' : '已退出专栏。', 'ok');
      } else {
        const reason = (result && (result.error || result.reason)) || '未知原因';
        columnMsg('columnLogoutMsg', '退出失败：' + reason + '（会话仍在，可重试）', 'err');
      }
      await refreshColumnStatus();
    } catch (error) {
      columnMsg('columnLogoutMsg', '退出失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    } finally {
      columnLogoutBusy = false;
    }
  }

  async function columnSubmitReset() {
    const password = columnPasswordsMatch('columnResetPassword', 'columnResetConfirm', 'columnResetMsg');
    if (password === null) return;
    try {
      const result = await columnApi(COLUMN_FORGOT_PATH, 'POST', { password });
      if (result && result.ok === true) {
        const first = columnEl('columnResetPassword'); if (first) first.value = '';
        const second = columnEl('columnResetConfirm'); if (second) second.value = '';
        columnVerifiedAt = 0;
        columnLastActivityAt = 0;
        columnForgotOpen = false;
        clearColumnAudit();
        columnMsg('columnResetMsg', '密码已重设，请用新密码验证。', 'ok');
        await refreshColumnStatus();
      } else {
        await columnHandleFailure(result, 'columnResetMsg');
      }
    } catch (error) {
      columnMsg('columnResetMsg', '重设失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  /* ── 原属主框架、面板内部使用的两个小工具（迁入本文件，避免反向依赖）──── */
  /** 毫秒差 → 人话。与原 console.html 的 fmtAgoMs 逐字相同。 */
  function columnFmtAgoMs(ms) {
    if (ms === null || ms === undefined || ms === '') return '未知';
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '未知';
    if (n < 1000) return '刚刚';
    if (n < 60_000) return Math.round(n / 1000) + ' 秒';
    if (n < 3_600_000) return Math.round(n / 60_000) + ' 分钟';
    if (n < 86_400_000) return Math.round(n / 3_600_000) + ' 小时';
    return Math.round(n / 86_400_000) + ' 天';
  }

  /** 按降级条件键取人话说明。与原 console.html 的 messageOf 同义（局部版）。 */
  function columnMessageOf(key) {
    for (const [k, text] of COLUMN_DEGRADE_CONDITIONS) {
      if (k === key) return text;
    }
    return String(key ?? '未知条件');
  }

  /* ── 事件绑定（原 console.html 的两个 IIFE，改为 mount() 时调用）──────── */
  /** 绑定认证区按钮。幂等：重复调用只重复 addEventListener，不会报错。 */
  var columnEntryBound = false;
  /* ── 绑定记录（每类一组；供 unbindAll 精确解绑）───────────────────── */
  var columnEntryBoundRecords = [];
  var columnDegradeBoundRecords = [];
  var columnVisibilityRecords = [];
  var columnBeforeUnloadRecords = [];

  /* ── 记录式事件绑定（支持「部分成功后失败」的精确回滚）───────────────── */

  /**
   * 逐个 addEventListener，并把成功的记下来；任何一步抛错就**逆序回滚已绑的**。
   *
   * 为什么需要它：一组里可能有多个元素，若第 3 个抛错，
   * 只靠一个 bound 布尔无法知道「前 2 个已经绑上了」——
   * 那样既解不干净（残留监听），也没法安全重试（重复绑定）。
   *
   * @param {Array<[Element|null, string, Function]>} entries [目标, 事件名, 回调]
   * @returns {Array<[Element, string, Function]>} 实际绑定成功的记录（供 unbind 用）
   */
  function bindRecorded(entries) {
    const bound = [];
    try {
      for (const item of entries) {
        const target = item[0];
        const type = item[1];
        const fn = item[2];
        if (!target || typeof target.addEventListener !== 'function') continue;
        target.addEventListener(type, fn);
        bound.push([target, type, fn]);
      }
    } catch (error) {
      // 逆序回滚；单条解绑失败不阻断其余（否则会把真正的错误掩盖掉）
      for (let i = bound.length - 1; i >= 0; i--) {
        const rec = bound[i];
        try { rec[0].removeEventListener(rec[1], rec[2]); } catch (e) { /* 忽略，继续清理 */ }
      }
      throw error;   // ★ 原始失败继续抛
    }
    return bound;
  }

  /** 按记录逆序解绑（幂等；单条失败不阻断其余）。 */
  function unbindRecorded(bound) {
    if (!Array.isArray(bound)) return;
    for (let i = bound.length - 1; i >= 0; i--) {
      const rec = bound[i];
      try { rec[0].removeEventListener(rec[1], rec[2]); } catch (e) { /* 忽略 */ }
    }
  }

  function bindColumnEntry() {
    if (columnEntryBound === true) return;   // 防重：mount 重复调用不累积监听器
    // 记录式：部分成功后失败也能精确回滚；全部成功才置标记。
    columnEntryBoundRecords = bindRecorded([
      [columnEl('columnSetSubmit'), 'click', columnSubmitSetup],
      [columnEl('columnVerifySubmit'), 'click', columnSubmitVerify],
      [columnEl('columnLogout'), 'click', columnSaveAndExit],
      [columnEl('columnForgotOpen'), 'click', onForgotOpenClick],
      [columnEl('columnResetSubmit'), 'click', columnSubmitReset],
    ]);
    columnEntryBound = true;
  }

  /** 绑定降级/守卫区按钮。 */
  var columnDegradeBound = false;
  function bindColumnDegrade() {
    if (columnDegradeBound === true) return;   // 防重
    columnDegradeBoundRecords = bindRecorded([
      [columnDegradeEl('columnDegradeResend'), 'click', columnDegradeResendNotify],
      [columnDegradeEl('columnDegradeRecover'), 'click', columnDegradeRecover],
      [columnDegradeEl('columnGuardRecover'), 'click', columnGuardRunRecover],
    ]);
    columnDegradeBound = true;
  }

  /**
   * 关标签页前提示「有未保存的修改」。
   *
   * 迁移来源：原 console.html :6597-6601 的 window.addEventListener('beforeunload', ...)。
   * **A2 会删掉那份**，所以必须在这里补一份，否则「关标签页提示未保存」会静默消失。
   *
   * 防重：mount() 若被调多次，监听器会累积（浏览器不会帮你合并）。
   * 用一个模块级标记位保证只注册一次。
   */
  /** visibilitychange 绑定（幂等）。原来直接 addEventListener，重复 mount 会累积。 */
  var columnVisibilityBound = false;
  function bindVisibility() {
    if (columnVisibilityBound === true) return;
    columnVisibilityRecords = bindRecorded([
      [document, 'visibilitychange', onColumnVisibilityChange],
    ]);
    columnVisibilityBound = true;
  }

  /** 「忘记密码」入口的点击回调（具名，便于失败时解绑）。 */
  function onForgotOpenClick() {
    columnForgotOpen = true;
    renderColumnView();
    columnMsg('columnForgotWarn', '重置密码前，请到「二代仿真」页点击「暂停二代 AI」，再重新设置密码', 'err');
  }

  /* ── 解绑（供 mount 失败回滚与 dispose 使用）───────────────────────── */

  /**
   * 摘掉本面板绑过的**全部**监听器，并把防重标记复位。幂等。
   *
   * 按绑定记录精确逆序解绑 —— 即使某一组当初只绑成功了前几个，
   * 也能准确摘掉那几个，不会漏也不会误摘。
   */
  function unbindAll() {
    unbindRecorded(columnEntryBoundRecords);
    unbindRecorded(columnDegradeBoundRecords);
    unbindRecorded(columnVisibilityRecords);
    unbindRecorded(columnBeforeUnloadRecords);
    columnEntryBoundRecords = [];
    columnDegradeBoundRecords = [];
    columnVisibilityRecords = [];
    columnBeforeUnloadRecords = [];
    columnEntryBound = false;
    columnDegradeBound = false;
    columnVisibilityBound = false;
    columnBeforeUnloadBound = false;
    // 定时器与状态一并复位（与 leave() 同语义）
    stopColumnTick();
    stopColumnStatusPoll();
    stopColumnDegradePoll();
    columnPageActive = false;
    clearColumnAudit();
  }

  /** 关标签页前的未保存提示（具名，便于 removeEventListener）。 */
  function onBeforeUnload(event) {
    if (!columnSettingsHasUnsaved()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  var columnBeforeUnloadBound = false;
  function bindBeforeUnload() {
    if (columnBeforeUnloadBound === true) return;
    columnBeforeUnloadRecords = bindRecorded([
      [window, 'beforeunload', onBeforeUnload],
    ]);
    columnBeforeUnloadBound = true;
  }

  /* ── 页签可见性处理（原 console.html 的 visibilitychange，改为面板自管）── */
  function onColumnVisibilityChange() {
    if (document.hidden === true) {
      if (typeof stopColumnDegradePoll === 'function') stopColumnDegradePoll();
      if (typeof stopColumnStatusPoll === 'function') stopColumnStatusPoll();
      return;
    }
    if (columnPageActive !== true) return;
    refreshColumnStatus();
    startColumnStatusPoll();
    if (columnSessionIsVerified()) {
      refreshColumnDegrade();
      startColumnDegradePoll();
    }
  }

  /* ── 面板对外契约 ──────────────────────────────────────────────────────── */
  var CONSOLE_COLUMN = Object.freeze({
    id: 'xiaoheihe',
    title: '小黑盒',
    note: '密码',
    icon: '◆',
    subtitle: '独立密码，才动得了。',
    description: '通过专栏密码进入小黑盒管理功能；密码独立于控制台令牌，每 15 分钟无操作或 2 小时后需要重新验证。',
    sectionId: 'section-xiaoheihe'
  });

  /**
   * 创建面板 API（供模块 index.mjs 在 staging.console 里挂载）。
   *
   * @param {object} deps 基础外壳注入的依赖（缺任一项直接抛，不兜底）
   * @param {object} deps.shell window.qqbConsoleShell（提供 registerPage / api / esc / showToast）
   */
  function createConsolePanel(deps) {
    const source = deps !== null && typeof deps === 'object' ? deps : {};
    if (source.shell === null || typeof source.shell !== 'object') {
      throw new TypeError('xiaoheihe 面板：缺少 shell（window.qqbConsoleShell）');
    }
    shell = source.shell;
    api = typeof source.shell.api === 'function' ? source.shell.api : null;
    esc = typeof source.shell.esc === 'function' ? source.shell.esc : null;
    if (api === null) throw new TypeError('xiaoheihe 面板：shell.api 不可用');
    if (esc === null) throw new TypeError('xiaoheihe 面板：shell.esc 不可用');

    // ⚠ 这里**不绑定任何事件**：createConsolePanel 是纯构造语义。
    //   绑定统一由 mount() 负责（契约里「DOM 就绪后调用一次」的那个钩子），
    //   并且每个绑定函数都带显式防重标记（见 bindColumnEntry / bindColumnDegrade /
    //   bindBeforeUnload / bindVisibility）——所以 mount 被重复调用也不会累积监听器。
    //
    //   历史：这里原本还绑了 visibilitychange + bindColumnEntry + bindColumnDegrade，
    //   与 mount() 完全重复。重复本身不会造成双重轮询（三个 start* 都先 stop 再 start，
    //   天然幂等），但会让点击监听器累积 —— 点一次「设置密码」执行两次 columnSubmitSetup。

    return {
      column: CONSOLE_COLUMN,
      /** 用户切到本专栏时：标记活跃并拉一次状态。 */
      enter() {
        columnPageActive = true;
        refreshColumnStatus();
        startColumnTick();
        startColumnStatusPoll();
        refreshColumnDegrade();
        startColumnDegradePoll();
      },
      /** 用户离开本专栏时：停表（基础外壳目前不调用，保留给将来的 leave 契约）。 */
      leave() {
        columnPageActive = false;
        stopColumnTick();
        stopColumnStatusPoll();
        stopColumnDegradePoll();
      },
      /**
       * 是否有未保存的修改。
       *
       * 供给 registerPage 的 beforeLeave 用：基础在「切换页面前」调用，
       * 返回 false 可阻止切换（用户选择「留下继续编辑」）。
       */
      hasUnsaved() {
        return columnSettingsHasUnsaved();
      },
      /** 诊断用：暴露关键状态快照（只读）。 */
      status() {
        return {
          active: columnPageActive,
          verified: columnSessionIsVerified(),
          hasStatus: columnStatus !== null,
          hasDegrade: columnDegradeStatus !== null,
        };
      },
    };
  }

  /**
   * 面板挂载：在基础控制台加载本脚本时**立即**注册专栏页。
   *
   * 为什么必须在这里注册（而不是等 index.mjs 调）：
   *   · 本文件是 <script src> 加载的，执行时机由基础控制（mountModuleColumn :5588）；
   *   · 此时 window.qqbConsoleShell 已由基础在 :5672 挂好；
   *   · 而 invokeModulePageEnter(page) 依赖 modulePageRegistry 里有 entry ——
   *     不注册就永远取不到，enter/leave 都不会执行。
   *
   * 未接入本模块时：本文件根本不会被请求（moduleConsoleAssets 为空 ⇒ 404），
   * 因此这里不存在「提前注册」的问题。
   */
  if (typeof window === 'object'
      && window.qqbConsoleShell
      && typeof window.qqbConsoleShell.registerPage === 'function') {
    const panel = createConsolePanel({ shell: window.qqbConsoleShell });
    window.qqbConsoleShell.registerPage(CONSOLE_COLUMN.id, {
      // 页头文案由模块自己给（基础控制台不认识「小黑盒」）。
      getView: function () {
        return {
          title: CONSOLE_COLUMN.title,
          subtitle: CONSOLE_COLUMN.subtitle,
          description: CONSOLE_COLUMN.description,
        };
      },
      // mount：section 已插入 DOM 后由基础调用一次（console.html:5609）。
      // 幂等：基础理论上只调一次，但事件绑定与 beforeunload 都做了防重。
      /**
       * mount：DOM 就绪后由基础调用一次。
       *
       * **自带失败回滚**：四个绑定是分步做的，任何一步抛错，
       * 已绑的监听器必须摘掉再抛 —— 否则基础虽然会移除 DOM，
       * 但 document/window 上的监听仍活着，后续切标签页仍会触发本面板的回调。
       */
      mount: function () {
        try {
          bindColumnEntry();
          bindColumnDegrade();
          bindVisibility();
          bindBeforeUnload();
        } catch (error) {
          try { unbindAll(); } catch (e) { /* 清理失败不能掩盖原始错误 */ }
          throw error;   // 让基础记录为 mount-threw
        }
      },

      /**
       * dispose：**可选契约**，基础在挂载失败或卸载时调用。
       * 职责：撤销本模块在 mount 期间对外部世界做的一切（监听器、定时器、状态）。
       * 幂等：重复调用安全。
       */
      dispose: function () {
        try { unbindAll(); } catch (e) { /* 幂等清理，忽略 */ }
      },
      // enter：用户切到本专栏。
      enter: function () { panel.enter(); },
      // leave：用户离开本专栏。**可选契约** —— 基础尚未调用（见 t27 方案），
      //        但先注册好，基础补上 invokeModulePageLeave 后即刻生效。
      leave: function () { panel.leave(); },
      /**
       * beforeLeave：**可选契约**，切页**之前**由基础调用。
       * 返回值语义：true / undefined = 允许离开；**只有严格 false 才阻止**。
       * 这样没实现本钩子的模块（贴巴）自然放行。
       */
      beforeLeave: function () {
        if (!panel.hasUnsaved()) return true;
        return confirm('修改未保存，确定退出吗？');
      },
    });
  }

  /* ── 同时挂到全局：供诊断与将来 index.mjs 取用（非必需路径）────────────── */
  if (typeof window === 'object') {
    window.qqbXiaoheihePanel = Object.freeze({
      create: createConsolePanel,
      COLUMN: CONSOLE_COLUMN,
    });
  }
})();
