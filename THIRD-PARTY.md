# 第三方组件与随包材料

本页记录 Windows 发布包的内容与来源。Git 仓库保留 SnowLuma 协议及隐私说明，网关运行时由使用者另行准备。桥接使用的 MIT 许可见根目录 [LICENSE](LICENSE)。各组件的条款以各自原始许可和相关授权为准。本页不授予额外的使用或再分发权利。

## SnowLuma

- `Basic/snowluma2.3.4/` 保留 [SnowLuma](https://github.com/SnowLuma/SnowLuma) 2.3.4 win32-x64 原始发行物的 71 个文件，未改动原版内容。请阅读 [EULA.md](Basic/snowluma2.3.4/EULA.md) 与 [PRIVACY.md](Basic/snowluma2.3.4/PRIVACY.md)。内含原版启动器、运行时、原生组件及其附属文件。相关限制请特别查阅原文第 2 节和第 5 节。
- 原版 EULA 引用了独立的 `LICENSE`。所核对的 2.3.4 原版压缩包没有该独立文件。保留[上游项目许可入口](https://github.com/SnowLuma/SnowLuma/blob/main/LICENSE)供核对，当前上游页面的版本可能与本包不同。
- `@snowluma/sdk` 与 `@snowluma/mcp` 1.14.20 原始 npm 归档的元数据均声明 `SEE LICENSE IN LICENSE`。核查两个归档内的文件目录，未发现所指独立文件。不能将桥接的 MIT 条款或运行程序的 EULA 当作缺失的 npm 许可原文。进一步公开分发前，请向上游核对相应版本的适用材料。
- 两个 npm 归档在包内均保持原始字节。随附安装器会在本机解包后的 npm 依赖中为缺少扩展名的相对导入补足扩展名。该兼容处理不会修改 Basic 内的原版 SnowLuma 发行文件。

## 客户端与外部工具

QQ、DSH 桌面宿主、模型服务及单独使用的系统 Node.js、npm、FFmpeg 由使用者自行准备。随包的 DSH 预设、MCP 入口、插件和 API 客户端用于连接相应服务。使用 QQ 和第三方平台时请遵守其使用条件，确认消息与内容处理范围。

## 客户端 npm 依赖索引

[锁文件](package-lock.json)记录依赖位置与完整性摘要。[离线索引](offline/index.json)按名称、版本和 SHA-256 对应 `offline` 下的离线归档。归档内路径从 `package/` 起算，表格中的链接指向锁文件记录的来源，无需联网即可完成依赖安装。

其中 127 个为原始 npm 归档；下表前两个是从 DSH Desktop 0.3.0-rc.2 随附模块离线重建的运行时子集，不是 npm 官方原包。只收录未改动的 package.json、LICENSE 与 lib/index 运行入口（schemastery 的 mjs/cjs 与 cosmokit 的 js）。元数据内的开发源码、类型声明不随此子集提供。仅 qq-mode-console 通过 qq-mode-schema-rc2 别名及其嵌套依赖使用它们；其余客户端保留原版依赖。两份归档都使用包内相对位置，不能单独复制插件目录。

| 名称 | 版本 | 元数据中的许可 | 归档根许可文件 | 安装位置数 |
|---|---|---|---|---:|
| [@deepseek-ai/schemastery](offline/813b6b9ab647d90c5cd6ffee3894255f721e556938d0ba7cdda91aa1cf2a76d6.tgz) | 3.20.0 | MIT | LICENSE | 1 |
| [@deepseek-ai/cosmokit](offline/27cc8499ff32309f62f50c1b3e33c2886b51dd9a926af7287855c9bae617c076.tgz) | 1.10.0 | MIT | LICENSE | 1 |
| [@deepseek-ai/cosmokit](https://registry.npmjs.org/@deepseek-ai/cosmokit/-/cosmokit-1.8.5.tgz) | 1.8.5 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-agent-default-model](https://registry.npmjs.org/@deepseek-ai/dsh-agent-default-model/-/dsh-agent-default-model-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-agent](https://registry.npmjs.org/@deepseek-ai/dsh-agent/-/dsh-agent-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-api-remotes](https://registry.npmjs.org/@deepseek-ai/dsh-api-remotes/-/dsh-api-remotes-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-attachment](https://registry.npmjs.org/@deepseek-ai/dsh-attachment/-/dsh-attachment-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-brand](https://registry.npmjs.org/@deepseek-ai/dsh-brand/-/dsh-brand-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-commands](https://registry.npmjs.org/@deepseek-ai/dsh-commands/-/dsh-commands-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-credentials](https://registry.npmjs.org/@deepseek-ai/dsh-credentials/-/dsh-credentials-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-goal](https://registry.npmjs.org/@deepseek-ai/dsh-goal/-/dsh-goal-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-host-apiproxy](https://registry.npmjs.org/@deepseek-ai/dsh-host-apiproxy/-/dsh-host-apiproxy-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-host-directory-picker](https://registry.npmjs.org/@deepseek-ai/dsh-host-directory-picker/-/dsh-host-directory-picker-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-jobs](https://registry.npmjs.org/@deepseek-ai/dsh-jobs/-/dsh-jobs-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-llm](https://registry.npmjs.org/@deepseek-ai/dsh-llm/-/dsh-llm-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-native-command](https://registry.npmjs.org/@deepseek-ai/dsh-native-command/-/dsh-native-command-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-session-persistence](https://registry.npmjs.org/@deepseek-ai/dsh-session-persistence/-/dsh-session-persistence-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-session-projection-cache](https://registry.npmjs.org/@deepseek-ai/dsh-session-projection-cache/-/dsh-session-projection-cache-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-session-projection](https://registry.npmjs.org/@deepseek-ai/dsh-session-projection/-/dsh-session-projection-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-session-query](https://registry.npmjs.org/@deepseek-ai/dsh-session-query/-/dsh-session-query-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-session-title](https://registry.npmjs.org/@deepseek-ai/dsh-session-title/-/dsh-session-title-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-session](https://registry.npmjs.org/@deepseek-ai/dsh-session/-/dsh-session-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-settings](https://registry.npmjs.org/@deepseek-ai/dsh-settings/-/dsh-settings-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-skill](https://registry.npmjs.org/@deepseek-ai/dsh-skill/-/dsh-skill-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-subagent](https://registry.npmjs.org/@deepseek-ai/dsh-subagent/-/dsh-subagent-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-tools](https://registry.npmjs.org/@deepseek-ai/dsh-tools/-/dsh-tools-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-typert-protocol](https://registry.npmjs.org/@deepseek-ai/dsh-typert-protocol/-/dsh-typert-protocol-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-user-approval](https://registry.npmjs.org/@deepseek-ai/dsh-user-approval/-/dsh-user-approval-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-user-questions](https://registry.npmjs.org/@deepseek-ai/dsh-user-questions/-/dsh-user-questions-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/dsh-workspace](https://registry.npmjs.org/@deepseek-ai/dsh-workspace/-/dsh-workspace-0.1.1-rc.2.tgz) | 0.1.1-rc.2 | MIT | LICENSE | 1 |
| [@deepseek-ai/schemastery](https://registry.npmjs.org/@deepseek-ai/schemastery/-/schemastery-3.18.1.tgz) | 3.18.1 | MIT | LICENSE | 1 |
| [@hono/node-server](https://registry.npmjs.org/@hono/node-server/-/node-server-2.1.1.tgz) | 2.1.1 | MIT | LICENSE | 1 |
| [@modelcontextprotocol/sdk](https://registry.npmjs.org/@modelcontextprotocol/sdk/-/sdk-1.30.0.tgz) | 1.30.0 | MIT | LICENSE | 1 |
| [@snowluma/mcp](https://registry.npmjs.org/@snowluma/mcp/-/mcp-1.14.20.tgz) | 1.14.20 | SEE LICENSE IN LICENSE | 归档未附 | 1 |
| [@snowluma/sdk](https://registry.npmjs.org/@snowluma/sdk/-/sdk-1.14.20.tgz) | 1.14.20 | SEE LICENSE IN LICENSE | 归档未附 | 1 |
| [@standard-schema/spec](https://registry.npmjs.org/@standard-schema/spec/-/spec-1.1.0.tgz) | 1.1.0 | MIT | LICENSE | 1 |
| [accepts](https://registry.npmjs.org/accepts/-/accepts-2.0.0.tgz) | 2.0.0 | MIT | LICENSE | 1 |
| [ajv-formats](https://registry.npmjs.org/ajv-formats/-/ajv-formats-3.0.1.tgz) | 3.0.1 | MIT | LICENSE | 1 |
| [ajv](https://registry.npmjs.org/ajv/-/ajv-8.20.0.tgz) | 8.20.0 | MIT | LICENSE | 1 |
| [argparse](https://registry.npmjs.org/argparse/-/argparse-2.0.1.tgz) | 2.0.1 | Python-2.0 | LICENSE | 1 |
| [body-parser](https://registry.npmjs.org/body-parser/-/body-parser-2.3.0.tgz) | 2.3.0 | MIT | LICENSE | 1 |
| [bytes](https://registry.npmjs.org/bytes/-/bytes-3.1.2.tgz) | 3.1.2 | MIT | LICENSE | 1 |
| [call-bind-apply-helpers](https://registry.npmjs.org/call-bind-apply-helpers/-/call-bind-apply-helpers-1.0.2.tgz) | 1.0.2 | MIT | LICENSE | 1 |
| [call-bound](https://registry.npmjs.org/call-bound/-/call-bound-1.0.4.tgz) | 1.0.4 | MIT | LICENSE | 1 |
| [content-disposition](https://registry.npmjs.org/content-disposition/-/content-disposition-1.1.0.tgz) | 1.1.0 | MIT | LICENSE | 1 |
| [content-type](https://registry.npmjs.org/content-type/-/content-type-1.0.5.tgz) | 1.0.5 | MIT | LICENSE | 1 |
| [content-type](https://registry.npmjs.org/content-type/-/content-type-2.1.0.tgz) | 2.1.0 | MIT | LICENSE | 2 |
| [cookie-signature](https://registry.npmjs.org/cookie-signature/-/cookie-signature-1.2.2.tgz) | 1.2.2 | MIT | LICENSE | 1 |
| [cookie](https://registry.npmjs.org/cookie/-/cookie-0.7.2.tgz) | 0.7.2 | MIT | LICENSE | 1 |
| [cors](https://registry.npmjs.org/cors/-/cors-2.8.6.tgz) | 2.8.6 | MIT | LICENSE | 1 |
| [cross-spawn](https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.0.6.tgz) | 7.0.6 | MIT | LICENSE | 1 |
| [debug](https://registry.npmjs.org/debug/-/debug-4.4.3.tgz) | 4.4.3 | MIT | LICENSE | 1 |
| [depd](https://registry.npmjs.org/depd/-/depd-2.0.0.tgz) | 2.0.0 | MIT | LICENSE | 1 |
| [dunder-proto](https://registry.npmjs.org/dunder-proto/-/dunder-proto-1.0.1.tgz) | 1.0.1 | MIT | LICENSE | 1 |
| [ee-first](https://registry.npmjs.org/ee-first/-/ee-first-1.1.1.tgz) | 1.1.1 | MIT | LICENSE | 1 |
| [encodeurl](https://registry.npmjs.org/encodeurl/-/encodeurl-2.0.0.tgz) | 2.0.0 | MIT | LICENSE | 1 |
| [es-define-property](https://registry.npmjs.org/es-define-property/-/es-define-property-1.0.1.tgz) | 1.0.1 | MIT | LICENSE | 1 |
| [es-errors](https://registry.npmjs.org/es-errors/-/es-errors-1.3.0.tgz) | 1.3.0 | MIT | LICENSE | 1 |
| [es-object-atoms](https://registry.npmjs.org/es-object-atoms/-/es-object-atoms-1.1.2.tgz) | 1.1.2 | MIT | LICENSE | 1 |
| [escape-html](https://registry.npmjs.org/escape-html/-/escape-html-1.0.3.tgz) | 1.0.3 | MIT | LICENSE | 1 |
| [etag](https://registry.npmjs.org/etag/-/etag-1.8.1.tgz) | 1.8.1 | MIT | LICENSE | 1 |
| [eventsource-parser](https://registry.npmjs.org/eventsource-parser/-/eventsource-parser-3.1.1.tgz) | 3.1.1 | MIT | LICENSE | 1 |
| [eventsource](https://registry.npmjs.org/eventsource/-/eventsource-3.0.7.tgz) | 3.0.7 | MIT | LICENSE | 1 |
| [express-rate-limit](https://registry.npmjs.org/express-rate-limit/-/express-rate-limit-8.6.2.tgz) | 8.6.2 | MIT | license.md | 1 |
| [express](https://registry.npmjs.org/express/-/express-5.2.1.tgz) | 5.2.1 | MIT | LICENSE | 1 |
| [fast-deep-equal](https://registry.npmjs.org/fast-deep-equal/-/fast-deep-equal-3.1.3.tgz) | 3.1.3 | MIT | LICENSE | 1 |
| [fast-uri](https://registry.npmjs.org/fast-uri/-/fast-uri-3.1.8.tgz) | 3.1.8 | BSD-3-Clause | LICENSE | 1 |
| [fflate](https://registry.npmjs.org/fflate/-/fflate-0.8.3.tgz) | 0.8.3 | MIT | LICENSE | 1 |
| [finalhandler](https://registry.npmjs.org/finalhandler/-/finalhandler-2.1.1.tgz) | 2.1.1 | MIT | LICENSE | 1 |
| [forwarded](https://registry.npmjs.org/forwarded/-/forwarded-0.2.0.tgz) | 0.2.0 | MIT | LICENSE | 1 |
| [fresh](https://registry.npmjs.org/fresh/-/fresh-2.0.0.tgz) | 2.0.0 | MIT | LICENSE | 1 |
| [function-bind](https://registry.npmjs.org/function-bind/-/function-bind-1.1.2.tgz) | 1.1.2 | MIT | LICENSE | 1 |
| [get-intrinsic](https://registry.npmjs.org/get-intrinsic/-/get-intrinsic-1.3.0.tgz) | 1.3.0 | MIT | LICENSE | 1 |
| [get-proto](https://registry.npmjs.org/get-proto/-/get-proto-1.0.1.tgz) | 1.0.1 | MIT | LICENSE | 1 |
| [gopd](https://registry.npmjs.org/gopd/-/gopd-1.2.0.tgz) | 1.2.0 | MIT | LICENSE | 1 |
| [has-symbols](https://registry.npmjs.org/has-symbols/-/has-symbols-1.1.0.tgz) | 1.1.0 | MIT | LICENSE | 1 |
| [hasown](https://registry.npmjs.org/hasown/-/hasown-2.0.4.tgz) | 2.0.4 | MIT | LICENSE | 1 |
| [hono](https://registry.npmjs.org/hono/-/hono-4.13.7.tgz) | 4.13.7 | MIT | LICENSE | 1 |
| [http-errors](https://registry.npmjs.org/http-errors/-/http-errors-2.0.1.tgz) | 2.0.1 | MIT | LICENSE | 1 |
| [iconv-lite](https://registry.npmjs.org/iconv-lite/-/iconv-lite-0.7.3.tgz) | 0.7.3 | MIT | LICENSE | 1 |
| [inherits](https://registry.npmjs.org/inherits/-/inherits-2.0.4.tgz) | 2.0.4 | ISC | LICENSE | 1 |
| [ip-address](https://registry.npmjs.org/ip-address/-/ip-address-10.7.3.tgz) | 10.7.3 | MIT | LICENSE | 1 |
| [ipaddr.js](https://registry.npmjs.org/ipaddr.js/-/ipaddr.js-1.9.1.tgz) | 1.9.1 | MIT | LICENSE | 1 |
| [is-promise](https://registry.npmjs.org/is-promise/-/is-promise-4.0.0.tgz) | 4.0.0 | MIT | LICENSE | 1 |
| [isexe](https://registry.npmjs.org/isexe/-/isexe-2.0.0.tgz) | 2.0.0 | ISC | LICENSE | 1 |
| [jose](https://registry.npmjs.org/jose/-/jose-6.2.9.tgz) | 6.2.9 | MIT | LICENSE.md | 1 |
| [js-yaml](https://registry.npmjs.org/js-yaml/-/js-yaml-4.3.2.tgz) | 4.3.2 | MIT | LICENSE | 1 |
| [json-schema-traverse](https://registry.npmjs.org/json-schema-traverse/-/json-schema-traverse-1.0.0.tgz) | 1.0.0 | MIT | LICENSE | 1 |
| [json-schema-typed](https://registry.npmjs.org/json-schema-typed/-/json-schema-typed-8.0.2.tgz) | 8.0.2 | BSD-2-Clause | LICENSE.md | 1 |
| [math-intrinsics](https://registry.npmjs.org/math-intrinsics/-/math-intrinsics-1.1.0.tgz) | 1.1.0 | MIT | LICENSE | 1 |
| [media-typer](https://registry.npmjs.org/media-typer/-/media-typer-1.1.1.tgz) | 1.1.1 | MIT | LICENSE | 1 |
| [merge-descriptors](https://registry.npmjs.org/merge-descriptors/-/merge-descriptors-2.0.0.tgz) | 2.0.0 | MIT | license | 1 |
| [mime-db](https://registry.npmjs.org/mime-db/-/mime-db-1.54.0.tgz) | 1.54.0 | MIT | LICENSE | 1 |
| [mime-types](https://registry.npmjs.org/mime-types/-/mime-types-3.0.2.tgz) | 3.0.2 | MIT | LICENSE | 1 |
| [ms](https://registry.npmjs.org/ms/-/ms-2.1.3.tgz) | 2.1.3 | MIT | license.md | 1 |
| [negotiator](https://registry.npmjs.org/negotiator/-/negotiator-1.0.0.tgz) | 1.0.0 | MIT | LICENSE | 1 |
| [object-assign](https://registry.npmjs.org/object-assign/-/object-assign-4.1.1.tgz) | 4.1.1 | MIT | license | 1 |
| [object-inspect](https://registry.npmjs.org/object-inspect/-/object-inspect-1.13.4.tgz) | 1.13.4 | MIT | LICENSE | 1 |
| [on-finished](https://registry.npmjs.org/on-finished/-/on-finished-2.4.1.tgz) | 2.4.1 | MIT | LICENSE | 1 |
| [once](https://registry.npmjs.org/once/-/once-1.4.0.tgz) | 1.4.0 | ISC | LICENSE | 1 |
| [parseurl](https://registry.npmjs.org/parseurl/-/parseurl-1.3.3.tgz) | 1.3.3 | MIT | LICENSE | 1 |
| [path-key](https://registry.npmjs.org/path-key/-/path-key-3.1.1.tgz) | 3.1.1 | MIT | license | 1 |
| [path-to-regexp](https://registry.npmjs.org/path-to-regexp/-/path-to-regexp-8.4.2.tgz) | 8.4.2 | MIT | LICENSE | 1 |
| [pkce-challenge](https://registry.npmjs.org/pkce-challenge/-/pkce-challenge-5.0.1.tgz) | 5.0.1 | MIT | LICENSE | 1 |
| [proxy-addr](https://registry.npmjs.org/proxy-addr/-/proxy-addr-2.0.7.tgz) | 2.0.7 | MIT | LICENSE | 1 |
| [qs](https://registry.npmjs.org/qs/-/qs-6.16.0.tgz) | 6.16.0 | BSD-3-Clause | LICENSE.md | 1 |
| [range-parser](https://registry.npmjs.org/range-parser/-/range-parser-1.3.0.tgz) | 1.3.0 | MIT | LICENSE | 1 |
| [raw-body](https://registry.npmjs.org/raw-body/-/raw-body-3.0.2.tgz) | 3.0.2 | MIT | LICENSE | 1 |
| [require-from-string](https://registry.npmjs.org/require-from-string/-/require-from-string-2.0.2.tgz) | 2.0.2 | MIT | license | 1 |
| [router](https://registry.npmjs.org/router/-/router-2.2.0.tgz) | 2.2.0 | MIT | LICENSE | 1 |
| [safer-buffer](https://registry.npmjs.org/safer-buffer/-/safer-buffer-2.1.2.tgz) | 2.1.2 | MIT | LICENSE | 1 |
| [send](https://registry.npmjs.org/send/-/send-1.2.1.tgz) | 1.2.1 | MIT | LICENSE | 1 |
| [serve-static](https://registry.npmjs.org/serve-static/-/serve-static-2.2.1.tgz) | 2.2.1 | MIT | LICENSE | 1 |
| [setprototypeof](https://registry.npmjs.org/setprototypeof/-/setprototypeof-1.2.0.tgz) | 1.2.0 | ISC | LICENSE | 1 |
| [shebang-command](https://registry.npmjs.org/shebang-command/-/shebang-command-2.0.0.tgz) | 2.0.0 | MIT | license | 1 |
| [shebang-regex](https://registry.npmjs.org/shebang-regex/-/shebang-regex-3.0.0.tgz) | 3.0.0 | MIT | license | 1 |
| [side-channel-list](https://registry.npmjs.org/side-channel-list/-/side-channel-list-1.0.1.tgz) | 1.0.1 | MIT | LICENSE | 1 |
| [side-channel-map](https://registry.npmjs.org/side-channel-map/-/side-channel-map-1.0.1.tgz) | 1.0.1 | MIT | LICENSE | 1 |
| [side-channel-weakmap](https://registry.npmjs.org/side-channel-weakmap/-/side-channel-weakmap-1.0.2.tgz) | 1.0.2 | MIT | LICENSE | 1 |
| [side-channel](https://registry.npmjs.org/side-channel/-/side-channel-1.1.1.tgz) | 1.1.1 | MIT | LICENSE | 1 |
| [statuses](https://registry.npmjs.org/statuses/-/statuses-2.0.2.tgz) | 2.0.2 | MIT | LICENSE | 1 |
| [toidentifier](https://registry.npmjs.org/toidentifier/-/toidentifier-1.0.1.tgz) | 1.0.1 | MIT | LICENSE | 1 |
| [type-is](https://registry.npmjs.org/type-is/-/type-is-2.1.0.tgz) | 2.1.0 | MIT | LICENSE | 1 |
| [unpipe](https://registry.npmjs.org/unpipe/-/unpipe-1.0.0.tgz) | 1.0.0 | MIT | LICENSE | 1 |
| [vary](https://registry.npmjs.org/vary/-/vary-1.1.2.tgz) | 1.1.2 | MIT | LICENSE | 1 |
| [which](https://registry.npmjs.org/which/-/which-2.0.2.tgz) | 2.0.2 | ISC | LICENSE | 1 |
| [wrappy](https://registry.npmjs.org/wrappy/-/wrappy-1.0.2.tgz) | 1.0.2 | ISC | LICENSE | 1 |
| [zod-to-json-schema](https://registry.npmjs.org/zod-to-json-schema/-/zod-to-json-schema-3.25.2.tgz) | 3.25.2 | ISC | LICENSE | 1 |
| [zod](https://registry.npmjs.org/zod/-/zod-4.4.3.tgz) | 4.4.3 | MIT | LICENSE | 1 |
