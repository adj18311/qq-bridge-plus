# GIF 动图预览模块

## 用途与边界

`gif` 为聊天图片归一化提供动图预览函数。收到可识别的动图时，宿主从原图抽取采样帧，调用本模块把帧拼成一张静态 JPEG，供模型查看。预览不保留动画时间信息；收藏、转存或发送仍使用原始附件。

本模块本身不抓取图片、不管理 QQ 消息、不提供 HTTP/MCP 工具，也不启动后台任务。图片接收、格式识别、大小限制、临时文件清理及 FFmpeg 执行均由基础层提供。

## 入口和接口

入口为 `Selectable/GIF/index.mjs`，导出 `manifest`、`create()` 和 `previewAnimation(options)`。`create()` 返回冻结对象 `{ previewAnimation }`，不启动或持有资源。

宿主通过 `previewAnimation` 注入图片信息与选项、输入文件、临时目录、FFmpeg 路径和执行函数、输出读取函数、超时与大小限制、采样计划及格式化辅助函数。成功结果包含 JPEG buffer、`image/jpeg`、`mode: "animate"`、提示文字和计划；FFmpeg 执行失败、未生成输出或输出超过模型限制时返回 `ok: false`、原因和错误文本。注入的函数若抛异常，异常会传播给宿主；基础层的图片归一化调用方负责捕获并转成可读结果。

模块清单声明 `id: "gif"`，没有模块硬依赖、基础能力依赖或可选模块依赖。

## 接入、启停与配置

1. 将 `GIF/` 目录放在实际 `Selectable` 根目录下。
2. 在装配器实际使用的 `modules.jsonc` 的 `modules` 数组中查找 `id: "gif"`。两布局样例 `config/modules.sample.jsonc` 与 `Basic/config/modules.sample.jsonc` 均已有 `gif` 条目（`enabled: false`，`entry: "GIF/index.mjs"`）：使用实际清单时优先将该条目设为 `enabled: true`，并核对 `entry` 指向 `GIF/index.mjs`；不要再追加同 ID 条目。只有清单里没有 `gif` 条目时才新增，下面的对象仅是缺项时的格式示例。默认位置由当次进程的 `basicRoot` 决定：根目录入口在未设置路径覆盖时通常是 `<projectRoot>/config/modules.jsonc`；Basic 目录入口默认以自身目录为 `projectRoot`，因此是 `<Basic 根>/config/modules.jsonc`。若两个入口应共用同一份清单，需给它们设置一致的路径上下文；目标布局通常显式设置绝对路径 `QQ_BRIDGE_PROJECT_ROOT=<共同父目录>` 与 `QQ_BRIDGE_BASIC_ROOT=<共同父目录>/Basic`。也可用绝对路径环境变量 `QQ_BRIDGE_MODULES_CONFIG` 指定清单文件。

   ```json
   { "id": "gif", "enabled": true, "entry": "GIF/index.mjs" }
   ```

   `entry` 相对 `Selectable` 根解析。目录名是 `GIF`，而模块 id 是 `gif`，因此这里显式填写入口路径。
3. 停止并重启桥接进程以应用清单；模块注册表不提供运行中热装卸。关闭时将 `enabled` 设为 `false` 或从 `modules` 中移除条目。未声明为 not-integrated，关闭为 disabled。
4. 调整项属于既有 `config.json` 的 `socialV2.media`：`normalize`、`maxModelBytes`、`maxLongEdge`、`gifFrames`、`gifTile`、`normalizeTimeoutMs`。示例默认值为归一化开启、1 MiB 模型图片上限、1280 长边、最多 12 帧、240 像素格宽、25 秒 FFmpeg 调用超时。抽满 12 帧时按 4 列 3 行排列。若旧配置中已有 `"gifFrames": 6`，请将该值改为 12 或删除此项，重启桥接后使用新默认值。合法范围由基础层约束；这些值不是本模块单独读取的配置。
5. FFmpeg 定位共用 `socialV2.voice.ffmpegPath`；为空时使用宿主 `PATH` 查找。需在目标运行环境提供可执行的本地 FFmpeg。

配置缺失时基础层采用默认媒体值；GIF 模块未就绪时，基础层在原图处于模型限制内时可直接透传动图，超限时返回 `animation-preview-unavailable`。目录/入口不存在、导入或模块创建失败时，装配状态会是 unavailable；该模块不提供自己的控制台入口。

## 背后机制与耗时

预览使用宿主给出的采样布局和有界临时目录，调用 FFmpeg 生成一张 JPEG contact sheet，并检查结果是否存在及是否超过模型字节上限。抽帧数和格宽来自 `socialV2.media.gifFrames` 与 `gifTile`。基础层在归一化流程结束后清理临时工作目录。

这里不提供固定耗时估计。实际时间受 GIF 帧数、分辨率、文件大小、FFmpeg 版本与机器性能影响，请在目标环境自行评估；25 秒是代码配置的单次 FFmpeg 超时默认值，不是处理耗时承诺。

## 源码依据与未验证项

源码依据：`index.mjs`、`manifest.json`；宿主接线和媒体默认值见 `src/bridge.js` 的 `mediaNormalizeOptions()`、`src/media-normalize.js`、`src/core/runtime-config.mjs`、`src/voice-core.js`；模块接入与状态见 `src/app/assemble.mjs`、`src/core/module-registry.mjs`。

本说明按源码静态整理。本次未运行 FFmpeg、未检查真实运行配置或用户媒体，也未验证目标机器上的 FFmpeg 路径、权限、耗时、图片输出或完整 ESM 启动。安装后需在目标环境单独核验。




