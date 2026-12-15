# Windows 11 桥接客户端离线安装

## 使用随包归档

在完整解压且尚无 `node_modules` 的程序根目录打开 PowerShell。需要 PATH 上的 Node.js 22.13.0 或更高版本、npm.cmd，以及可运行本地脚本的 Windows PowerShell。校验时请使用发行原件，先不要编辑样例或人格文件。

```powershell
.\install-offline.cmd --verify
if ($LASTEXITCODE -ne 0) { throw '文件校验失败' }
.\install-offline.cmd
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
```

`--verify` 读取根目录 `SHA256SUMS.txt`，核验已有清单条目的完整性。清单不为自身作摘要，也不能代替从可信渠道核对整个 ZIP 的 SHA-256。需要检查来源时先核对外部发布的 ZIP 摘要。

`offline/index.json` 列出 127 个原始 npm 归档和两个基于本地 DSH 0.3.0-rc.2 运行文件重建的归档（含原许可，不是 npm 原始包）。安装入口对每个归档同时检查 SHA-256 和锁文件的 SHA-512，在临时目录创建独立缓存，再把路径交给 `scripts/install-client-offline.ps1`。归档覆盖 130 个生产依赖位置，其中一份由两个位置复用。缓存不含个人 npm 配置、历史日志或开发依赖。

## 已有独立缓存时

熟悉现有安装入口的用户也可直接提供匹配的 npm 缓存。使用包含 `_cacache` 的目录，不要把随包的 `offline` 直接当成 npm 缓存。项目、缓存、工作目录必须互不包含。下面两项请替换为实际绝对路径。工作目录须尚不存在。

```powershell
.\scripts\install-client-offline.ps1 -CachePath 'C:\Portbridge-cache' -WorkDirectory 'C:\Portbridge-install-log'
```

## 安装行为

安装器执行 `npm ci --offline --omit=dev --ignore-scripts --legacy-peer-deps --no-audit --no-fund --fetch-retries=0 --update-notifier=false`。只对安装目录中 `@snowluma` npm 依赖的相对导入补足扩展名，保留原归档及 `Basic/snowluma2.3.4` 发行文件。安装前后核对锁文件摘要。不会替用户配置或启动 QQ、DSH、SnowLuma、模型或桥接服务。

## 出错时

| 提示 | 处理 |
|---|---|
| 找不到 node 或 npm.cmd | 在新终端确认 `node --version`、`npm.cmd --version`。内附的 SnowLuma 不提供桥接安装使用的 npm。 |
| 摘要不符、文件缺失 | 检查 ZIP 来源，重新完整解压到新目录。不要从其他版本拼文件。 |
| 已有 node_modules | 安装器会保护已有目录。使用干净副本，另行保留原数据。 |
| 路径过长或访问失败 | 使用较短、可写的独立安装位置。确认系统允许执行该本地脚本，保留系统防护。 |
| npm 或 SDK 修补失败 | 查看终端显示的工作目录和其中的 `node-version.log`、`npm-ci.log`、`patch.log`。依赖安装失败不会改用联网下载。 |
| 安装成功但工具不可见 | 核对 DSH 的插件、模型、预设和宿主依赖，按[首装说明](../../WINDOWS-安装指南.md)配置 MCP。 |

临时目录保存此次缓存和安装日志，排障完成后可按需清理本次创建的目录。不要公开含个人路径的安装日志。QQ 空间插件需额外满足[宿主接入条件](../../plugins/qzone-safe/readme.md)。
