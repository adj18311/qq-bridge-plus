(function () {
  'use strict';

  var lastAudioUrl = '';
  var currentVoiceProfiles = {};

  function $(id) { return document.getElementById(id); }

  function setMsg(id, text, kind) {
    var el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'meta' + (kind ? ' ' + kind : '');
  }

  function renderUsage(usage) {
    var box = $('voiceTtsUsageTable');
    if (!box) return;
    var u = usage || {};
    var t = u.today || {};
    var all = u.total || {};
    var price = Number(u.pricePerKChar || 0);
    var fmtCost = function (v) { return '¥' + Number(v || 0).toFixed(4); };
    box.innerHTML = '<table>'
      + '<tr><th>周期</th><th>总调用</th><th>缓存命中</th><th>云端计费次</th><th>总字数</th><th>云端计费字数</th><th>预估费用（¥' + esc(price.toFixed(2)) + '/千字）</th></tr>'
      + '<tr><td>今日（' + esc(u.day || '-') + '）</td><td>' + esc(t.calls || 0) + '</td><td>' + esc(t.cachedCalls || 0) + '</td><td>' + esc(t.billedCalls || 0) + '</td><td>' + esc(t.chars || 0) + '</td><td><b>' + esc(t.billedChars || 0) + '</b></td><td><b>' + esc(fmtCost(t.estimatedCostCNY)) + '</b></td></tr>'
      + '<tr><td>累计</td><td>' + esc(all.calls || 0) + '</td><td>' + esc(all.cachedCalls || 0) + '</td><td>' + esc(all.billedCalls || 0) + '</td><td>' + esc(all.chars || 0) + '</td><td>' + esc(all.billedChars || 0) + '</td><td>' + esc(fmtCost(all.estimatedCostCNY)) + '</td></tr>'
      + '</table>';
  }

  function renderStatus(data) {
    var box = $('voiceTtsStatusTable');
    if (!box) return;
    var tts = (data && data.tts) || {};
    var trig = (data && data.trigger) || { who: 'anyone', groups: [], members: [] };
    var vol = (data && data.volcano) || {};
    var cloudBadge = tts.cloudOnline ? '<b style="color:#16a34a">在线</b>' : '<b style="color:#dc2626">未启动</b>';
    var localBadge = tts.localOnline ? '<b style="color:#16a34a">在线</b>' : '未启动';
    var trigLabel = trig.who === 'owner' ? '仅管理员私聊' : (trig.who === 'allowlist' ? '指定白名单（群 ' + (trig.groups || []).length + ' / 人 ' + (trig.members || []).length + '）' : '所有人');
    var rows = [
      ['语音总开关', data.enabled ? '<b>已开启</b>' : '已关闭'],
      ['AI 发语音工具 (qq_send_voice)', data.sendVoiceTool ? '<b>已开启</b>' : '已关闭'],
      ['AI 语音触发策略', esc(trigLabel)],
      ['当前合成路由', tts.route === 'local' ? '本地语音 (8765)' : '<b>云端语音 (8767)</b>'],
      ['本机云端转发服务 (voxd)', cloudBadge + ' （' + esc(tts.cloudUrl || '') + '）'],
      ['本地语音服务', localBadge + ' （' + esc(tts.localUrl || '') + '）'],
      ['火山引擎凭据', vol.exists ? ('AppID: <code>' + esc(vol.appId || '未填') + '</code> · Key: <code>' + esc(vol.accessKeyMasked || '未填') + '</code> · ' + esc(vol.resource || '')) : '未找到 config.toml']
    ];
    box.innerHTML = '<table><tr><th>项目</th><th>当前状态</th></tr>'
      + rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>'; }).join('')
      + '</table>';

    renderUsage(data.usage);

    if ($('voiceTtsEnabled')) $('voiceTtsEnabled').checked = !!data.enabled;
    if ($('voiceTtsSendTool')) $('voiceTtsSendTool').checked = !!data.sendVoiceTool;
    if ($('voiceTtsRoute')) $('voiceTtsRoute').value = tts.route === 'local' ? 'local' : 'cloud';
    if ($('voiceTtsCloudUrl')) $('voiceTtsCloudUrl').value = tts.cloudUrl || 'http://127.0.0.1:8767';
    if ($('voiceTtsLocalUrl')) $('voiceTtsLocalUrl').value = tts.localUrl || 'http://127.0.0.1:8765';
    if ($('voiceTtsVolume')) $('voiceTtsVolume').value = String(data.defaultVolume ?? 1);
    if ($('voiceTtsMaxPerMin')) $('voiceTtsMaxPerMin').value = String(data.maxPerMinute ?? 2);
    if ($('voiceTtsMaxPerHour')) $('voiceTtsMaxPerHour').value = String(data.maxPerHour ?? 10);
    if ($('voiceTtsPricePerK')) $('voiceTtsPricePerK').value = String(data.pricePerKChar ?? 0);

    currentVoiceProfiles = (data && data.voiceProfiles) || {};
    var sel = $('voiceTtsVoiceSelect');
    if (sel) {
      var voices = (data && data.voices) || [];
      var curVoice = String((tts && tts.voice) || '');
      var opts = '<option value="">（使用服务默认音色）</option>' + voices.map(function (v) {
        var label = v.id + (v.speaker ? (' — ' + v.speaker) : '');
        return '<option value="' + esc(v.id) + '">' + esc(label) + '</option>';
      }).join('');
      sel.innerHTML = opts;
      sel.value = curVoice;
      var activeKey = curVoice || (voices[0] ? voices[0].id : '');
      var prof = (activeKey && currentVoiceProfiles[activeKey]) || { rate: 1.0 };
      if ($('voiceTtsVoiceRate')) $('voiceTtsVoiceRate').value = String(prof.rate ?? 1.0);
    }

    if ($('voiceTriggerWho')) $('voiceTriggerWho').value = trig.who || 'anyone';
    if ($('voiceTriggerGroups')) $('voiceTriggerGroups').value = (trig.groups || []).join(', ');
    if ($('voiceTriggerMembers')) $('voiceTriggerMembers').value = (trig.members || []).join(', ');

    if ($('voiceVolcanoDir')) $('voiceVolcanoDir').value = tts.serviceDir || '';
    if ($('voiceVolcanoAppId')) $('voiceVolcanoAppId').value = vol.appId || '';
    if ($('voiceVolcanoResource')) $('voiceVolcanoResource').value = vol.resource || 'seed-icl-2.0';
    if ($('voiceVolcanoKeyHint')) {
      $('voiceVolcanoKeyHint').textContent = vol.hasAccessKey ? ('当前：' + vol.accessKeyMasked) : '未配置';
    }
    if ($('voiceTtsTestTarget') && !$('voiceTtsTestTarget').value && data.defaultTarget) {
      $('voiceTtsTestTarget').value = data.defaultTarget;
    }
  }

  async function loadVoiceStatus() {
    try {
      var r = await api('/api/voice/tts/status');
      renderStatus(r);
      setMsg('voiceTtsStartMsg', '');
    } catch (e) {
      setMsg('voiceTtsStartMsg', '读取状态失败：' + (e.message || e), 'err');
    }
  }

  async function saveVoiceConfig() {
    setMsg('voiceTtsSaveMsg', '保存中…');
    try {
      var payload = {
        enabled: !!$('voiceTtsEnabled').checked,
        sendVoiceTool: !!$('voiceTtsSendTool').checked,
        route: $('voiceTtsRoute').value,
        cloudUrl: $('voiceTtsCloudUrl').value.trim(),
        localUrl: $('voiceTtsLocalUrl').value.trim(),
        serviceDir: $('voiceVolcanoDir') ? $('voiceVolcanoDir').value.trim() : undefined,
        defaultVolume: Number($('voiceTtsVolume').value) || 1,
        maxPerMinute: Number($('voiceTtsMaxPerMin').value) || 2,
        maxPerHour: Number($('voiceTtsMaxPerHour').value) || 10,
        pricePerKChar: Math.max(0, Number($('voiceTtsPricePerK').value) || 0),
        voice: $('voiceTtsVoiceSelect') ? $('voiceTtsVoiceSelect').value : '',
        voiceRate: $('voiceTtsVoiceRate') ? (Number($('voiceTtsVoiceRate').value) || 1.0) : 1.0,
        trigger: {
          who: $('voiceTriggerWho') ? $('voiceTriggerWho').value : 'anyone',
          groups: $('voiceTriggerGroups') ? $('voiceTriggerGroups').value : '',
          members: $('voiceTriggerMembers') ? $('voiceTriggerMembers').value : ''
        }
      };
      await api('/api/voice/tts/config', 'POST', payload);
      setMsg('voiceTtsSaveMsg', '✓ 已保存并立即生效', 'ok');
      await loadVoiceStatus();
    } catch (e) {
      setMsg('voiceTtsSaveMsg', '保存失败：' + (e.message || e), 'err');
    }
  }

  async function saveVolcanoCreds(andRestart) {
    setMsg('voiceVolcanoMsg', '保存火山凭据中…');
    try {
      var payload = {
        serviceDir: $('voiceVolcanoDir').value.trim(),
        appId: $('voiceVolcanoAppId').value.trim(),
        accessKey: $('voiceVolcanoAccessKey').value.trim(),
        resource: $('voiceVolcanoResource').value.trim()
      };
      await api('/api/voice/tts/volcano', 'POST', payload);
      if ($('voiceVolcanoAccessKey')) $('voiceVolcanoAccessKey').value = '';
      if (andRestart) {
        setMsg('voiceVolcanoMsg', '✓ 凭据已保存，正在重启 8767 服务…', 'ok');
        await api('/api/voice/tts/restart', 'POST', {});
        setMsg('voiceVolcanoMsg', '✓ 凭据已保存并已触发重启 8767（约 10 秒后就绪）', 'ok');
        setTimeout(loadVoiceStatus, 8000);
      } else {
        setMsg('voiceVolcanoMsg', '✓ 凭据已写入 config.toml（点「重启云端语音」后生效）', 'ok');
        await loadVoiceStatus();
      }
    } catch (e) {
      setMsg('voiceVolcanoMsg', '保存失败：' + (e.message || e), 'err');
    }
  }

  async function resetTodayUsage() {
    setMsg('voiceTtsUsageMsg', '清零中…');
    try {
      var r = await api('/api/voice/tts/usage/reset', 'POST', {});
      renderUsage(r.usage);
      setMsg('voiceTtsUsageMsg', '✓ 今日统计已清零', 'ok');
    } catch (e) {
      setMsg('voiceTtsUsageMsg', '清零失败：' + (e.message || e), 'err');
    }
  }

  async function triggerCloudService(endpoint) {
    setMsg('voiceTtsStartMsg', endpoint.indexOf('restart') >= 0 ? '正在重启云端语音服务…' : '正在拉起云端语音服务…');
    try {
      var r = await api(endpoint, 'POST', {});
      setMsg('voiceTtsStartMsg', '✓ ' + (r.message || '操作已提交'), 'ok');
      setTimeout(loadVoiceStatus, 8000);
    } catch (e) {
      setMsg('voiceTtsStartMsg', '操作失败：' + (e.message || e), 'err');
    }
  }

  async function previewTts() {
    var text = ($('voiceTtsTestText') && $('voiceTtsTestText').value || '').trim();
    if (!text) { setMsg('voiceTtsTestMsg', '请先输入测试台词', 'err'); return; }
    setMsg('voiceTtsTestMsg', '正在合成语音…');
    try {
      var r = await api('/api/voice/tts/preview', 'POST', { text: text, route: $('voiceTtsRoute').value });
      var tok = '';
      try { tok = localStorage.getItem('consoleToken') || ''; } catch (_) {}
      var audioUrl = '/api/voice/tts/audio/' + encodeURIComponent(r.key) + '.wav?t=' + Date.now()
        + (tok ? ('&token=' + encodeURIComponent(tok)) : '');
      var player = $('voiceTtsPlayer');
      if (player) {
        player.src = audioUrl;
        player.style.display = 'block';
        player.load();
        player.play().catch(function () {});
      }
      var dur = r.durationMs || '?';
      var cached = r.cached ? '，命中缓存' : '，云端新合成';
      setMsg('voiceTtsTestMsg', '✓ 合成成功（时长 ' + dur + 'ms' + cached + '）', 'ok');
      loadVoiceStatus();
    } catch (e) {
      setMsg('voiceTtsTestMsg', '试听失败：' + (e.message || e), 'err');
    }
  }

  async function sendTestVoice() {
    var text = ($('voiceTtsTestText') && $('voiceTtsTestText').value || '').trim();
    var target = ($('voiceTtsTestTarget') && $('voiceTtsTestTarget').value || '').trim();
    if (!text) { setMsg('voiceTtsTestMsg', '请先输入测试台词', 'err'); return; }
    if (!target) { setMsg('voiceTtsTestMsg', '请填写发送目标（如 private:QQ号）', 'err'); return; }
    setMsg('voiceTtsTestMsg', '正在合成并发送到 QQ…');
    try {
      var r = await api('/api/voice/send', 'POST', {
        target: target,
        text: text,
        route: $('voiceTtsRoute').value,
        verify: true
      });
      setMsg('voiceTtsTestMsg', '✓ 已发送到 ' + target + (r.verified ? '（已回读确认落地）' : '（已发出）'), 'ok');
      loadVoiceStatus();
    } catch (e) {
      setMsg('voiceTtsTestMsg', '发送失败：' + (e.message || e), 'err');
    }
  }

  async function addCloudVoice() {
    var id = ($('voiceNewId') && $('voiceNewId').value || '').trim();
    var speaker = ($('voiceNewSpeaker') && $('voiceNewSpeaker').value || '').trim();
    if (!id || !speaker) { setMsg('voiceAddMsg', '请填写音色名和 Speaker ID', 'err'); return; }
    setMsg('voiceAddMsg', '保存中…');
    try {
      await api('/api/voice/tts/voices', 'POST', { id: id, speaker: speaker });
      if ($('voiceNewId')) $('voiceNewId').value = '';
      if ($('voiceNewSpeaker')) $('voiceNewSpeaker').value = '';
      setMsg('voiceAddMsg', '✓ 音色已添加（如 8767 正在运行，可点重启刷新音色表）', 'ok');
      await loadVoiceStatus();
    } catch (e) {
      setMsg('voiceAddMsg', '添加失败：' + (e.message || e), 'err');
    }
  }

  var mounted = false;
  function mount() {
    if (mounted) return;
    mounted = true;
    if ($('voiceTtsRefresh')) $('voiceTtsRefresh').addEventListener('click', loadVoiceStatus);
    if ($('voiceTtsSave')) $('voiceTtsSave').addEventListener('click', saveVoiceConfig);
    if ($('voiceTtsVoiceSelect')) $('voiceTtsVoiceSelect').addEventListener('change', function () {
      var v = $('voiceTtsVoiceSelect').value;
      var prof = (v && currentVoiceProfiles[v]) || { rate: 1.0 };
      if ($('voiceTtsVoiceRate')) $('voiceTtsVoiceRate').value = String(prof.rate ?? 1.0);
    });
    if ($('voiceAddVoiceBtn')) $('voiceAddVoiceBtn').addEventListener('click', addCloudVoice);
    if ($('voiceTtsStartCloud')) $('voiceTtsStartCloud').addEventListener('click', function () { triggerCloudService('/api/voice/tts/start'); });
    if ($('voiceTtsRestartCloud')) $('voiceTtsRestartCloud').addEventListener('click', function () { triggerCloudService('/api/voice/tts/restart'); });
    if ($('voiceVolcanoSave')) $('voiceVolcanoSave').addEventListener('click', function () { saveVolcanoCreds(false); });
    if ($('voiceVolcanoSaveRestart')) $('voiceVolcanoSaveRestart').addEventListener('click', function () { saveVolcanoCreds(true); });
    if ($('voiceTtsUsageReset')) $('voiceTtsUsageReset').addEventListener('click', resetTodayUsage);
    if ($('voiceTtsPreviewBtn')) $('voiceTtsPreviewBtn').addEventListener('click', previewTts);
    if ($('voiceTtsSendTestBtn')) $('voiceTtsSendTestBtn').addEventListener('click', sendTestVoice);
  }

  if (window.qqbConsoleShell && typeof window.qqbConsoleShell.registerPage === 'function') {
    window.qqbConsoleShell.registerPage('voice', {
      getView: function () {
        return {
          title: '语音',
          subtitle: '云端实时语音、火山凭据、费用统计与触发白名单。',
          description: '管理语音总开关、火山 AppID/密钥、每日合成字数与费用统计、按群/按人语音触发白名单，以及试听与实发测试。'
        };
      },
      mount: mount,
      enter: function () { loadVoiceStatus(); }
    });
  }
})();
