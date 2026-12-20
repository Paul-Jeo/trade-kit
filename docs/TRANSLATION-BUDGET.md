# 翻译用量统计与可选上限

按[一期规格 Q18](../specs/001-company-profiles-multilingual/spec.md)，工作空间默认每天最多外发 **200 次**，每月默认不限。服务端按 UTC 自然日和自然月计数。[单据翻译通道](../server/gemini.ts)与[统一翻译 API 配置](../server/translation-config.ts)共用上限，每次外发和重试都单独计数。一个报价可能需要多批请求。服务商自身额度仍然适用。

计数用于限制本系统的请求次数。计数和 token 记录不代表 Google 账单，也不保证免费层可用。其他程序使用同一 Google 项目的请求不在本系统计数中。

## 配置

所有 API 和翻译进程应使用相同的数据库、工作空间和上限配置。

| 服务端环境变量 | 默认值 | 含义 |
| --- | --- | --- |
| `QUOTE_TRANSLATION_DAILY_CAP` | `200` | 工作空间每日上限，取非负安全整数。无效时记录并回到 200。 |
| `QUOTE_GEMINI_DAILY_LIMIT` | `unlimited` | 额外日限额，与上一项取较小值 |
| `QUOTE_GEMINI_MONTHLY_LIMIT` | `unlimited` | 工作空间每个 UTC 自然月的外发次数上限 |
| `QUOTE_WORKSPACE_ID` | `local` | 共享计数的工作空间 ID |

两个 `QUOTE_GEMINI_*` 限额未设置或为 `unlimited` 时，不再额外限流。独立日上限仍然生效。例如，默认设置得到日限额 200、月限额 `null`。额外日限额设为 50 时按 50 计，设为 500 时仍按 200 计。账号模式也遵守相同的[有效上限计算](../server/translation-budget.ts)。

两个额外限额也可以设置为十进制非负安全整数。空值、负数、小数、非数字和超出安全整数范围的值会使读取用量返回 `503` 并停止外发。任一生效限额为 `0` 时停止外发。直接运行 Node 进程可设置独立日上限。当前 [Compose 配置](../compose.yaml)只传递两个额外限额，不能靠改本机 `.env` 将容器的独立日上限提高到 200 以上。

上限只能通过服务端配置修改。密钥设置接口不能修改次数上限。修改上限不清空已有计数。降低上限后，如果已用次数达到新上限，系统停止外发。数据库应保留 `translation_budgets` 表；删除计数会重置保护。

## 计数和恢复

服务端在 PostgreSQL 事务中锁定工作空间计数行。服务端取得行锁后读取数据库时间，再检查日、月计数。额度可用时，服务端同时增加两个计数并提交事务。Gemini 适配器紧接着调用 `fetch`。额度不足时，事务不增加计数，适配器不调用 `fetch`。

数据库表保存 `day_start`、`month_start`、`day_used` 和 `month_used`。服务端和翻译进程重启不会清零。跨 UTC 日时，下一次预留重置日计数。跨 UTC 月时，下一次预留重置月计数。只读接口按当前 UTC 周期显示用量；接口不需要后台定时清零任务。

以下行为不消耗额度：

- 复用已保存译文、固定译文和原文保留字段。
- 生成或下载已有译文的 PDF，包括次数耗尽后的导出。
- 密钥缺失、原文校验失败、无效上限或调用预留前已取消的请求。

以下行为仍消耗一次额度：

- Gemini 返回 HTTP 错误、无效 JSON、缺失字段或不完整译文。
- 连接失败、超时或预留后的请求取消。
- 预留提交后进程退出，包括外发结果无法确认的情形。

服务端不退还不确定请求的计数。服务端不自动重试失败的翻译任务。用户点击重试后，系统复用已保存条目，只翻译剩余内容。批次失败或达到上限时，中文报价和已完成译文保留。

