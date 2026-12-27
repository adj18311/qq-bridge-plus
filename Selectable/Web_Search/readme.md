# Web_Search module

`Web_Search` owns the optional `web_search` and `web_fetch` tools and the two
preset fragments listed in `manifest.json`. The module id remains `web-search`;
the host must use an explicit module entry. The directory name `Web_Search` (underscore + capital S) differs from the module id `web-search` (hyphen + lowercase), so the default entry rule `<selectableRoot>/<id>/index.mjs` resolves to `Selectable/web-search/index.mjs`, which does not exist. This is **not** a case-sensitivity issue and cannot be rescued by a case-insensitive filesystem; the explicit entry is required on every platform, including Windows:

```json
{ "id": "web-search", "enabled": true, "entry": "Web_Search/index.mjs" }
```

The MCP server remains a separate process named `web-search-safe`. Its thin host
loads this module's `registerTools({ registerTool, hostPaths })` and supplies the
resolved `projectRoot`, `basicRoot`, and optional `configFile`.

## Paths and configuration

`registerTools` dynamically imports the shared
`<basicRoot>/src/safe-fetch.js`; it does not carry a second copy of the SSRF,
redirect, or allowed-port policy. The resolved `configFile` is used by both
search configuration (`webSearch`) and `webFetch.allowFakeIp`. When no explicit
config file is provided, both use `<projectRoot>/config.json`. Read/parse errors
for the fetch flag retain the existing fail-closed default (`allowFakeIp: false`).

The search API is exported from `web-search.mjs` as
`webSearch(query, { root, configFile, config, provider, deps })`. `root` retains
its compatibility meaning as the config root; `configFile` overrides the
derived `<root>/config.json`. A direct production call that does not inject
backends must also pass `basicRoot`, which is the sole locator for shared
`safe-fetch.js`. `createWebSearch(deps)` binds injected backends for offline
callers. `registerTools` accepts optional `deps` for isolated tests; production
calls omit it and use the Basic implementation.

## QQ 接入 DSH Desktop 的 Free Search

在桥接的 `config.json` 里把 `webSearch.provider` 设为 `"free-search"`。
第一次更新代码后重载 `web-search-safe`。之后每次搜索都会读取桌面插件的已保存设置。
改回 `"auto"` 可恢复原来的 DeepSeek 优先、Bing 备用策略。

QQ 继续使用 `mcp__web-search-safe__web_search`。桥接在独立工作线程中调用
桌面插件 `dsh-free-search` 的免密钥引擎，结果带 `provider` 和 `engine`。
当前适配了插件 1.3.3。搜索词会发送给实际使用的搜索引擎。模型处理结果仍消耗 Token。

- 插件选择单引擎时，支持 Bing、DuckDuckGo、DuckDuckGo Lite、百度网页、360、
  搜狗、微信和今日头条。指定不支持的引擎或停用插件时，QQ 搜索会返回错误。
- 插件选择自动时，QQ 按保存的顺序、语言池和允许范围筛选免密钥引擎。
  默认先试 Bing，中文可依次尝试 360、搜狗、百度网页，再试 DuckDuckGo 和 Lite。
  不调用付费扩展、模型搜索或多引擎并发模式。
- 桥接沿用自己的请求地址校验、结果截断和外部内容标记，独立缓存最多五分钟。
  QQ 搜索不经过 DSH 原生工具的活动面板。网页抓取仍由原来的 `web_fetch` 处理。

## Lifecycle and safety

`create()` performs no config reads, filesystem writes, or safe-fetch imports.
`start()` only registers the QQ chat and v2 prompt fragments in staging; the
MCP process handles actual tool registration separately. Both tools are
read-only. Search terms are sanitized, results and fetched content are marked
as untrusted and truncated, and `web_fetch` checks the allowed port before
calling shared safe-fetch with redirect-port enforcement enabled.

The two `prompt/*.yml` files are owned by the prompt-fragments work item. They
are raw text fragments, not YAML objects. Keep their paths, preset assignments,
and headings aligned with `manifest.json` and `index.mjs`.
