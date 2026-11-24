# 任务清单：二期 · 产品库、参数表、术语、数字按语言书写

## 当前状态

2026-11-24 · 规格澄清完成（两轮 11 题）；一致性检查（run 606）8 条问题已改进计划和任务：图片不设上限、共图分组和并排规格、超长块续页、术语历史全留、存回只写改动并查冲突、术语变更刷新旧单、记忆先于 600 项上限、向前回退。T001–T003 完成（数字按语言书写，沙箱外 279/279）。T004–T006 完成（产品库、术语数据和校验，293/293）。T007 完成（翻译接入记忆和术语，303/303）。T010–T012 前端完成。T008–T009 完成（参数表版式 PDF，六种语言，309/309）。T013 完成（模板编辑里报价单可选参数表）。T014 通过（309/309，禁改文件未动）。T015 本机实测两轮通过（第 2 轮用真翻译 14 次；补了库产品品名和规格也按产品记住，311/311）；钻机类四语术语已固定；回退演练（总开关）通过。T016 文档已更新。2026-11-24 已上线（3bfdd47），钻机术语 116 条已导入线上（上线前线上数据备份在 .local/backups/live-before-phase2-20261124-1753.json）。

**输入**：`specs/002-product-library-spec-table/` 下的 spec.md、plan.md、quickstart.md

**硬约束**：不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改冻结测试；前端页面由 Claude 写，Codex 只写数据、后端、PDF 和测试。

## 格式：`[编号] [P?] [故事] 描述`

- 编号格式 `T001` 和勾选框 `- [ ]` 是 Spec Kit 命令识别用的，不要改

## 第 1 阶段：准备

- [x] T001 基线：`npm run build`，沙箱外 `LC_ALL=en_US.UTF-8 npm test`，通过数记进 `specs/002-product-library-spec-table/验收记录.md`（新建）

## 第 2 阶段：先锁住不能变的

- [x] T002 [US1] 保护测试：现有订单的中文、越南语五份单据 PDF 文字和页数在本期前后一致（新测试文件 `server/phase2-guard.test.ts`，用 `tests/freeze/` 现有样本订单）；旧报价单、越南语冻结测试不改

## 第 3 阶段：数字按语言书写（US1，Codex）

- [x] T003 [US1] `server/pdf/render.py` 加 `num()`，正式版式里所有金额、数量、合计、箱数体积重量改走它（plan.md 第 1 节列的行号，以及同类写法全部搜出来）；配测试 `server/number-format.test.ts`：英、德、西、法四种的单价、合计、费用、装箱单数量字符串；VND 无小数

## 第 4 阶段：数据和后端（US2、US3，Codex）

- [x] T004 [US2] 类型：`src/domain.ts` 加 `LibraryProduct`、`ParamRow`、`Data.productLibrary`、`Product.libraryId/params/images/printImages`；`src/product-library.ts`（新）及 `Variant`、`Product.block/variantOf/picked`；纯函数：新建、复制、停用、恢复（每次保存 version+1）、选入订单（深复制，带规格的插入几行同组）、合块拆块、存回产品库（只写相对 picked.snapshot 改过的字段，库已改的同字段列为冲突、默认保留库值）、选印图（最多 3 张，默认第一张）；配测试 `src/product-library.test.ts`（含 51 张图入库印 3 张、选入后库价改 1600 再存回参数不会把价改回 1500）
- [x] T005 [US2] 后端：`server/validation.ts`、`server/store.ts` 白名单和校验加 `productLibrary` 及订单新字段（上限见 plan.md；图片张数不设上限）；配测试写进现有校验测试
- [x] T006 [US3] 数据：`Data.glossary`、`GlossaryEntry`、`glossaryRevision` 及纯函数（查、写、改、历史全部保留、分页读、恢复任一条）放 `src/glossary.ts`（新），配测试
- [x] T007 [US3] 翻译接入：`server/localization-service.ts`、`src/localization.ts` 里参数名和值进翻译字段；先查产品记忆、再查通用术语、查到的不调用翻译不计次；翻完和手改的写回记忆；越南语 `fixed` 优先级不变；入口顺序按 plan.md 第 3 节（fixed → 产品记忆 → 术语 → 剩余才计 600 项和每日额度，超 600 分批）；订单译文记下所用术语 revision，出 PDF 前刷新变过的术语，`glossaryRevision` 进 PDF 缓存键（`server/render-service.ts`）；配测试：第二张订单同产品同语言翻译调用为零；参数超 600 项全部命中记忆能出单；改术语后同一订单重出用新译法、手改过的不被覆盖

## 第 5 阶段：参数表版式（US4，Codex）

- [x] T008 [US4] 模板版式加 `paramSheet`（只用于报价单），校验接上；`server/render-input.ts` 把参数、印图、block、variantOf 带进 PDF 数据
- [x] T009 [US4] `server/pdf/render.py` 新写 `render_param_sheet`（plan.md 第 4 节）；配测试 `server/param-sheet-pdf.test.ts`：照样本完整结构（共图块、6″｜7″ 并排各自价格、小计 50,335）抽文字核对；无截断；能放进一页的块不拆；150 行参数续页不丢行、续页重复品名和列头；无参数行只印名价；六种语言能出、数字格式对

## 第 6 阶段：前端（Claude 写）

- [x] T010 [US2] 产品库页面：列表、搜索、编辑（基本信息、多图排序、参数行增删排序、并排规格）、停用恢复
- [x] T011 [US2] 订单产品步骤：从产品库选（含规格）、产品卡片显示参数、合块拆块、选要印的图（最多 3 张）、存回产品库（列出改动和冲突，逐项确认）
- [x] T012 [US3] 术语页面：语言和范围筛选、搜索、修改、历史（分页）、恢复
- [x] T013 [US4] 模板编辑里报价单版式加“参数表”

## 第 7 阶段：验收和收尾

- [x] T014 全量测试和构建；`git diff --stat` 确认没碰禁改文件
- [x] T015 本机实测（派 computer，按 quickstart.md 两段式，第 1 轮）
- [x] T016 更新 `docs/STATUS.md`、`docs/USER-GUIDE.md`；spec 验收表状态更新
- [ ] T017 [P] 向前回退提交（关二期入口、保留数据兼容）写好放在分支上不合；本机测试库演练：写二期数据 → 推回退 → 能保存出单 → 推修好的版本 → 数据还在（plan.md“上线和回退”）
- [ ] T018 上线（等 Yuri 同意）
