/*
 * QQ 空间控制台面板（模块自带前端）—— 由基础控制台在「本模块已接入且已就绪」时按需加载。
 *
 * 本模块拥有专用控制台 gateway 与这组页面资产。宿主 runtime 在 QZone registry 发布后
 * 获取受限 gateway factory；模块缺席或未 ready 时专用 API fail-closed，页面显示错误态。
 *
 * ── 加载契约 ────────────────────────────────────────────────────────────
 *   window.qqbConsoleShell.registerPage(page, hooks)
 *     getView / mount / enter / leave / dispose
 *
 * ── 迁移来源 ────────────────────────────────────────────────────────────
 *   · section.html  ← public/console.html :2552-2599（48 行 / 5,078 B）
 *   · 本文件 JS     ← :2699-2717（顶层状态与常量）
 *                      + :5914-6331（QZONE_CONSOLE_BEGIN/END 块：24 函数 + 3 常量 + 13 监听）
 *   迁移原则：**逻辑一行未改**；只做三处适配：
 *     ① 13 个监听改走 bindRecorded（12 个闭包存引用 + 1 个 qzoneRefreshAudit 本来就具名）
 *     ② 顶层立即执行的绑定段移进 mount()
 *     ③ 新增 unbindAll / dispose（复用 XiaoHeiHe 的成熟实现）
 *
 * ── ⚠ 等价迁移：未新增 beforeLeave ──────────────────────────────────────
 *   现有行为：qzoneDraftDirty 只用于「跳过脏字段」与「提交后 version 判断」，
 *   **没有任何切页拦截** —— 改了配置未保存就切走会静默丢失。
 *   本轮**保持此行为不变**。这是已知缺陷，建议作为独立改进项，不在本次迁移范围。
 */
