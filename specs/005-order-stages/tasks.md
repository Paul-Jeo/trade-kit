# 任务清单：四期 · 订单分“报价、成交、发货”三个阶段

## 当前状态

2026-11-25 · 全部完成。T008 本机实测第 1 轮（run 627，独立验收库 trade_kit_restore_phase4）写入 7 项全部通过；老订单预检改由我用推断函数跑全部 13 张无阶段老订单，发现税号会被误当成交依据（客户资料自动带入），已修（dd2d244）；回退演练通过（关时回到四步和仅报价，再次下单保留原标记）。T009 文档已更新。341/341。2026-11-25 已上线（74a6041；第一次推送 d350396 因镜像构建排除了 tests/ 而构建失败，测试数据移进 src 后重推；上线前线上数据备份在 .local/backups/live-before-phase4-20261125-1040.json）。

**输入**：`specs/005-order-stages/` 下的 spec.md、plan.md、quickstart.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改冻结测试；不改 PDF 和翻译；前端页面由 Claude 写，Codex 只写数据、逻辑和测试。

## 格式：`[编号] [P?] [故事] 描述`

- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：先锁住不能变的

- [x] T001 保护测试：没有 `doc.stage` 的老订单五份单据视图（`documentView`）、`orderRequirements`、`orderProblems` 和现在逐项相同；冻结测试全过

## 第 2 阶段：阶段模块（Codex）

- [x] T002 `src/order-stage.ts`（plan.md 第 1 节全部函数，含 `stageNewRow`、`setBought`）；`createOrder` 写 `stage:'quote'`；`copyOrder` 按开关回到报价；`server/validation.ts` 校验 `doc.stage`；配 `src/order-stage.test.ts`（含 F-02 计数、F-04 模板和客户、F-05 全仅报价、F-06 三条新增入口、F-08 开关关时复制不变）

## 第 3 阶段：界面（Claude 写）

- [x] T003 侧栏按三段分组、阶段条、待填数字按阶段
- [x] T004 买方、产品、条款三步按阶段收起（折叠而非删除），去掉“仅报价”勾选，没买的产品淡显
- [x] T005 推进和退回：【客户下单了】勾选弹窗、【准备发货】、退回；打开后面阶段单据的提示
- [x] T006 `src/features.ts` 加 `phase4` 开关，接到侧栏、各步和推进按钮

## 第 4 阶段：验收和收尾

- [x] T007 全量测试和构建；`git diff --stat` 确认没碰禁改文件
- [x] T008 本机实测（quickstart.md 两段式，第 1 轮）+ 回退演练
- [x] T009 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`；spec 验收表

## 先后关系

T001 → T002 → T003–T006 → T007 → T008 → T009
