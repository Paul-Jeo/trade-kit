# 任务清单：六期 · 电子印章

## 当前状态

2026-11-27 · T001–T007 完成。374/374，镜像条件构建通过。本机实测（证据 ~/agent-tasks/T20261127-02/evidence/round1、round2）：第 1 轮因指令把合同语言写成“中文”（合同只有中外对照）卡住，Claude 本人补看中英合同盖章正确；第 2 轮 P1–P3、S1–S6 全过。回退由自动测试覆盖（phase6 关时不盖）。T008 文档、宪法已更新（Yuri 同意）。2026-11-27 16:05 推送 19fa6af（上线前线上数据备份 .local/backups/live-before-phase6-20261127-1605.json），16:07 线上换成新版（assets/index-BA9gAAmX.js，含“公司印章”），首页和 /api/state 200。全部完成。

**输入**：`specs/008-electronic-seal/` 下的 spec.md、plan.md、quickstart.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改已有冻结测试；没传印章时所有单据输出逐字节不变；`src` 不引用 `tests/`；前端页面由 Claude 写，Codex 只写渲染、逻辑和测试。

## 格式：`[编号] [P?] [故事] 描述`

## 第 1 阶段：先锁住不能变的

- [x] T001 保护测试：改动前，生成五份单据 × 正式 / 商务简约 / 东明经典（各版式实际支持的单据和语言）的 PDF 基准，测试逐字节比对；另做 ReportLab RGBA PNG `mask='auto'` 小试验，记进 plan.md 已核实事实

## 第 2 阶段：逻辑和渲染（Codex）

- [x] T002 `src/seal-image.ts` 去白底（plan.md 第 2 节：已透明不动、颜色转透明、估纸色）+ `processSealFile`；样张放 `specs/008-electronic-seal/fixtures/`；单测覆盖白底、偏灰、偏黄、已透明（浅红半透明边不变）
- [x] T003 数据：`CompanyProfile.seal`、订单 `doc.stamp`（订单白名单也要收），默认值、服务端校验（缺失视同空串，非空只收 PNG；旧草稿保存不 400）、复制订单清掉 `stamp`；`sealCompanyId` 匹配规则（plan.md 1.1）；`src/features.ts` 加 `phase6`；配测试
- [x] T004 渲染和传递：`render.py` 的 `seal_image`、`SealOverlay`，按 plan.md 第 3 节锚在卖方签字线；印章进资源库、任务存 `sealHash`、worker 只按哈希取图、请求带 `sealHash` 核对、下载不走浏览器缓存、下载全部同一枚章（plan.md 第 4 节 1–7）；配 `server/seal-pdf.test.ts`（有章：四份单据各版式含印章图像、坐标在卖方栏内、页数不变、报价单无图；无章：T001 基准不变；phase6 关：不盖；同版本加章/换章/删章不 409、译文不变）和 `src/order-export.test.ts` 换章重试用例

## 第 3 阶段：界面（Claude 写）

- [x] T005 `CompanySettings.tsx` 印章栏（上传、棋盘格预览、替换、删除、提醒）；下载处“盖章”勾选（`OrderWizard.tsx` / `LiveQuotePreview.tsx`）；都接 `phase6`

## 第 4 阶段：验收和收尾

- [x] T006 全量测试和镜像条件构建；`git diff --stat` 确认没碰禁改文件
- [x] T007 本机实测（quickstart.md 两段式，第 1 轮）+ 回退演练（关 phase6）
- [x] T008 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`、宪法分期表加六期（问 Yuri）、“以后再说”去掉电子印章；spec 验收表

## 先后关系

T001 → T002、T003（可并行）→ T004 → T005 → T006 → T007 → T008