(function () {
  'use strict';

  /* ── 基础外壳注入的依赖 ─────────────────────────────────────────────── */
  var shell = null;

  /* ── 记录式绑定（复用 XiaoHeiHe 的成熟实现）─────────────────────────── */
  var qzoneBoundRecords = [];

  /**
   * 逐个 addEventListener 并记录；任何一步抛错就**逆序回滚已绑的**。
   * @param {Array<[Element|null, string, Function]>} entries
   * @returns {Array<[Element, string, Function]>} 实际绑定成功的记录
   */
  function bindRecorded(entries) {
    var bound = [];
    try {
      for (var i = 0; i < entries.length; i++) {
        var target = entries[i][0], type = entries[i][1], fn = entries[i][2];
        if (!target || typeof target.addEventListener !== 'function') continue;
        target.addEventListener(type, fn);
        bound.push([target, type, fn]);
      }
    } catch (error) {
      for (var j = bound.length - 1; j >= 0; j--) {
        try { bound[j][0].removeEventListener(bound[j][1], bound[j][2]); } catch (e) { /* 继续清理 */ }
      }
      throw error;
    }
    return bound;
  }

  function unbindRecorded(bound) {
    if (!Array.isArray(bound)) return;
    for (var i = bound.length - 1; i >= 0; i--) {
      try { bound[i][0].removeEventListener(bound[i][1], bound[i][2]); } catch (e) { /* 忽略 */ }
    }
  }

  /* ── 顶层状态与常量（原 :2699-2717，逐字迁入）────────────────────────── */
  const QZONE_COLUMN_BASE = '/api/console/qqspace-column';
  const qzoneToolNames = [
    ['read_posts', '读取说说'], ['read_comments', '读取评论'], ['publish', '发说说'],
    ['comment', '评论'], ['reply', '回复'], ['like', '点赞'],
  ];
  const qzoneQuotaNames = [['post', '发说说'], ['comment', '评论/回复'], ['like', '点赞']];
  let qzoneVerified = false;
  let qzoneSettings = null;
  // 控制台网关**刻意**不接任何派发注入点，`dispatchAvailable` 恒为 false（`Selectable/QZone/qzone-console-gateway.mjs`
  // 里的结构性金丝雀盯着这一点）。保留这个名字只是为了让「能力是否可用」全文件可搜索，不再据此分支。
  const qzoneDispatchAvailable = false;
  let qzonePasswordConfigured = false;
  let qzoneConfigValid = false;
  let qzoneStatusValid = false;
  let qzoneDraftDirty = false;
  let qzoneDirtyFields = new Set();
  let qzoneDraftVersion = 0;
  let qzoneConfigRequestId = 0;
  let qzoneStatusRequestId = 0;

  /* ── QZONE_CONSOLE 主体（原 :5914-6331，逻辑未改）────────────────────── */
  // QQ 空间专栏使用专属接口、CSRF 标记和服务端会话 Cookie，不经过 api()。
  function qzoneNode(id) { return document.getElementById(id); }
  function qzoneMessage(id, text, error = false) {
    const node = qzoneNode(id);
    if (node) { node.textContent = text; node.className = error ? 'err' : 'meta'; }
  }
  function qzoneUpdateManagementButtons() {
    const disabled = !qzoneVerified || !qzoneConfigValid || !qzoneStatusValid;
    for (const id of ['qzoneSave', 'qzoneRecoverRead', 'qzoneRecoverWrite', 'qzoneRecoverAll']) qzoneNode(id).disabled = disabled;
    for (const button of qzoneNode('qzoneQuotaReset').children) button.disabled = disabled;
  }
  function qzoneValidTimeRange(data) {
    return Number.isSafeInteger(data.intervalMinutes) && data.intervalMinutes >= 15 &&
      Number.isInteger(data.activeStart) && data.activeStart >= 0 && data.activeStart < 1440 &&
      Number.isInteger(data.activeEnd) && data.activeEnd >= 0 && data.activeEnd < 1440 && data.activeStart !== data.activeEnd;
  }
  function qzoneValidCommon(data) {
    return data && typeof data === 'object' && !Array.isArray(data) &&
      ['enabled', 'readAllowed', 'writeAllowed', 'accessPaused', 'writePaused'].every(key => typeof data[key] === 'boolean') &&
      data.tools && typeof data.tools === 'object' && !Array.isArray(data.tools) &&
      qzoneToolNames.every(([key]) => typeof data.tools[key] === 'boolean') && qzoneValidTimeRange(data);
  }
  function qzoneValidConfig(data) {
    return qzoneValidCommon(data) && data.limits && typeof data.limits === 'object' && !Array.isArray(data.limits) &&
      qzoneQuotaNames.every(([key]) => Number.isSafeInteger(data.limits[key]) && data.limits[key] >= 0 && data.limits[key] <= 99);
  }
  function qzoneValidStatus(data) {
    if (!qzoneValidCommon(data) || typeof data.dispatchAvailable !== 'boolean' ||
        typeof data.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.day) ||
        !Number.isFinite(Date.parse(data.day + 'T00:00:00Z')) || new Date(data.day + 'T00:00:00Z').toISOString().slice(0, 10) !== data.day ||
        !data.quota || typeof data.quota !== 'object' || Array.isArray(data.quota)) return false;
    return qzoneQuotaNames.every(([key]) => {
      const item = data.quota[key];
      return item && Number.isSafeInteger(item.used) && item.used >= 0 && Number.isSafeInteger(item.limit) && item.limit >= 0 && item.limit <= 99 &&
        Number.isSafeInteger(item.remaining) && item.remaining === Math.max(0, item.limit - item.used);
    });
  }
  function qzoneTimeText(minutes) { return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0'); }
  function qzoneTimeMinutes(value) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('活动时段必须填写有效时间。');
    return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  }
  async function qzoneRequest(path, method = 'GET', body) {
    const headers = { 'x-column-request': '1' };
    const token = localStorage.getItem('consoleToken');
    if (!token) throw new Error('缺少主控制台令牌，请先完成控制台鉴权。');
    headers['x-console-token'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(QZONE_COLUMN_BASE + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin',
    });
    let data;
    try { data = await response.json(); } catch { data = null; }
    if (response.status === 401 || response.status === 403 || (data && data.error === 'qzone-column-session-required')) {
      qzoneVerified = false;
      qzoneConfigValid = false; qzoneStatusValid = false; qzoneUpdateManagementButtons();
      qzoneRenderAuth();
      if (qzonePasswordConfigured) qzoneNode('qzoneVerify').hidden = false;
      qzoneMessage('qzoneAuthStatus', 'QQ 空间专栏会话已失效，请重新验证专栏密码。', true);
    }
    if (!response.ok || !data || data.ok !== true) {
      // The plugin-state endpoints answer 503 with a typed `error` code. Callers must be able to
      // branch on that code instead of matching message text, so it is attached to the error object.
      const error = new Error((data && (data.error || data.reason)) || (response.ok ? '服务端回执无效' : 'HTTP ' + response.status));
      error.status = response.status;
      if (data && typeof data.error === 'string') error.code = data.error;
      if (data && Array.isArray(data.missing)) error.missing = data.missing;
      throw error;
    }
    return data;
  }
  // ── 插件库不可用时的三种 503 回执 ────────────────────────────────────────────────────────────
  // 后端把「插件库不存在 / 字段不全 / 被占用」拆成三个**类型化**的错误码，而不是一句话。
  // 这里集中翻译成中文，并区分「临时、可手动重试」与「必须先修环境」两种情况 ——
  // 前者给「重新读取」按钮，后者不给（给了也只会一直失败）。
  const QZONE_PLUGIN_UNAVAILABLE = 'plugin-state-unavailable';
  const QZONE_PLUGIN_INCOMPLETE = 'plugin-state-incomplete';
  const QZONE_PLUGIN_BUSY = 'plugin-busy';

  function qzonePluginStateText(error) {
    if (!error || typeof error.code !== 'string') return null;
    if (error.code === QZONE_PLUGIN_UNAVAILABLE) {
      // 这条是给「换机 / 新装」的人看的：密码功能不依赖插件库，必须说清楚它还能用。
      return 'QQ 空间插件尚未在本机运行过（state/qzone-plugin-state.sqlite 不存在）。专栏密码功能仍可正常使用；插件运行过一次后，本页会自动读到配置与审计。';
    }
    if (error.code === QZONE_PLUGIN_INCOMPLETE) {
      const missing = Array.isArray(error.missing) ? error.missing.filter((name) => typeof name === 'string' && name !== '') : [];
      return '插件库缺少必填字段：' + (missing.length ? missing.join('、') : '（服务端未列出字段名）') +
        '。需要在仓库根运行 node scripts/qzone-migrate-plugin-state.mjs 后再回来重新读取。';
    }
    if (error.code === QZONE_PLUGIN_BUSY) {
      return '插件正忙（数据库被占用），请稍后重试。本页不会自动重试。';
    }
    return null;
  }
  function qzoneClearPluginState() {
    const notice = qzoneNode('qzoneStateNotice');
    if (notice) { notice.hidden = true; notice.textContent = ''; }
    const retryRow = qzoneNode('qzoneRetryRow');
    if (retryRow) retryRow.hidden = true;
  }
  /** 把 503 的类型码翻成界面提示；返回提示文本（非插件库错误时返回 null）。 */
  function qzoneShowPluginState(error) {
    const text = qzonePluginStateText(error);
    if (text === null) return null;
    const notice = qzoneNode('qzoneStateNotice');
    if (notice) { notice.hidden = false; notice.className = 'err'; notice.textContent = text; }
    // 只有 plugin-busy 是临时的；另外两种要先修环境，给重试按钮只会反复失败。
    const retryRow = qzoneNode('qzoneRetryRow');
    if (retryRow) retryRow.hidden = error.code !== QZONE_PLUGIN_BUSY;
    return text;
  }
  function qzoneRenderAuth() {
    qzoneNode('qzoneSetup').hidden = true;
    qzoneNode('qzoneVerify').hidden = true;
    qzoneNode('qzoneForgot').hidden = true;
    qzoneNode('qzoneAuthStateMessage').hidden = true;
    qzoneNode('qzonePanel').hidden = true;
    if (qzoneVerified) {
      qzoneNode('qzonePanel').hidden = false;
      qzoneNode('qzoneSessionMessage').textContent = '独立专栏会话有效';
    }
  }
  async function qzoneCheckAuth() {
    qzoneVerified = false; qzoneConfigRequestId++; qzoneStatusRequestId++;
    qzoneConfigValid = false; qzoneStatusValid = false; qzoneUpdateManagementButtons();
    qzoneMessage('qzoneAuthStatus', '正在连接 QQ 空间专栏认证接口…');
    try {
      const data = await qzoneRequest('/auth/status');
      if (typeof data.state !== 'string' || !data.session || typeof data.session.valid !== 'boolean' ||
          (data.state === 'locked' && (!Number.isSafeInteger(data.lockedSeconds) || data.lockedSeconds < 0))) throw new Error('认证状态不完整或无效');
      qzonePasswordConfigured = data.state === 'set' || data.state === 'locked' || data.state === 'untrusted';
      qzoneVerified = data.state === 'set' && data.session?.valid === true;
      qzoneRenderAuth();
      if (qzoneVerified) {
        qzoneMessage('qzoneAuthStatus', '专栏会话已由服务端确认。');
        await qzoneLoadDispatchStatus();
        if (!qzoneVerified) return;
        await qzoneLoadSettings();
        if (!qzoneVerified) return;
        await qzoneRefreshAudit();
      } else {
        if (data.state === 'unset') {
          qzoneNode('qzoneSetup').hidden = false;
          qzoneMessage('qzoneAuthStatus', '尚未设置 QQ 空间专栏独立密码。');
        } else if (data.state === 'set') {
          qzoneNode('qzoneVerify').hidden = false;
          qzoneMessage('qzoneAuthStatus', '请输入 QQ 空间专栏独立密码。');
        } else if (data.state === 'locked') {
          qzoneNode('qzoneForgot').hidden = false;
          qzoneNode('qzoneAuthStateMessage').hidden = false;
          qzoneNode('qzoneAuthStateMessage').textContent = '专栏密码验证已锁定，剩余 ' + Math.max(0, Number(data.lockedSeconds) || 0) + ' 秒。';
          qzoneMessage('qzoneAuthStatus', '专栏已锁定；可在服务端策略允许时尝试忘记密码重设。', true);
        } else if (data.state === 'untrusted') {
          qzoneNode('qzoneForgot').hidden = false;
          qzoneNode('qzoneAuthStateMessage').hidden = false;
          qzoneNode('qzoneAuthStateMessage').textContent = '专栏密码状态不可信，已按关闭策略禁止进入；请通过服务端验证的重设流程处理。';
          qzoneMessage('qzoneAuthStatus', '密码状态不可信，未开放登录或设置入口。', true);
        } else {
          qzoneNode('qzoneAuthStateMessage').hidden = false;
          qzoneNode('qzoneAuthStateMessage').textContent = '服务端返回无法识别的密码状态，已按关闭策略禁止进入。';
          qzoneMessage('qzoneAuthStatus', '无法识别专栏认证状态：' + String(data.state), true);
        }
      }
    } catch (error) {
      qzoneVerified = false;
      qzoneRenderAuth();
      if (qzonePasswordConfigured) qzoneNode('qzoneVerify').hidden = false;
      qzoneMessage('qzoneAuthStatus', 'QQ 空间认证接口未连接/读取失败：' + error.message, true);
    }
  }
  async function qzoneAuthSubmit(action, inputId, messageId) {
    const input = qzoneNode(inputId);
    const password = input.value;
    if (!password) { qzoneMessage(messageId, '请输入专栏密码。', true); return; }
    qzoneMessage(messageId, '正在等待服务端回执…');
    try {
      const result = await qzoneRequest('/auth/' + action, 'POST', { password });
      input.value = '';
      qzoneVerified = false;
      qzoneRenderAuth();
      qzoneMessage(messageId, '服务端已接受请求，正在重新读取认证状态…');
      await qzoneCheckAuth();
      if (action === 'forgot-reset' && !qzoneVerified) qzoneMessage(messageId, '重设请求已处理；请根据服务端返回状态重新验证或设置。');
    } catch (error) {
      const reason = error.message;
      const detail = reason === 'agent-not-paused' ? '服务端确认 QQAgent 尚未暂停，拒绝重设。'
        : reason === 'locked' ? '密码验证已锁定，请稍后再试。'
          : reason === 'untrusted' || reason === 'state-untrusted' ? '密码状态不可信，服务端拒绝该操作。'
            : reason === 'wrong-password' ? '专栏密码错误。'
              : '操作失败：' + reason;
      qzoneMessage(messageId, detail, true);
    }
  }
  // Mount and enter share a section. Reuse its controls and dirty bindings; a new DOM tree builds its own.
  const qzoneInputRoots = new WeakSet();
  function qzoneBuildInputs() {
    const permissions = qzoneNode('qzonePermissions');
    if (qzoneInputRoots.has(permissions)) return;
    const quotas = qzoneNode('qzoneQuotas');
    const resets = qzoneNode('qzoneQuotaReset');
    for (const [key, label] of qzoneToolNames) {
      const wrapper = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox'; input.dataset.qzoneTool = key;
      input.id = 'qzoneTool' + key.replace(/(^|_)([a-z])/g, (_, __, letter) => letter.toUpperCase());
      wrapper.textContent = label + ' ';
      wrapper.appendChild(input);
      permissions.appendChild(wrapper);
    }
    for (const [key, label] of qzoneQuotaNames) {
      const wrapper = document.createElement('label');
      wrapper.textContent = label + '上限 ';
      const input = document.createElement('input');
      input.type = 'number'; input.min = '0'; input.max = '99'; input.value = '0'; input.dataset.qzoneQuota = key;
      input.id = 'qzoneQuota' + key[0].toUpperCase() + key.slice(1);
      input.style.width = '76px'; wrapper.appendChild(input); quotas.appendChild(wrapper);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'small';
      button.textContent = '重置' + label + '额度';
      button.disabled = true;
      button.dataset.qzoneResetKind = key;
      button.addEventListener('click', () => qzoneAction('/quota/reset', 'POST', { kind: key }, '单项额度重置'));
      resets.appendChild(button);
    }
    const editable = ['qzoneEnabled', 'qzoneReadAllowed', 'qzoneWriteAllowed', 'qzoneInterval', 'qzoneStart', 'qzoneEnd'].map(qzoneNode)
      .concat([...document.querySelectorAll('[data-qzone-tool]')], [...document.querySelectorAll('[data-qzone-quota]')]);
    for (const input of editable) {
      const markDirty = () => { qzoneDirtyFields.add(input.id); qzoneDraftDirty = true; qzoneDraftVersion++; };
      input.addEventListener('input', markDirty);
      input.addEventListener('change', markDirty);
    }
    qzoneUpdateManagementButtons();
    qzoneInputRoots.add(permissions);
  }
  async function qzoneLoadDispatchStatus() {
    const node = qzoneNode('qzoneDispatchStatus');
    const requestId = ++qzoneStatusRequestId;
    qzoneStatusValid = false; qzoneUpdateManagementButtons();
    try {
      const data = await qzoneRequest('/status');
      if (requestId !== qzoneStatusRequestId) return;
      if (!qzoneValidStatus(data)) throw new Error('状态字段缺失或无效');
      qzoneStatusValid = true; qzoneUpdateManagementButtons();
      qzoneClearPluginState();
      // 状态读到了，这里**保持静默**。这一页的职责是配置、额度与审计；空间工具本身在 QQ 会话里
      // 由模型通过 MCP 工具调用，控制台从来没有、也不需要派发入口。
      //
      // 以前这里常驻一行「空间工具/调度尚未接入，当前不可执行真实操作」的红字，读起来像"功能没
      // 做完"，反而让人以为整个专栏是个空壳。那句话删掉了；容器留着，只在真出错时显示。
      if (node !== null) { node.textContent = ''; node.hidden = true; }
    } catch (error) {
      if (requestId !== qzoneStatusRequestId) return;
      qzoneStatusValid = false; qzoneUpdateManagementButtons();
      const pluginText = qzoneShowPluginState(error);
      if (node !== null) {
        node.textContent = pluginText === null
          ? '空间工具/调度状态读取失败，当前不可确认可执行：' + error.message
          : pluginText;
        node.hidden = false;
        node.className = 'err';
      }
    }
  }
  function qzoneReadSettings() {
    const limits = {};
    for (const input of document.querySelectorAll('[data-qzone-quota]')) {
      if (!/^\d{1,2}$/.test(input.value)) throw new Error('额度必须是 0–99 的整数。');
      const value = Number(input.value);
      if (!Number.isInteger(value) || value < 0 || value > 99) throw new Error('额度必须是 0–99 的整数。');
      limits[input.dataset.qzoneQuota] = value;
    }
    const interval = Number(qzoneNode('qzoneInterval').value);
    if (!Number.isSafeInteger(interval) || interval < 15) throw new Error('主动机会间隔不得低于 15 分钟。');
    const activeStart = qzoneTimeMinutes(qzoneNode('qzoneStart').value);
    const activeEnd = qzoneTimeMinutes(qzoneNode('qzoneEnd').value);
    if (activeStart === activeEnd) throw new Error('活动时段的开始和结束不能相同。');
    return {
      enabled: qzoneNode('qzoneEnabled').checked,
      readAllowed: qzoneNode('qzoneReadAllowed').checked,
      writeAllowed: qzoneNode('qzoneWriteAllowed').checked,
      tools: Object.fromEntries([...document.querySelectorAll('[data-qzone-tool]')].map(el => [el.dataset.qzoneTool, el.checked])),
      limits, intervalMinutes: interval,
      activeStart, activeEnd,
    };
  }
  async function qzoneLoadSettings() {
    const requestId = ++qzoneConfigRequestId;
    qzoneConfigValid = false; qzoneUpdateManagementButtons();
    qzoneMessage('qzoneConnection', '正在读取 QQ 空间配置与暂停状态…');
    try {
      const data = await qzoneRequest('/config');
      if (requestId !== qzoneConfigRequestId) return;
      if (!qzoneValidConfig(data)) throw new Error('配置字段缺失或无效');
      qzoneSettings = data;
      for (const [id, value] of [['qzoneEnabled', data.enabled], ['qzoneReadAllowed', data.readAllowed], ['qzoneWriteAllowed', data.writeAllowed]]) {
        if (!qzoneDirtyFields.has(id)) qzoneNode(id).checked = value;
      }
      for (const el of document.querySelectorAll('[data-qzone-tool]')) if (!qzoneDirtyFields.has(el.id)) el.checked = data.tools[el.dataset.qzoneTool];
      for (const el of document.querySelectorAll('[data-qzone-quota]')) if (!qzoneDirtyFields.has(el.id)) el.value = String(data.limits[el.dataset.qzoneQuota]);
      for (const [id, value] of [['qzoneInterval', String(data.intervalMinutes)], ['qzoneStart', qzoneTimeText(data.activeStart)], ['qzoneEnd', qzoneTimeText(data.activeEnd)]]) {
        if (!qzoneDirtyFields.has(id)) qzoneNode(id).value = value;
      }
      qzoneNode('qzonePauseStatus').textContent = '访问暂停：' + (data.accessPaused ? '已暂停' : '未暂停') + '；写入暂停：' + (data.writePaused ? '已暂停' : '未暂停');
      qzoneClearPluginState();
      qzoneConfigValid = true; qzoneUpdateManagementButtons();
      qzoneMessage('qzoneConnection', qzoneDraftDirty ? '配置已读取；保留未保存的修改。' : '配置已从服务端读取。');
    } catch (error) {
      if (requestId !== qzoneConfigRequestId) return;
      qzoneConfigValid = false; qzoneUpdateManagementButtons();
      qzoneNode('qzonePauseStatus').textContent = '暂停状态未知，请重新读取。';
      const pluginText = qzoneShowPluginState(error);
      qzoneMessage('qzoneConnection', '配置/状态接口未连接或读取失败：' + (pluginText === null ? error.message : pluginText), true);
    }
  }
  async function qzoneAction(path, method, body, label, messageId = 'qzoneSaveMessage') {
    if (!qzoneVerified) { qzoneMessage(messageId, '专栏会话无效，请重新验证。', true); return; }
    if (!qzoneConfigValid || !qzoneStatusValid) { qzoneMessage(messageId, '状态或配置尚未完整读取，请先重新读取。', true); return; }
    const submittedDraftVersion = qzoneDraftVersion;
    qzoneMessage(messageId, label + '请求发送中，等待服务端回执…');
    try {
      const data = await qzoneRequest(path, method, body);
      qzoneMessage(messageId, (data.message || label + '已由服务端确认。'));
      if (path === '/config' && qzoneDraftVersion === submittedDraftVersion) { qzoneDirtyFields.clear(); qzoneDraftDirty = false; }
      if (path === '/config' || path === '/pause/restore') await qzoneLoadSettings();
    } catch (error) {
      const pluginText = qzoneShowPluginState(error);
      qzoneMessage(messageId, label + '失败：' + (pluginText === null ? error.message : pluginText), true);
    }
  }
  // 审计：**一张表 + 类型列**。后端给每条记录带 `kind`（intent = 读/写意图，settle = 写结算）；
  // 缺字段或出现未知值时如实标成「未知」，不猜也不隐藏 —— 猜错类型比显示「未知」更容易误导人。
  function qzoneAuditKindText(kind) {
    if (kind === 'intent') return 'intent（意图）';
    if (kind === 'settle') return 'settle（结算）';
    return '未知';
  }
  function qzoneAuditCell(row, text) {
    const cell = document.createElement('td');
    cell.textContent = (text === undefined || text === null || text === '') ? '—' : String(text);
    row.appendChild(cell);
    return cell;
  }
  async function qzoneRefreshAudit() {
    if (!qzoneVerified) return;
    qzoneMessage('qzoneAuditStatus', '正在读取空间审计…');
    try {
      const data = await qzoneRequest('/audit');
      const entries = Array.isArray(data.records) ? data.records : [];
      const box = qzoneNode('qzoneAudit'); box.textContent = '';
      if (!entries.length) {
        box.textContent = '服务端返回：暂无审计记录。';
      } else {
        const table = document.createElement('table');
        const head = document.createElement('tr');
        for (const title of ['类型', '时间', '来源', '动作', '目标', '结果', '原因', '内容']) {
          const th = document.createElement('th'); th.textContent = title; head.appendChild(th);
        }
        table.appendChild(head);
        for (const entry of entries) {
          const row = document.createElement('tr');
          // ⚠️ 两种记录是**不同词汇表**，不能拿同一组字段去套：
          //   intent（读/写意图）：source / action / target / result / reason / content
          //   settle（写结算）  ：stage / action / outcome / authorizationId —— 它没有 source/target
          // 早先按 intent 的字段硬套 settle，结果 settle 行除动作外全是「—」，
          // 结算成败（outcome）被彻底藏起来，看不出这笔写到底成没成。按 kind 取各自该显示的字段。
          const isSettle = entry.kind === 'settle';
          // 类型列放在第一列：一屏就能分清 intent（意图）与 settle（结算），不用横向滚动找。
          qzoneAuditCell(row, qzoneAuditKindText(entry.kind));
          qzoneAuditCell(row, entry.time ? new Date(entry.time).toLocaleString() : '');
          qzoneAuditCell(row, isSettle ? entry.stage : entry.source);
          qzoneAuditCell(row, entry.action);
          qzoneAuditCell(row, isSettle ? entry.authorizationId : entry.target);
          qzoneAuditCell(row, isSettle ? entry.outcome : entry.result);
          qzoneAuditCell(row, isSettle ? null : entry.reason);
          qzoneAuditCell(row, isSettle ? null : (entry.redacted ? '[已脱敏]' : entry.content));
          table.appendChild(row);
        }
        box.appendChild(table);
      }
      qzoneMessage('qzoneAuditStatus', '已读取 ' + entries.length + ' 条服务端审计记录。');
    } catch (error) {
      const pluginText = qzoneShowPluginState(error);
      qzoneMessage('qzoneAuditStatus', '审计接口未连接/读取失败：' + (pluginText === null ? error.message : pluginText), true);
    }
  }
  // ⚠ 原来的顶层立即执行绑定段（13 个 addEventListener）已**删除** ——
  //   它的等价实现是下面的 bindQzonePanel()，由 mount() 调用。
  //   保留在这里会导致「加载即绑定 + mount 再绑定」双重绑定。

  /* ── 事件绑定（原顶层 :6295-6331 的 13 个监听，移进 mount）────────────── */

  /**
   * 绑定面板上的 13 个点击监听。
   *
   * 迁移说明：原代码是**顶层立即执行**的绑定段，现在收进 mount()。
   * 12 个匿名闭包不需要改写成具名函数 —— 只要把**同一个引用**交给
   * addEventListener 和记录器，就能精确解绑（这是 Codex 明确认可的写法）。
   * 第 13 个 qzoneRefreshAudit 本来就是具名函数，直接使用。
   */
  function bindQzonePanel() {
    if (qzonePanelBound === true) return;
    // 先构造所有回调引用，再一次性交给 bindRecorded。
    var onSetupSubmit    = function () { qzoneAuthSubmit('setup', 'qzoneSetupPassword', 'qzoneSetupMessage'); };
    var onVerifySubmit   = function () { qzoneAuthSubmit('verify', 'qzoneVerifyPassword', 'qzoneVerifyMessage'); };
    var onForgotOpen     = function () {
      qzoneNode('qzoneVerify').hidden = true;
      qzoneNode('qzoneForgot').hidden = false;
    };
    var onForgotCancel   = function () {
      qzoneNode('qzoneForgot').hidden = true;
      qzoneNode('qzoneVerify').hidden = false;
    };
    var onForgotSubmit   = function () { qzoneAuthSubmit('forgot-reset', 'qzoneForgotPassword', 'qzoneForgotMessage'); };
    var onReload         = async function () {
      if (!qzoneVerified) return;
      qzoneClearPluginState();
      await qzoneLoadDispatchStatus();
      if (qzoneVerified) await qzoneLoadSettings();
    };
    var onRetryRead      = async function () {
      if (!qzoneVerified) return;
      qzoneClearPluginState();
      await qzoneLoadDispatchStatus();
      if (qzoneVerified) await qzoneLoadSettings();
      if (qzoneVerified) await qzoneRefreshAudit();
    };
    var onLogout         = async function () {
      try {
        await qzoneRequest('/auth/logout', 'POST', {});
        qzoneVerified = false; qzoneRenderAuth();
        qzoneMessage('qzoneAuthStatus', '已退出 QQ 空间专栏。');
        await qzoneCheckAuth();
      } catch (error) { qzoneMessage('qzoneSessionMessage', '退出失败：' + error.message, true); }
    };
    var onSave           = function () {
      try { qzoneAction('/config', 'PATCH', qzoneReadSettings(), '配置保存', 'qzoneSaveMessage'); }
      catch (error) { qzoneMessage('qzoneSaveMessage', error.message, true); }
    };
    var onRecoverRead    = function () { qzoneAction('/pause/restore', 'POST', { layer: 'access' }); };
    var onRecoverWrite   = function () { qzoneAction('/pause/restore', 'POST', { layer: 'write' }); };
    var onRecoverAll     = function () { qzoneAction('/pause/restore', 'POST', { layer: 'both' }); };

    qzoneBoundRecords = bindRecorded([
      [qzoneNode('qzoneSetupSubmit'),    'click', onSetupSubmit],
      [qzoneNode('qzoneVerifySubmit'),   'click', onVerifySubmit],
      [qzoneNode('qzoneForgotOpen'),     'click', onForgotOpen],
      [qzoneNode('qzoneForgotCancel'),   'click', onForgotCancel],
      [qzoneNode('qzoneForgotSubmit'),   'click', onForgotSubmit],
      [qzoneNode('qzoneReload'),         'click', onReload],
      [qzoneNode('qzoneRetryRead'),      'click', onRetryRead],
      [qzoneNode('qzoneLogout'),         'click', onLogout],
      [qzoneNode('qzoneSave'),           'click', onSave],
      [qzoneNode('qzoneRecoverRead'),    'click', onRecoverRead],
      [qzoneNode('qzoneRecoverWrite'),   'click', onRecoverWrite],
      [qzoneNode('qzoneRecoverAll'),     'click', onRecoverAll],
      [qzoneNode('qzoneAuditRefresh'),   'click', qzoneRefreshAudit],   // 本来就具名
    ]);
    qzonePanelBound = true;
  }

  var qzonePanelBound = false;

  /** 摘掉全部监听并复位标记。幂等。 */
  function unbindQzonePanel() {
    unbindRecorded(qzoneBoundRecords);
    qzoneBoundRecords = [];
    qzonePanelBound = false;
  }

  /* ── 面板对外契约 ────────────────────────────────────────────────────── */

  var CONSOLE_COLUMN = Object.freeze({
    id: 'qzone',
    title: 'QQ 空间专栏',
    note: '独立受控',
    icon: '◎',
    subtitle: 'QQ 空间，独立受控。',
    description: '独立密码会话、空间权限、额度与审计。',
    sectionId: 'section-qzone'
  });

  function createConsolePanel(deps) {
    var source = (deps !== null && typeof deps === 'object') ? deps : {};
    if (source.shell === null || typeof source.shell !== 'object') {
      throw new TypeError('qzone 面板：缺少 shell（window.qqbConsoleShell）');
    }
    shell = source.shell;
    return {
      column: CONSOLE_COLUMN,
      /** 切到本专栏：拉一次认证状态（原 :4799 的 if (page === 'qzone') 钩子）。 */
      enter: function () {
        qzoneToolNames.length;   // 保持常量被引用，避免打包器误删（无副作用）
        qzoneBuildInputs();
        qzoneCheckAuth();
      },
      /** 离开本专栏：本面板无定时器，只做状态复位。 */
      leave: function () {
        // QQ 空间面板没有轮询/定时器，故无需停表；这里保留钩子以备将来。
      },
      /** 可选：mount 失败或卸载时由基础调用，撤销本次绑定。 */
      dispose: function () {
        try { unbindQzonePanel(); } catch (e) { /* 幂等清理，忽略 */ }
      },
      hasUnsaved: function () { return qzoneDraftDirty === true; }
    };
  }

  /* ── 注册到基础外壳 ──────────────────────────────────────────────────── */
  if (typeof window === 'object'
      && window.qqbConsoleShell
      && typeof window.qqbConsoleShell.registerPage === 'function') {
    var panel = createConsolePanel({ shell: window.qqbConsoleShell });
    window.qqbConsoleShell.registerPage(CONSOLE_COLUMN.id, {
      getView: function () {
        return {
          title: CONSOLE_COLUMN.title,
          subtitle: CONSOLE_COLUMN.subtitle,
          description: CONSOLE_COLUMN.description,
        };
      },
      mount: function () {
        try {
          qzoneBuildInputs();
          bindQzonePanel();
        } catch (error) {
          try { unbindQzonePanel(); } catch (e) { /* 不掩盖原始错误 */ }
          throw error;
        }
      },
      enter: function () { panel.enter(); },
      leave: function () { panel.leave(); },
      dispose: function () { panel.dispose(); },
      // ⚠ 等价迁移：**不注册 beforeLeave**。
      //   现有行为是「改了配置未保存切走 => 静默丢失」，本轮保持不变。
      //   这是已知缺陷，建议作为独立改进项。
    });
  }

  if (typeof window === 'object') {
    window.qqbQzonePanel = Object.freeze({
      create: createConsolePanel,
      COLUMN: CONSOLE_COLUMN,
    });
  }
})();
