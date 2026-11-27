# 任务清单：五期 · 英西德法的销售合同

## 当前状态

2026-11-27 · T001–T006 完成，T007 文档已更新（宪法分期表等 Yuri 同意）。本机实测 2 轮（证据 ~/agent-tasks/T20261127-01/evidence/round1.md、round2.md）：第 1 轮因验收库公司资料没有英文名称地址受阻（环境问题）；第 2 轮四种语言合同、改译文、下载全部都过，发现外语合同文件名一律写成“中越对照”，已修（0bafe75）并用接口复核为“中英对照”。回退演练（Claude 本人用接口做）：关 phase5 后新建外语合同被拒，开回后恢复。353/353。2026-11-27 11:15 推送 1ac782a（上线前线上数据备份 .local/backups/live-before-phase5-20261127-1115.json），11:19 线上换成新版（assets/index-DMrOLYpr.js），首页和 /api/state 200。全部完成。

**输入**：`specs/007-foreign-contracts/` 下的 spec.md、plan.md、quickstart.md、contract-clauses.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改冻结测试；中越合同和其他四份单据输出不变；`src` 不引用 `tests/`；前端页面由 Claude 写，Codex 只写渲染、逻辑和测试。

## 格式：`[编号] [P?] [故事] 描述`

- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：先锁住不能变的

- [x] T001 保护测试：改动前生成越南语合同（正式、东明经典各一份）PDF 基准，测试逐字节比对；`render-input` 合同 + 越南语输入深比较不变

## 第 2 阶段：渲染和逻辑（Codex）

- [x] T002 `render.py` 新增外文合同（plan.md 第 1 节），读 `contract-clauses.json`；`render-input.ts`、`pdf-api.ts` 放开四种语言；配 `server/foreign-contract-pdf.test.ts` 和 JSON 自检
- [x] T003 `localization.ts` 合同可填项、补充条款、备注收进四种语言翻译；`order-preview.ts`、`order-export.ts` 放开；`src/features.ts` 加 `phase5`；配测试

## 第 3 阶段：界面（Claude 写）

- [x] T004 `LiveQuotePreview.tsx` 语言下拉和提示、`OrderWizard.tsx` 下载按钮文字、`TemplateEditor.tsx` 合同徽标；都接 `phase5`

## 第 4 阶段：验收和收尾

- [x] T005 全量测试和镜像条件构建；`git diff --stat` 确认没碰禁改文件
- [x] T006 本机实测（quickstart.md 两段式，第 1 轮）+ 回退演练
- [x] T007 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`、宪法分期表（问 Yuri）；spec 验收表

## 先后关系

T001 → T002 → T003 → T004 → T005 → T006 → T007
