# Reminders（持久化定时提醒与记事模块）

默认关闭的可选模块。启用后，智能体可为白名单内的 QQ 群聊或私聊设定持久化定时提醒，到点通过 OneBot v11 接口自动推送并在群聊中 `@` 目标成员。

## 功能特性

- **多种时间格式**：支持相对分钟数（`delayMinutes`）、北京时间（`HH:MM`、`YYYY-MM-DD HH:MM`）及带时区的 ISO 8601。
- **单次与多周期循环**：`none`、`daily`、`weekly`、`weekdays`（自动跳过周末）、`monthly`（保留锚定日并自动处理月底 28/29/30/31 钳位）、`yearly`（保留锚定月日并自动处理闰年 2 月 29 日）。
- **原生群聊 `@` 提醒**：传入 `mentionUserId` 后，到点以 OneBot v11 消息段数组形式 `@` 对应群友。
- **原子持久化与防重复发送**：存储于 `state/reminders.json`（临时文件 + `rename` 原子写入），触发前先推进状态落盘，进程重启不丢失、不重复推送。
- **严格白名单校验**：仅允许为 `config.json` 中已配置的 `allowedGroups`、`allowedPrivateUsers` 或 `ownerQQ` 创建提醒；单会话上限 50 条待触发提醒。

## 启用方式

1. 在实际使用的 `config/modules.jsonc`（或 `Basic/config/modules.jsonc`）中加入并启用：
   ```jsonc
   {
     "id": "reminders",
     "enabled": true,
     "entry": "Reminders/index.mjs"
   }
   ```
2. 重新生成预设补丁并重启 DSH 与桥接进程：
   ```bash
   node scripts/build-agent-preset-patches.mjs
   ```

## MCP 工具（挂载于 `web-search-safe`）

| 工具名 | 说明 |
| --- | --- |
| `mcp__web-search-safe__qq_reminder_set` | 设定单次或循环定时提醒 |
| `mcp__web-search-safe__qq_reminder_list` | 查看指定会话的待触发（或历史）提醒 |
| `mcp__web-search-safe__qq_reminder_cancel` | 按提醒 ID 或内容关键词取消待触发提醒 |

## 控制台管理接口（仅控制台管理员可用）

- `GET /api/reminders/list?key=<key>&includeFired=0|1`
- `POST /api/reminders/create`
- `POST /api/reminders/cancel`
