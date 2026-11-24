# 任务清单：四期 · 订单分“报价、成交、发货”三个阶段

## 当前状态

2026-11-25 · T001–T002 已实现。4 组老订单保护测试在实现前通过，10 项阶段测试通过。类型检查和构建通过。全量测试有 3 项受沙箱限制，PostgreSQL 无法启动。T001 待补验开放访问冻结测试。下一步由 Claude 审查并接入界面（T003–T006）。上线待 Yuri 确认。

**输入**：`specs/005-order-stages/` 下的 spec.md、plan.md、quickstart.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改冻结测试；不改 PDF 和翻译；前端页面由 Claude 写，Codex 只写数据、逻辑和测试。

## 格式：`[编号] [P?] [故事] 描述`

- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：先锁住不能变的

- [ ] T001 保护测试：没有 `doc.stage` 的老订单五份单据视图（`documentView`）、`orderRequirements`、`orderProblems` 和现在逐项相同；冻结测试全过

## 第 2 阶段：阶段模块（Codex）

- [x] T002 `src/order-stage.ts`（plan.md 第 1 节全部函数，含 `stageNewRow`、`setBought`）；`createOrder` 写 `stage:'quote'`；`copyOrder` 按开关回到报价；`server/validation.ts` 校验 `doc.stage`；配 `src/order-stage.test.ts`（含 F-02 计数、F-04 模板和客户、F-05 全仅报价、F-06 三条新增入口、F-08 开关关时复制不变）

## 第 3 阶段：界面（Claude 写）

- [ ] T003 侧栏按三段分组、阶段条、待填数字按阶段
- [ ] T004 买方、产品、条款三步按阶段收起（折叠而非删除），去掉“仅报价”勾选，没买的产品淡显
- [ ] T005 推进和退回：【客户下单了】勾选弹窗、【准备发货】、退回；打开后面阶段单据的提示
- [ ] T006 `src/features.ts` 加 `phase4` 开关，接到侧栏、各步和推进按钮

## 第 4 阶段：验收和收尾

- [ ] T007 全量测试和构建；`git diff --stat` 确认没碰禁改文件
- [ ] T008 本机实测（quickstart.md 两段式，第 1 轮）+ 回退演练
- [ ] T009 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`；spec 验收表

## 先后关系

T001 → T002 → T003–T006 → T007 → T008 → T009