日上限在下一 UTC 日开始时恢复。月上限在下一 UTC 月开始时恢复。两个上限同时耗尽时，提示显示较晚的恢复时间。上限为 `0` 时，提示显示长期停用，不提示等待重置即可恢复。

## 接口和界面

[默认免登录](TEAM-API.md)，访问者使用内置管理员身份。以下分栏适用于账号模式，实际访问检查见[翻译服务入口](../server/localization-api.ts)。

| 接口 | 管理员 | 成员 | 未登录 |
| --- | --- | --- | --- |
| `GET /api/translation-usage` | 读取工作空间用量 | 读取工作空间用量 | `401` |
| `GET /api/translation-status` | 接入状态和用量 | 接入状态和用量 | `401` |
| `GET/PUT /api/translation-config` | 读取配置状态或保存统一翻译 API | 读取脱敏状态 / `403` | `401` |
| `POST /api/translation-config/test` | 测试统一翻译 API 连通性 | `403` | `401` |

用量响应包含 `daily`、`monthly`、`blocked` 和 `retryAt`。日、月对象各包含 `used`、`limit` 和 `resetsAt`。时间采用 UTC ISO 字符串。未达到上限时，`retryAt` 为 `null`。停用外发时，`blocked` 为 `true`，`retryAt` 为 `null`。用量接口不返回密钥或 Google 项目账单。

[报价预览](../src/orders/TranslationPreview.tsx)显示今日和本月用量，未设上限时显示“不限次数”，达到上限时提示恢复时间或暂停状态。成员可读取用量。Gemini 密钥由后端管理，网页不提供读取或修改入口。备用翻译设置见[翻译服务说明](GEMINI-TRANSLATION.md)。

## 本地验证

验证脚本仅创建合成数据，不调用真实 Gemini。集成脚本创建新的 PostgreSQL 集群和数据库，并采用随机端口。脚本停止自己的 PostgreSQL 进程。脚本不使用默认业务端口。

1. 运行 `node --experimental-strip-types --test server/translation-budget.test.ts tests/translation-budget/unit.test.ts`，同时检查独立日上限与额外限额。
2. 运行 `npm run build`。
3. 运行 `LC_ALL=en_US.UTF-8 npm test` 和 `npm run test:browser`，核对当前构建。

另有[独立集成脚本](../tests/translation-budget/run.ts)，用 `LC_ALL=en_US.UTF-8 QUOTE_OPEN_ACCESS=0 npm run test:translation-budget` 运行（第 72 行已按一期 Q18 规格对齐默认每日 200 次上限；此脚本不在 `npm run verify` 默认门禁中）。

集成脚本需要本机 PostgreSQL 17、PDF 渲染依赖及已有 Playwright 运行时。可用 `QUOTE_PG_BIN` 指定 PostgreSQL 的程序目录。

默认 `npm test` 的 Gemini 适配器单元测试模拟额度预留。测试对默认数据库连接池设置护栏；任何连接或查询都会抛错。真实额度读写仅在 `tests/translation-budget/run.ts` 的隔离数据库中验证。现有持久化测试自行创建隔离数据库，仅生成和删除自己的合成 UUID 目录。

计数检查覆盖并发最后额度、跨 UTC 日/月和行锁等待后的时间。故障检查覆盖独立进程重启、异常响应、请求取消和进程退出。流程检查覆盖缓存、部分译文保留、管理员与成员权限。次数耗尽后，脚本仍验证真实 PDF 的渲染与下载。受控 Gemini 响应只验证系统流程，不验证模型翻译质量。

集成脚本将本机证据写入 `.local/translation-budget-check/`。证据包含 `report.json`、设置页、预览页和停用提示截图，以及 `cached-at-limit.pdf`。此前的隔离回归日志 `regression.log` 保留。默认回归结果保存为 `npm-test-default.log`。本机证据不应提交到仓库。验证结果应以本次脚本退出码和报告为准。
