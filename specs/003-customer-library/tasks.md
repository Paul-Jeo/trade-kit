# 任务清单：三期 · 客户资料库

## 当前状态

2026-11-24 · 澄清完成（第 1 轮 5 题，都按推荐）；计划、验收步骤、任务清单已写。一致性检查（run 619）8 条：采纳 F02、F04、F06、F07、F08 改进计划和任务；F01、F05 按二期已定规则；F03 不成立（提交由 Claude 做是 Yuri 定的规矩）。T001–T004 完成（客户数据、校验、旧保存保留客户、地址按客户记住和数字检查；327/327）。T005–T009 完成（客户页、买方区选客户/存为客户/存回/换客户/解除关联、术语页客户地址、phase3 开关；327/327，构建通过）。T010 本机实测第 1 轮（run 622）10 步全部通过（第 3 步从译文记录确认地址复用，2 次翻译是其他 11 项内容）；实测中“保存已暂停”查到一处原因并修好（选客户等操作用渲染时的旧订单副本覆盖，bcecb59），单标签页复测选客户、存为客户、停用恢复都正确保存；术语页长文本换行。回退演练通过。T011 文档已更新。2026-11-24 已上线（2646120；上线前线上数据备份在 .local/backups/live-before-phase3-20261124-2030.json）。

**输入**：`specs/003-customer-library/` 下的 spec.md、plan.md、quickstart.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改冻结测试；前端页面由 Claude 写，Codex 只写数据、后端和测试。

## 格式：`[编号] [P?] [故事] 描述`

- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：先锁住不能变的

- [x] T001 保护测试：没有 `customers`、`customerPick`、`doc.language` 的旧工作区照常校验通过；没选客户的订单翻译字段和 PDF 输入不变（买方地址不带 `customerId`）；预览默认语言在没有 `doc.language` 时和现在一样

## 第 2 阶段：数据和后端（Codex）

- [x] T002 [US1] `src/domain.ts` 加 `Customer`、`Data.customers`、`TradeDocument.customerPick`、`TradeDocument.language`；新文件 `src/customers.ts`（plan.md 第 1 节全部函数）配 `src/customers.test.ts`：同名判断、选进订单、改动项、存回只写勾选项、冲突识别、停用恢复、按客户找订单
- [x] T003 [US1] `server/validation.ts`：客户、`customerPick`、`doc.language` 校验，配测试（坏数据被拒、旧数据通过）；`server/store.ts` 整份保存省略 `customers` 时保留已有客户，配测试（先存客户，再用当前版本号保存不带 `customers` 的工作区，客户仍在）
- [x] T004 [US2] 地址外文记忆（plan.md 第 2 节）：术语 scope `customer`；`src/localization.ts` 买方地址带 `customerId`；`server/localization-service.ts` 命中不计次、翻完和手改写回；配测试在 `server/glossary-translation.test.ts`：同一客户第二张订单地址零请求、手改成为下次译文、没选客户的订单不记忆；术语页修改、恢复客户地址译法做数字检查（`src/glossary.ts` 的 `edit`/`restore` 对 customer 条目调用 `numericIdentity`，数字不一致抛错），读到数字不一致的条目不复用

## 第 3 阶段：前端（Claude 写）

- [x] T005 [US3] 客户页面：列表、搜索、新建（同名提示）、修改、停用恢复、详情里的订单列表
- [x] T006 [US1] 订单买方步骤：从客户资料选、存为客户、存回客户资料（逐项、冲突）；关联客户显示和换客户、解除关联；有金额时不改币种；预览默认语言取 `doc.language`
- [x] T007 [US2] 术语页范围筛选加“客户”
- [x] T008 `src/features.ts` 加 `phase3` 开关，接到导航、路由、买方步骤按钮和术语页客户条目；配测试

## 第 4 阶段：验收和收尾

- [x] T009 全量测试和构建；`git diff --stat` 确认没碰禁改文件
- [x] T010 本机实测（quickstart.md 两段式，第 1 轮）
- [x] T011 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`；spec 验收表状态更新

## 先后关系

- T001 → T002 → T003 → T004；T005–T008 在 T002 之后（T007 在 T004 之后）；T009 在全部实现之后；T010 在 T009 之后

## 派活说明

- 一条写入线：Codex 按顺序做 T001–T004；Claude 读 diff、沙箱外跑测试、提交。
- 写代码的一方不推送、不切换分支。
