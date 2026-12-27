# 语音工具与 audio 目录

## 本地控制台与 AI 分开

- **AI 发语音默认关闭**。样例中的 socialV2.voice.enabled 和 socialV2.tools.sendVoice 都是 false。两项均开启才使用 AI 语音工具。仍遵守静默规则、语音额度和发送回执。
- 操作者可以在桥接运行的同一台 Windows 机器打开本地控制台，选择语音库里的文件手动试发。控制台通过 /api/voice/list 和 /api/voice/send 操作，与受 AI 开关控制的 /api/socialV2/send-voice 分开。真实发送应由操作者自行确认。
- audio/ **不随包提供**，也不预置音频。用户需在运行布局中自行创建语音库目录（默认 audio），或在语音配置中指定自己的目录，然后放入已准备好的语音文件。桥接不做录音或 TTS，不把语音库当作任意本机文件访问接口。

## 只在本机查看语音库

可以在解压根目录使用下面的命令查看操作帮助和本地语音清单。第二条命令只列文件，不发送语音，也不调用音频探测程序。

```powershell
node .\scripts\send-voice.mjs help
node .\scripts\send-voice.mjs list-voice --no-probe
```

该脚本默认读取程序根目录下的 `config.json` 和本机语音库。使用外置语音目录时，通过 `--voice-dir` 指定实际目录。若桥接配置和状态都在外置目录，优先使用与当前运行实例相连的控制台。排查问题时不要显示完整令牌，也不要把个人语音文件或路径列表发到公开仓库。

## 可选外置工具

旧版的 voice-gui.mjs 与 voice-cli.mjs 属于外置 voice-tool，不在本仓库，也不在此交付包。没有它们不影响内置控制台的语音页面。只使用已配置和确认过的本地实例。
