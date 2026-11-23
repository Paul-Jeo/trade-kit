# 任务清单：模板管理

## 当前状态

2026-11-23 · **已上线**：124cdb3 经 Yuri 同意推到 `origin/codex/bilingual-local-v1`（沙箱外 269/269、构建通过），线上页面已换成新构建。之后修正：订单日期统一按北京时间（Asia/Shanghai），合入主文件夹遗留的时区修复和 db.sh 小修，270/270 通过，只在本机提交、未推送。还剩：T014 照机械客户甲样本计时配模板（等 Yuri）。

<details><summary>上一条状态</summary>

2026-11-19 · T001–T013、T015 演练完成：自动测试 269/269，本机界面实测第 1–13 步通过，升级和回退演练通过（验收记录.md）。等 Yuri 的事：① T014 照机械客户甲样本计时配模板；② 上线——推到 `origin/codex/bilingual-local-v1`。

</details>

**输入**：`specs/004-company-templates/` 下的 spec.md、plan.md、quickstart.md

**测试**：这一期不写外部系统、不改权限，按协作规则让测试和实现一起交；只有“旧单不变”的保护测试已经锁住，不许改。

## 格式：`[编号] [P?] [故事] 描述`

- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：准备

- [x] T001 基线：先 `npm run build`，再沙箱外 `LC_ALL=en_US.UTF-8 npm test`，通过数记进 `specs/004-company-templates/验收记录.md`（新建）

## 第 2 阶段：基础（数据、升级、出单路径）

- [x] T002 类型和预置模板，在 `src/domain.ts`、`src/company-templates.ts`（新）：`CompanyTemplate`、`DocTemplate`、`BankAccount`、`Data.companyTemplates`、`CompanyProfile.banks`/`defaultTemplateId`、`Quote.companyTemplate`、`TradeDocument.templates`/`title`/`packingColumns`（字段照 plan.md“数据结构”）；两份预置模板写在代码里，外观等于现有“正式”“东明经典”；新建、复制、改名、设默认、停用、恢复的纯函数；模板校验规则（plan.md“接口”）。配测试 `src/company-templates.test.ts`（FR-001–FR-005、FR-011）
- [x] T003 升级，在 `src/company-templates.ts`、`src/companies.ts`：按 plan.md“升级”1–3 实现，只加不删、可重复；新建公司自动带默认模板。配测试：升级后模板内容等于原公司资料和合同默认值；跑两遍不变；原字段都在（FR-009、FR-012）
- [x] T004 后端校验和白名单，在 `server/validation.ts`、`server/store.ts`：加 `companyTemplates`、`banks`、`defaultTemplateId`、订单的 `companyTemplate` 和 `doc.templates`；规则同 T002。配测试写在现有校验测试文件里
- [x] T005 出单路径，在 `src/documents.ts`：`createOrder` 用模板（plan.md“出单”第 1 条，`q.template` 只写 layout、accent、logo，F1；停用账号不拷，F8）；新增 `documentTemplate(order, type)`，并让 `server/render-input.ts`、`server/pdf-api.ts`、`src/pdf-client.ts` 缓存键、预览页语言选项、批量下载都改读它（F2）；`documentView` 按单据种类盖模板；没有公司模板的订单输出和现在完全相同。配测试 `src/documents.test.ts`：模板外观、标题、栏目、条款、账号进了单据数据；单独换装箱单只影响装箱单；跨版式单换两个方向都对；横向大字号模板的订单能保存（不报 409）；旧订单的单据数据不变（FR-006、FR-007）
- [x] T006 PDF 改动，在 `server/pdf/render.py`：只在单据带 `_companyTemplate` 标记时生效——“正式”版式的纸张方向、页边距、字号；内置栏目改名；自定义标题；`_labels` 查名称；装箱单栏目可配（plan.md“出单”第 3 条，F3）。配测试 `server/company-template-pdf.test.ts`：横向大字号的页面尺寸对；“规格与配件”改名“参数”后提取文字是“参数”；自定义标题和栏目在中、越、英、德出对；装箱单少栏目时正常；`server/legacy-pdf-freeze.test.ts`、`server/vietnamese-freeze.test.ts` 不改、仍通过（FR-014）

