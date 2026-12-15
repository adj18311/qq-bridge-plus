# 语音工具与 audio 目录

## 本地控制台与 AI 分开

- **AI 发语音默认关闭**。样例中的 socialV2.voice.enabled 和 socialV2.tools.sendVoice 都是 false。两项均开启才使用 AI 语音工具；仍遵守静默规则、语音额度和发送回执。
- 操作者可以在桥接运行的同一台 Windows 机器打开本地控制台，选择语音库里的文件手动试发。控制台通过 /api/voice/list 和 /api/voice/send 操作，与受 AI 开关控制的 /api/socialV2/send-voice 分开。真实发送应由操作者自行确认。
- audio/ **不随包提供**，也不预置音频。用户需在运行布局中自行创建语音库目录（默认 audio），或在语音配置中指定自己的目录，然后放入已准备好的语音文件。桥接不做录音或 TTS，不把语音库当作任意本机文件访问接口。

## 可选外置工具

旧版的 voice-gui.mjs 与 voice-cli.mjs 属于外置 voice-tool，不在本仓库，也不在此交付包。没有它们不影响内置控制台的语音页面；只使用已配置和确认过的本地实例。
