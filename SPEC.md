# Trade Kit · Spec

## 问题（Problem）

外贸业务员从报价跟进到发货，需要反复填写买卖双方、产品、金额与条款。成交范围或订单内容变化时，重复录入容易让客户拿到互相矛盾的单据。

## 范围（Scope）

- **包含**：公司、客户（独立 CRM）、产品库、术语与知识库，模板与电子印章，报价/成交/发货三阶段。由一张订单驱动报价单、形式发票（PI）、销售合同、商业发票（CI）与装箱单，正式版式支持中/越/英/西/德/法六种语言，支持对外展示与只读分享；并支持多平台外贸会话、Copilot、Bot 自动化与 Windows/macOS Electron 桌面端。
- **不含**：自动换汇、税费、百分比折扣、自定义公式、报关资料和英文直接填单。运行监控提案 `006` 暂停。

## 核心数据与状态归属（Core Data Shape & State Owners）

| 数据 | 唯一来源与归属 |
| --- | --- |
| 订单与金额 | `Quote`（`docType: 'order'`）表示订单。[单据视图](src/documents.ts)按单据筛选产品，[金额计算](src/domain.ts)统一取整汇总。前端页面、翻译、模板与 PDF 共用同一来源。 |
| 草稿与持久化 | 前端保留编辑草稿，服务端 [校验](server/validation.ts) 与 [存储](server/store.ts) 负责结构校验、版本冲突与 PostgreSQL 事务写入。公司、客户与模板为新单来源，旧单保留自身快照。 |
| PDF、翻译与分享 | 后台任务负责 PDF 渲染（`server/pdf/render.py`）与外文翻译（由 `server/translation-config.ts` 统一配置驱动，兼容回退）；正式导出以真实生成结果为准；历史 PDF 与只读分享保留生成当时内容。 |
| 会话、Bot 与桌面端 | [聊天](server/chat/)、[Bot](server/bots/) 与 [知识库](server/kb/) 共享 PostgreSQL 状态与版本化权限契约（`src/bot-types.ts`、`src/chat-types.ts`、`src/kb-types.ts`）；[桌面端](desktop/) 负责内置浏览器、本地队列、MCP 核心宿主与内嵌数据库守护。 |
| 前端分层 | 同构核心领域留在 `src/` 根部（与服务端共享），公共 UI/上下文/客户端在 `src/shared/`，各业务功能模块独立成目录（`orders/`、`crm/`、`templates/`、`overview/`、`products/`、`glossary/`、`settings/`、`share/`、`chat/`、`bots/`、`kb/`），应用外壳在 `src/app/`，模块化样式在 `src/styles/`。依赖严格单向，禁止循环。 |

## 不可破坏规则（Non-negotiable Invariants）

1. 报价单含仅报价产品，PI、CI 和装箱单只计成交产品；每单单币种，费用与折扣只计一次；销售合同由双方资料与条款驱动。
2. 旧多方案报价单（`docType` 为空）PDF 逐字节不变；保护四组冻结测试与 `tests/freeze/`；保留旧订单版式来源、`gemini-vi-v3` 策略、提示词与已确认固定译文；翻译和排版不得改变任何数字、型号与金额。
3. 默认免登录（`QUOTE_OPEN_ACCESS` 未设为 `0` 时共享工作区，选公司不提供权限隔离）；界面用短句白话；保存冲突、翻译或导出失败时保留输入并允许重试，正式导出不得假成功。
4. `ops/deploy/update.sh` 跟踪 `main`，合入或推送主分支可能触发上线；`server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql` 变更会暂停自动更新。合并、上线、触碰真实数据、改动固定译文或切换翻译服务商必须先获明确授权。

## 待决事项（Open Decisions）

- `server/private/` 下的翻译凭据与商业策略卡已于 v1.0 剥离 Git 跟踪（见 `.gitignore` 与 `.dockerignore`），生产环境统一由运行时配置卷与环境变量注入（见 [compose.yaml](compose.yaml) 与 [平台翻译配置](docs/PLATFORM-TRANSLATION.md)）。
- 业务需求变更经用户确认后，同步更新本页与[现行需求](docs/REQUIREMENTS.md)；不得为迁就实现反改规格。

[执行规则](AGENTS.md) · [模块导航](docs/README.md) · [开发与实测](docs/DEVELOPMENT.md)
