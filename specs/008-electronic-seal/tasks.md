# 任务清单：六期 · 电子印章

## 当前状态

2026-11-27 · 规格澄清完，计划写好，等一致性检查。

**输入**：`specs/008-electronic-seal/` 下的 spec.md、plan.md、quickstart.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改已有冻结测试；没传印章时所有单据输出逐字节不变；`src` 不引用 `tests/`；前端页面由 Claude 写，Codex 只写渲染、逻辑和测试。

## 格式：`[编号] [P?] [故事] 描述`

## 第 1 阶段：先锁住不能变的

- [ ] T001 保护测试：改动前，生成五份单据 × 正式 / 商务简约 / 东明经典（各版式实际支持的单据和语言）的 PDF 基准，测试逐字节比对；另做 ReportLab RGBA PNG `mask='auto'` 小试验，记进 plan.md 已核实事实

## 第 2 阶段：逻辑和渲染（Codex）

- [ ] T002 `src/seal-image.ts` 去白底纯函数 + `processSealFile`；样张放 `specs/008-electronic-seal/fixtures/`；单测覆盖白底、偏灰、偏黄、已透明、浅红边保留
- [ ] T003 数据：`CompanyProfile.seal`、订单 `stamp`，默认值、旧数据升级、服务端校验（seal 只收 PNG）；`src/features.ts` 加 `phase6`；配测试
- [ ] T004 渲染：`render.py` 的 `seal_image`、`SealOverlay`，按 plan.md 第 3 节表格盖章；`documents.ts`、`render-input.ts`、`pdf-api.ts` 传 `seal`，服务端报价单强制不盖；PDF 缓存随印章和勾选变化；配 `server/seal-pdf.test.ts`（有章：四份单据各版式含印章图像、页数不变、报价单无图；无章：T001 基准不变；phase6 关：不盖）

## 第 3 阶段：界面（Claude 写）

- [ ] T005 `CompanySettings.tsx` 印章栏（上传、棋盘格预览、替换、删除、提醒）；下载处“盖章”勾选（`OrderWizard.tsx` / `LiveQuotePreview.tsx`）；都接 `phase6`

## 第 4 阶段：验收和收尾

- [ ] T006 全量测试和镜像条件构建；`git diff --stat` 确认没碰禁改文件
- [ ] T007 本机实测（quickstart.md 两段式，第 1 轮）+ 回退演练（关 phase6）
- [ ] T008 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`、宪法分期表加六期（问 Yuri）、“以后再说”去掉电子印章；spec 验收表

## 先后关系

T001 → T002、T003（可并行）→ T004 → T005 → T006 → T007 → T008
