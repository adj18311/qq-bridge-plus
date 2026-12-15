# New_Patrol · N2 隔离入口

只拥有已有周期调度器的启停；不复制会话、发送、计划存储、身份或平台能力，也不注册工具、路由、控制台或提示。现有 scheduler 保留时段、随机间隔、同一在途回合和迟到计时回调的语义。暂停与 QQ 忙由宿主可用状态提供；平台/业务不可用不交付机会。执行 stop 只取消尚未触发的机会，不承诺取消已经交付宿主的异步任务。

manifest 声明 `new-patrol` 基础能力；当前 N2 隔离候选的根和 Basic 装配器及 bridge 已接入 `services.newPatrol`。两套 `config/modules.sample.jsonc` 中该模块的 `enabled` 默认均为 `false`；启用配置而宿主未提供所需能力时不应显示 ready。发布入口本身不启动计时，已就绪的宿主之后明确调用 `startOpportunity()`，`registry.stopAll()` 调用 `stop()`。候选源码接线不代表正式宿主已安装或现场调度已验证。

宿主契约：createScheduler(options)、isEnabled()、isPlatformAvailable(platform)、getAvailability()、dispatchOpportunity(offer)；可注入 clock、random、initialNextAt，及计划/事件回调 onPlan/onEvent。平台集合与当前现有调度器一致（贴吧、小黑盒）。不复制 QZone 机会时钟，不接真实 QQ、DSH 或外部平台。

## 接入步骤

1. 使用对应进程的 `basicRoot/config/modules.jsonc`。未设置路径覆盖时，根入口默认以项目根为 projectRoot 和 basicRoot；Basic 入口默认以 `Basic/` 为两者，因而默认查找 `Basic/Selectable/`。若使用共同父目录下的 `Selectable/`，目标布局可显式设置绝对路径 `QQ_BRIDGE_PROJECT_ROOT=<共同父目录>` 与 `QQ_BRIDGE_BASIC_ROOT=<共同父目录>/Basic`；也可显式设置 `QQ_BRIDGE_SELECTABLE_ROOT`。`QQ_BRIDGE_MODULES_CONFIG` 可指定绝对路径的接入清单，entry 相对生效的 selectableRoot 解析。
2. 接入清单不存在时可参考同目录 `modules.sample.jsonc` 建立；已有清单保留其他条目，仅修改 `new-patrol` 项，缺失时添加：

   ```jsonc
   { "id": "new-patrol", "enabled": true, "entry": "New_Patrol/index.mjs" }
   ```

   两套样例默认均为 `enabled: false`。除模块接入外，实际调度还受宿主 `backgroundPatrol.enabled`、DSH 就绪和平台可用性等条件约束；模块 ready 不等于调度已运行。
3. 修改配置后重启对应 bridge，使装配生效；需要停用时将该项设为 `false` 或移除后重启。该模块不清理宿主已有会话或状态。

该模块提供机会调度启停，不代替贴吧或小黑盒平台模块；真实宿主及调度/分派尚未由本文档证明。


## 验证范围

本版用受控时钟验证调度、忙闲、暂停、接收人或会话变化与迟到回调。两套桥接均在模型请求前复核会话与机会。测试使用内存发送器，按北京时间跨日检查回执，未访问真实平台。已经交给下游的请求不能靠停用调度器撤回。

早期实机记录中的一次自然机会没有形成分享请求。后续已有自然分享送达的独立证据，不能外推为本版长期稳定性、全部平台或完整宿主部署通过。
