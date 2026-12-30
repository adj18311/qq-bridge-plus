# 语音与实时 TTS 模块（`Selectable/Voice/`）

可选模块 `id`: `voice`（默认关闭）。

## 功能一览
1. **实时文本转语音（TTS）发送**：扩展 `qq_send_voice` 与 `/api/voice/send`，支持传 `text` 实时调用本机/云端 HTTP TTS 服务（默认云端代理 `http://127.0.0.1:8767`，本地 `http://127.0.0.1:8765`）合成 WAV 语音条发送至 QQ，并复用现有频率限制、音量处理与 `get_msg` 落地回读校验。
2. **独立控制台「语音」专栏**：
   - 总开关与 AI 工具开关（`socialV2.voice.enabled` / `socialV2.tools.sendVoice`）；
   - 路由切换（云端 / 本地）、服务目录、音量与限流配置；
   - 多音色下拉切换、新增音色与按音色独立语速微调（不锁死情感，保留台词中的 `[温柔]`/`[笑]` 等语气标记）；
   - 可选的火山引擎凭据可视化编辑（`config.toml`，前端脱敏显示 AccessKey）；
   - 按群 / 按人 AI 语音触发白名单（所有人 / 仅管理员私聊 / 指定群号与 QQ 号）；
   - 每日与累计合成字数及估算费用统计（缓存命中不计费，支持清零今日计数）；
   - 符合控制台 CSP `default-src 'self'` 策略的同源 Range 流式浏览器试听（`GET /api/voice/tts/audio/<key>.wav`）与 QQ 实发测试。

## 如何启用
1. 在 `Basic/config/modules.jsonc` 中将 `voice` 条目的 `enabled` 改为 `true`（入口 `Voice/index.mjs`）；
2. 在 `config.json` 中配置 `socialV2.voice.tts`（或启用模块后直接在控制台「语音」专栏可视化配置）；
3. 重启桥接后，控制台左侧导航将出现「语音」专栏。