**检查点**：数据、升级、出单都能用代码测到；界面还没改

## 第 3 阶段：用户故事 1、3 - 存模板、配模板、出单时选（P1、P2）

- [x] T007 两个新接口，`server/template-labels-api.ts`、`server/template-preview-api.ts`（新）注册进现有中间件：自定义名称翻译（走 `translateBatch` 和每天上限，失败和到上限返回白话）；只预览的 PDF 接口（不写数据库、不登记任务和导出记录，F4）；后端保存模板时检查人工外文名称的数字（`numericIdentity`，F7）。配测试：翻译正常、上限、失败、不覆盖人工改过的；预览前后订单历史、PDF 任务、导出记录行数不变；数字不同的人工名称被拒（FR-010、FR-013、FR-016）
- [x] T008 模板管理页和模板编辑页，在 `src/TemplateSettings.tsx`（重写）、`src/TemplateEditor.tsx`（新）、`src/App.tsx`：plan.md“界面”前两条；示例订单写在代码里（虚构公司和产品）；预览沿用现有 PDF 预览组件；预览走 T007 的只预览接口；外文名称可看可改、“还没翻译”和“再翻一次”；停用账号标“已停用”；两人同时改走现有冲突提示（FR-002、FR-003、FR-008、FR-010、FR-013、FR-017）
- [x] T009 公司资料页，在 `src/CompanySettings.tsx`：去掉外观、默认语言、默认条款；收款账号可加多个、能停用不能删；模板管理页顶部说明一句“外观、默认条款和收款账号都在模板里设置”（FR-009、FR-011）
- [x] T010 订单页，在 `src/OrderWizard.tsx`（及 `src/TemplateSettings.tsx` 的 `OrderColors` 删去）：新建订单选模板（默认选中默认模板）；订单里“这张订单用的模板”可换（整套换时单独换过的一起换回，提示一句）；预览页默认语言取模板的；模板有更新时显示“换成最新”，只换外观；订单收款账号为空（模板账号已停用）时出单前提示换账号（FR-005–FR-008、FR-017）
- [x] T011 [P] 订单里的自定义栏目名不再每单翻译，在 `src/localization.ts`：有公司模板的订单跳过栏目名，用模板里的外文；旧订单照旧。配测试在 `src/localization.test.ts`（FR-010、SC-007）
- [x] T012 跑全部测试和构建，按 quickstart.md 第 2 节第 1–13 步本机实测一轮，结果和截图路径写进 `验收记录.md`

## 第 4 阶段：收尾

- [x] T013 [P] 文档：`docs/USER-GUIDE.md`（模板管理、出单选模板、单独换、换成最新、收款账号）、`docs/STATUS.md`、`docs/TRADE-DOCUMENTS.md`；新踩的操作坑写进 `AGENTS.md`
- [ ] T014 SC-004 计时实测（照机械客户甲样本配模板），由主会话和 Yuri 做
- [x] T015 上线前用本机数据备份演练升级和回退（quickstart.md 第 3 节、plan.md“上线和回退”）；上线由 Yuri 本人推到 `origin/codex/bilingual-local-v1`

## 先后关系

- T001 → T002 → T003 → T004 → T005 → T006 → T007 → T008 → T009 → T010；T011 可在 T005 之后穿插；T012 在 T010、T011 之后
- 第 4 阶段在 T012 通过后

## 派活说明

- 默认一条写入线：派 Codex（`agent run <任务号> code`）按顺序做 T001–T013；Claude 读 diff、跑测试（沙箱外）。
- 写代码的一方不推送、不切换分支；本机提交由 Claude 做。
- 不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改 `server/legacy-pdf-freeze.test.ts`、`server/vietnamese-freeze.test.ts`、`tests/freeze/`；不改越南语翻译提示词。
