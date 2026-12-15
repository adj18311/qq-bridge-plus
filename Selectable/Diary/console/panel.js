/*
 * 鱼缸日记控制台面板（模块自带前端）—— 由基础控制台在「本模块已接入且已就绪」时按需加载。
 *
 * 加载契约（基础控制台只认这几个全局，不认识日记）：
 *   window.qqbConsoleShell.registerPage(page, { getView, mount, enter })
 *     page    专栏 id，必须与基础下发的 /api/modules 里的专栏描述一致
 *     getView 返回本专栏的 { 标题, 副标题, 描述 } 三元组（页头文案）
 *     mount   模块脚本真正执行时调用一次：插入 section、绑定事件（幂等）
 *     enter   用户切到本专栏时调用：拉元数据；离开不轮询、不预设定时器
 *   以及基础控制台既有的 api() / esc() / showConsoleToast()。
 *
 * 未接入本模块时：基础控制台拿不到 /api/modules 里的专栏描述，本文件不会被请求，
 * 页面里也就没有本面板的任何元素、事件与网络请求。
 *
 * 隐私红线（任务卡 §8）：本面板只渲染 status/backups/audit 里的白名单字段；
 * 前端不做任何「取正文」的请求，也不缓存任何日记内容。
 */
(function () {
  'use strict';

  let diaryConfigCache = null;
  function diaryFmtBytes(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return '—';
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
    return (v / (1024 * 1024)).toFixed(2) + ' MB';
  }
  function diaryFmtTime(ms) {
    const v = Number(ms);
    if (!Number.isFinite(v) || v <= 0) return '—';
    try { return new Date(v).toLocaleString('zh-CN', { hour12: false }); } catch (error) { return '—'; }
  }
  function diaryMsg(id, text, kind) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'meta' + (kind ? ' ' + kind : '');
  }
  function diaryWhichLabel(which) {
    return which === 'privy' ? '私密日记' : '笔记本';
  }
  function renderDiaryStatusTable(files) {
    const box = document.getElementById('diaryStatusTable');
    if (!box) return;
    let html = '<table><tr><th>文件</th><th>是否存在</th><th>字节数</th><th>行数</th><th>今日已写</th><th>剩余</th><th>备份</th><th>最后修改</th><th>sha256</th></tr>';
    for (const which of ['notebook', 'privy']) {
      const f = files && files[which];
      if (!f) { html += `<tr><td>${esc(diaryWhichLabel(which))}</td><td colspan="8" class="meta">读取失败</td></tr>`; continue; }
      const used = Number(f.usedToday ?? 0);
      const cap = Number(f.dailyWrites ?? 0);
      const left = Number(f.remaining ?? 0);
      const sha = typeof f.sha256 === 'string' ? f.sha256 : '';
      html += '<tr>'
        + `<td>${esc(diaryWhichLabel(which))}</td>`
        + `<td>${f.exists ? '有' : '空'}</td>`
        + `<td>${esc(diaryFmtBytes(f.bytes))}</td>`
        + `<td>${esc(String(f.lineCount ?? 0))}</td>`
        + `<td>${esc(used + ' / ' + cap)}${f.usageCorrupt ? ' <span class="pill r">计数损坏</span>' : ''}</td>`
        + `<td>${esc(String(left))}</td>`
        + `<td>${esc(String(f.backupCount ?? 0) + ' / ' + String(f.backupKeep ?? 0))}</td>`
        + `<td>${esc(diaryFmtTime(f.mtimeMs))}</td>`
        + `<td><code title="${esc(sha)}">${esc(sha ? sha.slice(0, 12) : '—')}</code></td>`
        + '</tr>';
    }
    html += '</table>';
    box.innerHTML = html;
  }
  function renderDiaryStatus(res) {
    const files = res && res.files ? res.files : {};
    const notebook = files.notebook || {};
    const privy = files.privy || {};
    const nb = document.getElementById('diaryNotebookBytes');
    const nh = document.getElementById('diaryNotebookHint');
    if (nb) nb.textContent = diaryFmtBytes(notebook.bytes);
    if (nh) nh.textContent = `${notebook.lineCount ?? 0} 行 ｜ 今日 ${notebook.usedToday ?? 0}/${notebook.dailyWrites ?? 0} ｜ 备份 ${notebook.backupCount ?? 0} 份`;
    const pb = document.getElementById('diaryPrivyBytes');
    const ph = document.getElementById('diaryPrivyHint');
    if (pb) pb.textContent = diaryFmtBytes(privy.bytes);
    if (ph) ph.textContent = `${privy.lineCount ?? 0} 行 ｜ 今日 ${privy.usedToday ?? 0}/${privy.dailyWrites ?? 0} ｜ 备份 ${privy.backupCount ?? 0} 份`;
    renderDiaryStatusTable(files);
  }
  function applyDiaryConfigForm(res) {
    diaryConfigCache = res;
    const enabled = document.getElementById('diaryEnabled');
    if (enabled) enabled.checked = res.enabled !== false;
    const tools = res.tools || {};
    const map = { read: 'diaryToolRead', write: 'diaryToolWrite', edit: 'diaryToolEdit', delete: 'diaryToolDelete' };
    for (const [name, id] of Object.entries(map)) {
      const el = document.getElementById(id);
      if (el) el.checked = tools[name] !== false;
    }
    const limits = res.limits || {};
    const fields = { diaryMaxFileBytes: 'maxFileBytes', diaryMaxPayloadBytes: 'maxPayloadBytes', diaryDailyWrites: 'dailyWrites', diaryBackupKeep: 'backupKeep' };
    for (const [id, key] of Object.entries(fields)) {
      const el = document.getElementById(id);
      if (el && Number.isFinite(Number(limits[key]))) el.value = String(Number(limits[key]));
    }
    // 单次写入上限的「配置值 vs 实际生效值」：桥接 HTTP 请求体有硬上限，配得更大只会在
    // 读 body 阶段先 413。输入框显示的是**实际生效值**，提示行负责说清文件里原本写的是什么，
    // 这样用户既不会以为「我配的 5MB 生效了」，也不会以为「我的设置被偷偷改了」。
    const eff = res.effectiveLimits || null;
    const hint = document.getElementById('diaryPayloadHint');
    if (hint && eff && Number.isFinite(Number(eff.httpMaxBodyBytes))) {
      const httpMax = Number(eff.httpMaxBodyBytes);
      const configured = Number(eff.configuredMaxPayloadBytes);
      if (eff.capped && Number.isFinite(configured)) {
        hint.textContent = `配置文件里写的是 ${configured} 字节，超过桥接 HTTP 请求体硬上限 ${httpMax} 字节，实际按 ${httpMax} 生效；点「保存设置」会把配置改成实际生效值`;
        hint.className = 'meta err';
      } else {
        // P3-10：这个上限卡的是**整个 JSON body**，不是正文长度。外壳（key/which/text 的 JSON 结构）
        // 自己占几十字节，所以正文可写量必然略小于声明值。这里只说「约」，不写死 999953 之类的
        // 精确数字：外壳长度随 key/which 取值变化，写死就会变成新的假承诺。
        hint.textContent = `默认 ${httpMax} 字节（= 桥接 HTTP 请求体硬上限，包含 JSON 外壳在内的整个请求体）；正文实际可用约 ${Math.max(0, httpMax - 50)} 字节，具体少几十字节，不是精确契约值。配得更大不会生效`;
        hint.className = 'meta';
      }
    }
    if (res.configNotice) diaryMsg('diaryConfigMsg', '⚠️ ' + String(res.configNotice), 'err');
    const pathEl = document.getElementById('diaryConfigPath');
    if (pathEl && res.configPath) pathEl.textContent = String(res.configPath);
    if (res.configCorrupt) diaryMsg('diaryConfigMsg', '⚠️ 配置文件损坏，当前按默认值运行：' + String(res.configError || ''), 'err');
  }
  async function refreshDiaryStatus() {
    try {
      const res = await api('/api/diary/status');
      if (!res || res.ok !== true) throw new Error((res && (res.error || res.code)) || 'status 失败');
      applyDiaryConfigForm(res);
      renderDiaryStatus(res);
      return res;
    } catch (error) {
      const box = document.getElementById('diaryStatusTable');
      if (box) box.innerHTML = `<span class="meta err">读取失败：${esc(error?.message || '未知错误')}</span>`;
      return null;
    }
  }
  function renderDiaryBackups(res) {
    const box = document.getElementById('diaryBackupsTable');
    if (!box) return;
    const groups = res && res.backups && !Array.isArray(res.backups)
      ? res.backups
      : (res && Array.isArray(res.backups) ? { [res.which || 'notebook']: res.backups } : {});
    const rows = [];
    for (const which of ['notebook', 'privy']) {
      for (const item of (groups[which] || [])) rows.push({ which, item });
    }
    rows.sort((a, b) => Number(b.item.at ?? 0) - Number(a.item.at ?? 0));
    if (rows.length === 0) { box.innerHTML = '<span class="meta">（没有备份）</span>'; return; }
    let html = '<table><tr><th>文件</th><th>时间</th><th>大小</th><th>类型</th><th>备份 id</th><th>操作</th></tr>';
    for (const { which, item } of rows) {
      const id = String(item.id ?? '');
      html += '<tr>'
        + `<td>${esc(diaryWhichLabel(which))}</td>`
        + `<td>${esc(diaryFmtTime(item.at))}</td>`
        + `<td>${esc(diaryFmtBytes(item.bytes))}</td>`
        + `<td>${esc(String(item.kind ?? '—'))}</td>`
        + `<td><code>${esc(id)}</code></td>`
        + `<td><button class="small" data-diary-restore="${esc(id)}" data-diary-which="${esc(which)}">恢复</button></td>`
        + '</tr>';
    }
    html += '</table>';
    box.innerHTML = html;
    box.querySelectorAll('[data-diary-restore]').forEach((button) => {
      button.addEventListener('click', () => restoreDiaryBackup(button.dataset.diaryWhich, button.dataset.diaryRestore));
    });
  }
  async function refreshDiaryBackups() {
    try {
      const res = await api('/api/diary/backups');
      if (!res || res.ok !== true) throw new Error((res && (res.error || res.code)) || '读取失败');
      renderDiaryBackups(res);
      diaryMsg('diaryBackupMsg', `✅ 已同步于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, 'ok');
    } catch (error) {
      const box = document.getElementById('diaryBackupsTable');
      if (box) box.innerHTML = `<span class="meta err">读取失败：${esc(error?.message || '未知错误')}</span>`;
      diaryMsg('diaryBackupMsg', '❌ ' + (error?.message || '读取失败'), 'err');
    }
  }
  async function restoreDiaryBackup(which, backupId) {
    if (!confirm(`确定把 ${diaryWhichLabel(which)} 恢复到备份 ${backupId}？\n\n这会算一次写入（占用今日额度），恢复前会先备份当前版本（当前是空的话没有内容可备份），所以通常还能再恢复回来。`)) return;
    try {
      const res = await api('/api/diary/restore', 'POST', { which, backupId });
      if (res && res.ok === true) {
        diaryMsg('diaryBackupMsg', `✅ 已恢复：${res.lineCount ?? 0} 行 / ${diaryFmtBytes(res.bytes)}（占用一次写入额度）`, 'ok');
        showConsoleToast('日记已从备份恢复');
      } else {
        diaryMsg('diaryBackupMsg', '❌ ' + String((res && (res.error || res.code)) || '恢复失败'), 'err');
      }
    } catch (error) {
      diaryMsg('diaryBackupMsg', '❌ ' + (error?.message || '恢复失败'), 'err');
    }
    await refreshDiaryStatus();
    await refreshDiaryBackups();
    await refreshDiaryAudit();
  }
  async function refreshDiaryAudit() {
    const limitEl = document.getElementById('diaryAuditLimit');
    const limit = Number(limitEl ? limitEl.value : 50) || 50;
    const box = document.getElementById('diaryAuditTable');
    try {
      const res = await api('/api/diary/audit?limit=' + encodeURIComponent(String(limit)));
      if (!res || res.ok !== true) throw new Error((res && (res.error || res.code)) || '读取失败');
      const entries = Array.isArray(res.entries) ? res.entries : [];
      if (entries.length === 0) { if (box) box.innerHTML = '<span class="meta">（暂无审计）</span>'; diaryMsg('diaryAuditMsg', '', ''); return; }
      let html = '<table><tr><th>时间</th><th>文件</th><th>操作</th><th>结果</th><th>字节数</th><th>sha256</th><th>备份 id</th></tr>';
      for (const e of entries) {
        const sha = typeof e.sha256 === 'string' ? e.sha256 : '';
        html += '<tr>'
          + `<td>${esc(diaryFmtTime(e.at))}</td>`
          + `<td>${esc(e.file === 'both' ? '两个文件' : diaryWhichLabel(e.file))}</td>`
          + `<td>${esc(String(e.op ?? '—'))}${e.mode ? '（' + esc(String(e.mode)) + '）' : ''}</td>`
          + `<td>${e.ok ? '<span class="pill ok">成功</span>' : '<span class="pill r">失败</span>'}</td>`
          + `<td>${e.bytes === null || e.bytes === undefined ? '—' : esc(diaryFmtBytes(e.bytes))}</td>`
          + `<td><code title="${esc(sha)}">${esc(sha ? sha.slice(0, 12) : '—')}</code></td>`
          + `<td><code>${esc(e.backup ? String(e.backup) : '—')}</code></td>`
          + '</tr>';
      }
      html += '</table>';
      if (box) box.innerHTML = html;
      diaryMsg('diaryAuditMsg', `共 ${entries.length} 条`, '');
    } catch (error) {
      if (box) box.innerHTML = `<span class="meta err">读取失败：${esc(error?.message || '未知错误')}</span>`;
    }
  }
  async function saveDiaryConfig() {
    const readNum = (id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const v = Number(el.value);
      return Number.isFinite(v) ? Math.trunc(v) : null;
    };
    const body = {
      enabled: !!(document.getElementById('diaryEnabled') || {}).checked,
      tools: {
        read: !!(document.getElementById('diaryToolRead') || {}).checked,
        write: !!(document.getElementById('diaryToolWrite') || {}).checked,
        edit: !!(document.getElementById('diaryToolEdit') || {}).checked,
        delete: !!(document.getElementById('diaryToolDelete') || {}).checked
      },
      limits: {
        maxFileBytes: readNum('diaryMaxFileBytes'),
        maxPayloadBytes: readNum('diaryMaxPayloadBytes'),
        dailyWrites: readNum('diaryDailyWrites'),
        backupKeep: readNum('diaryBackupKeep')
      }
    };
    for (const [key, value] of Object.entries(body.limits)) {
      if (value === null) { delete body.limits[key]; }
    }
    try {
      const res = await api('/api/diary/config', 'POST', body);
      if (res && res.ok === true) {
        applyDiaryConfigForm(res);
        diaryMsg('diaryConfigMsg', '✅ 已保存并立即生效（无需重启桥接）', 'ok');
        showConsoleToast('日记设置已保存');
        await refreshDiaryStatus();
      } else {
        diaryMsg('diaryConfigMsg', '❌ ' + String((res && (res.error || res.code)) || '保存失败'), 'err');
      }
    } catch (error) {
      diaryMsg('diaryConfigMsg', '❌ ' + (error?.message || '保存失败'), 'err');
    }
  }
  function bindDiaryPanel() {
    const save = document.getElementById('diaryConfigSave');
    if (save) save.addEventListener('click', saveDiaryConfig);
    const reload = document.getElementById('diaryConfigReload');
    if (reload) reload.addEventListener('click', async () => {
      await refreshDiaryStatus();
      diaryMsg('diaryConfigMsg', '已重新读取服务端配置', '');
    });
    const backups = document.getElementById('diaryBackupsRefresh');
    if (backups) backups.addEventListener('click', () => { refreshDiaryBackups(); });
    const cleanup = document.getElementById('diaryCleanup');
    if (cleanup) cleanup.addEventListener('click', async () => {
      const keep = Number((document.getElementById('diaryBackupKeep') || {}).value) || (diaryConfigCache?.limits?.backupKeep ?? 10);
      if (!confirm(`确定清理旧备份，只保留最近 ${keep} 份？超出份数的备份会被永久删除。`)) return;
      try {
        const res = await api('/api/diary/cleanup', 'POST', { keep });
        if (res && res.ok === true) {
          diaryMsg('diaryBackupMsg', `✅ 已清理 ${res.total ?? 0} 份（每个文件保留最近 ${res.keep ?? keep} 份）`, 'ok');
          showConsoleToast('旧备份已清理');
        } else {
          diaryMsg('diaryBackupMsg', '❌ ' + String((res && (res.error || res.code)) || '清理失败'), 'err');
        }
      } catch (error) {
        diaryMsg('diaryBackupMsg', '❌ ' + (error?.message || '清理失败'), 'err');
      }
      await refreshDiaryBackups();
      await refreshDiaryAudit();
    });
    const resetUsage = document.getElementById('diaryResetUsage');
    if (resetUsage) resetUsage.addEventListener('click', async () => {
      if (!confirm('确定把今天的写入计数清零？日记内容不受影响，这次重置会记一条审计。')) return;
      try {
        const res = await api('/api/diary/reset-usage', 'POST', {});
        if (res && res.ok === true) {
          diaryMsg('diaryResetMsg', `✅ 已重置（${res.day || ''}）；日记内容未改动`, 'ok');
          showConsoleToast('今日计数已重置');
        } else {
          diaryMsg('diaryResetMsg', '❌ ' + String((res && (res.error || res.code)) || '重置失败'), 'err');
        }
      } catch (error) {
        diaryMsg('diaryResetMsg', '❌ ' + (error?.message || '重置失败'), 'err');
      }
      await refreshDiaryStatus();
      await refreshDiaryAudit();
    });
    const auditRefresh = document.getElementById('diaryAuditRefresh');
    if (auditRefresh) auditRefresh.addEventListener('click', () => { refreshDiaryAudit(); });
    const auditLimit = document.getElementById('diaryAuditLimit');
    if (auditLimit) auditLimit.addEventListener('change', () => { refreshDiaryAudit(); });
  }
  async function loadDiaryPanel() {
    await refreshDiaryStatus();
    await refreshDiaryBackups();
    await refreshDiaryAudit();
  }

  // 面板挂载 + 进入本专栏时才绑事件、拉数据（离开不轮询）。
  // 没有注册专栏就没有这个钩子，也就没有元素、事件与请求。
  window.qqbConsoleShell.registerPage('diary', {
    // 页头文案由模块自己给（基础控制台不认识「日记」）。
    getView() {
      return {
        title: '鱼缸日记',
        subtitle: '只属于你的那一页。',
        description: '日记内容只有你本人能看到：控制台只显示元数据、限额、备份与审计，绝不渲染正文。'
      };
    },
    mount: bindDiaryPanel,
    enter: loadDiaryPanel
  });
})();
