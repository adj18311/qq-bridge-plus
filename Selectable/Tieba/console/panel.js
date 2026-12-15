/*
 * 贴吧控制台面板（模块自带前端）—— 由基础控制台在「本模块已接入且已就绪」时按需加载。
 *
 * 加载契约（基础控制台只认这几个全局，不认识「贴吧」）：
 *   window.qqbConsoleShell.registerPage(page, { getView, mount, enter })
 *     page    专栏 id，必须与基础下发的 /api/modules 里的专栏描述一致
 *     getView 返回本专栏的 { 标题, 副标题, 描述 } 三元组（页头文案）
 *     mount   模块脚本真正执行时调用一次：绑定事件（幂等）
 *     enter   用户切到本专栏时调用：读一次配置；离开不轮询、不预设定时器
 *   以及基础控制台既有的 api() / esc() / showConsoleToast()。
 *
 * 未接入本模块时：基础控制台拿不到 /api/modules 里的专栏描述，本文件不会被请求，
 * 页面里也就没有本面板的任何元素、事件与网络请求。
 *
 * 职责边界（重要）：
 *   · 本面板**只读写配置**（socialV2.tools.tiebaList / tiebaRead / patrol）。
 *   · 它**不发起**任何贴吧抓取：不调 /api/socialV2/tieba/bar 或 /thread，不读 cookie。
 *   · 贴吧的读行为发生在 AI 真的调用工具时，由模块路由处理；控制台只负责开关。
 */
(function () {
  'use strict';

  /** 三个开关在 socialV2.tools 里的键名（与模块 isToolEnabled / v2ToolEnabled 读的是同一份）。 */
  var FLAGS = ['tiebaList', 'tiebaRead', 'patrol'];

  /** 开关 → 面板元素 id。 */
  var IDS = {
    tiebaList: 'tiebaToolList',
    tiebaRead: 'tiebaToolRead',
    patrol: 'tiebaToolPatrol'
  };

  function tid(flag) { return IDS[flag]; }

  function tiebaMsg(text, kind) {
    var el = document.getElementById('tiebaConfigMsg');
    if (!el) return;
    el.textContent = text;
    el.className = 'meta' + (kind ? ' ' + kind : '');
  }

  function readFlag(cfg, flag) {
    var tools = (cfg && cfg.tools) || {};
    return tools[flag] !== false;
  }

  /** 只渲染本模块关心的字段；不渲染 cookie、不渲染任何抓取结果。 */
  function renderTiebaStatus(cfg) {
    var box = document.getElementById('tiebaStatusTable');
    if (!box) return;
    var c = cfg || {};
    var tools = c.tools || {};
    var patrol = c.patrol || {};
    var rows = [];
    for (var i = 0; i < FLAGS.length; i++) {
      var flag = FLAGS[i];
      var on = readFlag(c, flag);
      rows.push('<tr><td>' + esc(flag) + '</td><td>' + (on ? '已启用' : '<b>已关闭</b>') + '</td></tr>');
    }
    var html = '<table><tr><th>开关</th><th>当前值</th></tr>' + rows.join('') + '</table>';
    html += '<table><tr><th>巡逻参数</th><th>当前值</th></tr>'
      + '<tr><td>每日自主访问上限</td><td>' + esc(String(patrol.dailyVisitCap == null ? '默认（6）' : patrol.dailyVisitCap)) + '</td></tr>'
      + '<tr><td>单次读帖最多页数</td><td>' + esc(String(patrol.maxPagesPerThread == null ? '默认（2）' : patrol.maxPagesPerThread)) + '</td></tr>'
      + '<tr><td>静默时段</td><td>' + esc(javaScriptSafeHours(patrol.quietHours)) + '</td></tr>'
      + '</table>';
    box.innerHTML = html;
  }

  /** quietHours 是 [起, 止) 的两元数组；缺省按 [1, 8]。只做展示，不改语义。 */
  function javaScriptSafeHours(raw) {
    if (!Array.isArray(raw) || raw.length < 2) return '默认（01:00–08:00）';
    var a = Number(raw[0]);
    var b = Number(raw[1]);
    if (!isFinite(a) || !isFinite(b)) return '默认（01:00–08:00）';
    return pad2(a) + ':00–' + pad2(b) + ':00';
  }
  function pad2(n) {
    n = Math.max(0, Math.min(23, Math.round(n)));
    return (n < 10 ? '0' : '') + n;
  }

  var tiebaCfgCache = null;

  async function loadTiebaConfig() {
    try {
      var r = await api('/api/socialV2/config');
      var c = (r && r.config) || {};
      tiebaCfgCache = c;
      for (var i = 0; i < FLAGS.length; i++) {
        var el = document.getElementById(tid(FLAGS[i]));
        if (el) el.checked = readFlag(c, FLAGS[i]);
      }
      renderTiebaStatus(c);
      tiebaMsg('');
    } catch (error) {
      tiebaMsg('❌ 读取配置失败：' + (error && error.message ? error.message : '未知错误'), 'err');
      var box = document.getElementById('tiebaStatusTable');
      if (box) box.textContent = '读取失败';
    }
  }

  async function saveTiebaConfig() {
    if (!tiebaCfgCache) {
      tiebaMsg('❌ 尚未读到当前配置，请先点「重新读取」', 'err');
      return;
    }
    // 宿主会合并 tools 子对象。只提交本面板管理的开关，避免覆盖其他页的更新，
    // 也不要回传只允许本机配置的字段（例如 voice.ffmpegPath）。
    var body = { tools: {} };
    for (var i = 0; i < FLAGS.length; i++) {
      var flag = FLAGS[i];
      var el = document.getElementById(tid(flag));
      if (el) body.tools[flag] = el.checked;
    }
    try {
      var r = await api('/api/socialV2/config', 'POST', body);
      if (r && r.ok === true) {
        tiebaMsg('✅ 已保存（立即生效；工具 schema 从 DSH 消失需重启 DSH）', 'ok');
        if (typeof showConsoleToast === 'function') showConsoleToast('贴吧开关已保存');
        await loadTiebaConfig();
      } else {
        tiebaMsg('❌ ' + String((r && (r.error || r.code)) || '保存失败'), 'err');
      }
    } catch (error) {
      tiebaMsg('❌ ' + (error && error.message ? error.message : '保存失败'), 'err');
    }
  }

  var tiebaBound = false;
  function bindTiebaPanel() {
    if (tiebaBound) return;   // 幂等：多次 mount 不重复绑事件
    tiebaBound = true;
    var save = document.getElementById('tiebaConfigSave');
    if (save) save.addEventListener('click', saveTiebaConfig);
    var reload = document.getElementById('tiebaConfigReload');
    if (reload) reload.addEventListener('click', async function () {
      await loadTiebaConfig();
      tiebaMsg('已重新读取服务端配置', '');
    });
  }

  // 面板挂载 + 进入本专栏时才绑事件、拉配置（离开不轮询）。
  // 没有注册专栏就没有这个钩子，也就没有元素、事件与请求。
  if (window.qqbConsoleShell && typeof window.qqbConsoleShell.registerPage === 'function') {
    window.qqbConsoleShell.registerPage('tieba', {
      // 页头文案由模块自己给（基础控制台不认识「贴吧」）。
      getView: function () {
        return {
          title: '贴吧',
          subtitle: '只读地看一眼，不发言。',
          description: '只提供两个只读工具与一个自主巡逻开关；不发帖、不回帖、不登录。本面板只改开关，不发起任何抓取。'
        };
      },
      mount: bindTiebaPanel,
      enter: loadTiebaConfig
    });
  }
})();
