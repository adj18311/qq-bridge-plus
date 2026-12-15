# Portbridge r4：拆分前运维功能补齐

验收基准：只读对照 拆分前的只读参考树。r3 在 r2（启动、重启及模型管理）上补齐四个独立运维入口。未连接真实 QQ、DSH、供应商账户或外部平台，未启动守护、计划任务或小黑盒程序；未读取真实凭据，也未写 D 盘和真实运行配置。

| 功能 | r3 行为 | 已通过的离线验证 | 留到实机 |
|---|---|---|---|
| 批量切换 MiniMax / DeepSeek | 恢复 scripts/switch-model.mjs 和两份固定方向 BAT。默认保留会话映射，复用 r2 的本副本认证重启，等待新 PID 与控制台就绪；不再强杀进程。--force 只在守护和桥接已停止、且不存在锁时允许，备份后只退役选中的会话映射与策略，随后由操作员运行 start.bat。 | dry-run 字节不变；存在锁时 force 拒绝；停机 force 只改目标会话并生成备份；普通切换保留会话映射，用假重启和假状态确认新进程。 | 实际守护重启、provider/model 最终生效、授权后的通知。 |
| 独立额度检查 | 恢复 scripts/check-model-quota.mjs。正常模式保留原额度查询/汇报及 --quiet；--simulate、--self-test-direction 不读取凭据、不访问网络、不写状态、不发 QQ。若切换建议方向自检失败，停止通知和写状态。 | 两个供应商的不足模拟，以及两方向建议自检通过。 | 真实余额、探针语义、真实通知内容与送达。 |
| 小黑盒看门狗 | 恢复 xhhmcp-watchdog.mjs 与相对目录隐藏 VBS 入口。默认开启，无需设置启用变量；可用 XHH_WATCHDOG_ENABLED=false 禁用。不自动创建计划任务。检查模式缺实际依赖、账号或有效回环配置时提前报错，不探测或启动。重启频率上限与冷却保留；dry-run 不落盘或启动进程。 | r4 验证默认开启、显式关闭、缺配置不执行及假探测恢复；阈值、冷却和 dry-run 证据见分项日志。 | Win11 计划任务触发、真实外部服务启动及恢复；不得在生产实例旁启动重复副本。 |
| 独立目录探测 | 恢复 scripts/probe-models.mjs。使用本副本的只读模型目录 API，仅输出 provider、model 与 reasoning 档位；不再导出原来可能含私人设置的 DSH namespace 原文。 | 合成目录白名单投影；拒绝把降级响应当有效目录。 | 真实 DSH 模型目录。 |

## 历史操作入口（r4，非当前安装步骤）

- r4 当时使用两份 ZIP。当前候选已在 Basic 中保留原版 SnowLuma，不要按旧说明另行合并或覆盖。参见[本版首装说明](../../WINDOWS-安装指南.md)。
- 批切换预览：`切换模型到DeepSeek.bat --dry-run`；普通写入/通知在最终实机计划里再试。安静模式用 `--quiet`。若明确要重建单个会话，先停止守护与桥接，再用 `--force --only private:<会话号> --quiet`，最后手动启动新守护。不要看到锁就手工删除后继续。
- 额度安全试验：`node scripts/check-model-quota.mjs --simulate minimax=insufficient --json`；`--self-test-direction` 检查两边。普通模式（包括 `--quiet`）会查询真实供应商，当前未运行。
- 看门狗：`node scripts/xhhmcp-watchdog.mjs --status`（只读）。无需配置启用开关；如需禁用，设置 `XHH_WATCHDOG_ENABLED=false`。正式运行时显式提供 `XHH_WATCHDOG_EXE`、`XHH_WATCHDOG_WORKDIR`、`XHH_WATCHDOG_DATA_DIR`、`XHH_WATCHDOG_CHROMIUM`、`XHH_WATCHDOG_USER_ID`，按需设置 `XHH_WATCHDOG_PORT`。隐藏 VBS 使用 PATH 中的 Node 或 `PORTBRIDGE_NODE_EXE`；不随包自动注册或执行。
- 模型目录离线自检：`node scripts/probe-models.mjs --input <合成目录.json>`。不带参数时会访问本机实际桥接，留到统一实机。

之前的 22/22 验收仍适用于没有改动的核心候选；本批只跑了受影响的运维验证。仍不标记 D 盘全功能等价：还要统一实测重新启动、模型热生效/额度通知、看门狗调度、QQ/DSH 联动及 QZone 正式启用和重连撤销。r2/r3 保留，r4 不代替已安装实例。
