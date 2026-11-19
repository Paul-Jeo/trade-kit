# 实施计划：模板管理

**分支**：`claude/great-pasteur-2f006e` | **日期**：2026-11-19 | **规格**：[spec.md](spec.md)

调研、数据结构、接口约定都并在本文件里（规模不大）。验证步骤见 [quickstart.md](quickstart.md)。

## 摘要

每家公司存多份“公司模板”，一份管一整套五份单据：整套共用的外观（版式、颜色、标志、字号、页边距、纸张、默认语言、收款账号），加上每种单据各自的标题、产品表栏目和默认文字。订单新建时拷一份模板快照；某一种单据可以单独换成另一份模板的快照。出 PDF 时，在现有的 `documentView`（把订单变成某一种单据）里把这一种单据该用的模板设置“盖”到单据数据上，PDF 程序只多认三样东西：自定义标题、自定义栏目（含装箱单）、自定义名称的外文译法。

全部数据放进现有的整块工作空间数据和订单数据里，不改数据库表、不改 `compose.yaml`，推送后线上能自动更新。

## 技术背景

**语言和版本**：TypeScript（React + Vite 前端，Node.js 24 后端）；Python 3 + ReportLab 生成 PDF。不引入新依赖。

**数据存在哪**：PostgreSQL 17 现有的 `workspace_state`（整块数据）和订单表。不改表。

**怎么测试**：先 `npm run build`，再 `LC_ALL=en_US.UTF-8 npm test`（要在沙箱外跑，测试会自己起 PostgreSQL；沙箱里会报 `shmget: Operation not permitted`）。

**规模**：几家公司，每家几份到十几份模板。

## 宪法检查

| 宪法条款 | 这一期怎么守 |
|---|---|
| 第一条 引用协作规则 | 照做：派 Codex 写、Claude 审，一致性检查派 plan-review |
| 第二条 白话界面 | 新界面文字白话，不出现“模板快照”“覆盖”等词；界面上叫“这张订单用的模板”“单独换这份单据的样子” |
| 第三条 旧多方案报价单 PDF 逐字节不变 | 旧多方案报价单不经过 `documentView`，不用公司模板；`server/legacy-pdf-freeze.test.ts` 必须一直通过 |
| 越南语单据不变（一期 FR-013） | 没有公司模板快照的订单走原路径；`server/vietnamese-freeze.test.ts` 必须一直通过 |
| 改数据库结构要先问 | 不改 |

## 已核实事实（读代码得到，2026-11-19）

| 事实 | 位置 |
|---|---|
| 订单出某一种单据时，先由 `documentView(order, type)` 生成这一种单据的数据，再交给 PDF 程序；这里是盖上单张模板的地方 | `src/documents.ts:82` |
| 新建订单在 `createOrder` 里把公司的 `layout`、`accent`、`logo` 拷进 `q.template`，条款从公司 `defaults` 和合同默认值来 | `src/documents.ts:43–60` |
| PDF 的“正式”版式：标题来自 `MODERN_TITLES[docType]`（中、英、越）和 `FORMAL_TITLES[language][docType]`（英西德法），写死 | `server/pdf/render.py:888–927` |
| 产品表栏目来自订单 `schemes[0].productColumns`（五份单据共用一套）；装箱单栏目写死 | `server/pdf/render.py:1040–1060` |
| 栏目名和固定文字按语言查 `FORMAL_FOREIGN` / `VI_LABELS` 表；表里没有的名字原样印出 | `server/pdf/render.py:583–615`、`render.py:77` |
| 字号、页边距、图片大小、栏宽、纸张方向已能由 `template.layoutOptions` 和 `template.paper` 控制 | `server/pdf/render.py:1256–1267` |
| 订单里自定义栏目名现在是每单交给翻译服务翻（`字段标签`） | `src/localization.ts:107` |
| 翻译服务入口 `translateBatch(fields, signal, language)`，会先过每天 200 次的预留 | `server/gemini.ts:119`、`server/translation-budget.ts` |
| 整块数据里允许的键在后端白名单里，新加的键要一起加 | `server/validation.ts:259–265`、`server/store.ts:181–186` |
| 工作空间整块数据保存有修订号，冲突时提示“内容已被别人改过” | `server/store.ts` |
| 旧的全局 `Data.templates` 是前期一多方案报价单的模板，和本期的公司模板不是一回事，不动 | `src/templates.ts` |

## 设计

### 数据结构

**公司模板**（新，存在 `Data.companyTemplates` 列表里）：

| 中文名 | 程序里的名字 | 说明 |
|---|---|---|
| 编号 | `id` | 随机编号 |
| 所属公司 | `companyId` | 预置模板不存在数据里，写在代码中，编号 `preset-formal`、`preset-dongming` |
| 名称 | `name` | 不能空，同一公司内不重名 |
| 修订号 | `revision` | 每次保存加 1，用来判断“模板有更新” |
| 是否停用 | `disabled` | 默认模板不能停用 |
| 版式 | `layout` | `formal` 或 `dongming`；以后二期加参数表版式 |
| 颜色 | `accent` | |
| 标志 | `logo` | 图片编号，可空 |
| 版面 | `layoutOptions` | 沿用现有 `fontSize`、`margin`；`paper` 横或竖 |
| 默认语言 | `language` | `dongming` 版式只能 `zh`、`vi` |
| 收款账号 | `bankId` | 指向公司资料里的一个收款账号，可空 |
| 交易默认值 | `trade` | 贸易条款、付款方式、交货期 |
| 合同默认值 | `contract` | 沿用现有 `ContractDefaults` |
| 每种单据 | `docs` | 五种单据各一份：`title`（中文，空 = 系统原标题）、`columns`（栏目列表：键、中文名、是否显示，顺序即排列顺序；装箱单用装箱栏目）、`terms`（默认条款和备注，若干行） |
| 外文名称 | `labels` | 自定义标题和栏目名的五种外文：`{中文: {vi|en|es|de|fr: {text, manual}}}` |

**公司资料**（改）：新增 `banks`（收款账号列表：编号、名称、收款人、账号、银行、SWIFT、银行地址、是否停用）、`defaultTemplateId`。原有 `bank`、`layout`、`accent`、`logo`、`language`、`defaults` 字段保留在数据里不删（只加不删），界面不再编辑。

**订单**（改）：新增 `q.companyTemplate`（建单时所用模板的整份拷贝）和 `q.doc.templates`（单独换过的单据：`{单据种类: 模板拷贝}`）。原有 `q.template` 继续保存（旧订单和多方案报价单用），建单时由公司模板算出。

### 升级（打开数据时自动做，可重复，只加不删）

1. 每家公司没有 `banks` 时，用原有 `bank` 生成第一个账号，名称“收款账号”。
2. 每家公司没有自己的模板时，用它现有的 `layout`、`accent`、`logo`、`language`、`defaults`、合同默认值（`documentSettings.contract`）、第一个收款账号生成一份模板，名称“标准”，设为默认。
3. 新建公司时同样自动生成一份，来源是预置“正式”。

### 出单

- `createOrder`：取当前公司默认模板（或用户选的），拷进 `q.companyTemplate`；交易默认值、条款、合同默认值、收款账号拷进订单（之后每单能改）。`q.template` 只照现在的做法写 `layout`、`accent`、`logo` 三项（后端 `Store.freeze` 只放过这三项，见 `server/store.ts:114–125`），**不写** `layoutOptions`、`paper` 等版面设置，否则保存会报“订单模板内容与已发布模板不一致”（一致性检查 F1）。所选收款账号已停用时，不拷账号，订单上提示“请选一个可用的收款账号”（F8）。
- **每份单据用哪份模板、哪种版式，只在一个函数里算**：`documentTemplate(order, type)` 返回 `doc.templates[type] ?? companyTemplate`（没有就是 `undefined`，走旧路径）。PDF 生成（`server/render-input.ts`、`server/pdf-api.ts`）、前端缓存键（`src/pdf-client.ts`）、语言选项（`src/OrderWizard.tsx` 预览页、`layoutLanguages`）、批量下载都读它，不再各自用整张订单的版式（F2）。测试两个方向：整单“正式”、装箱单单换“东明经典”；整单“东明经典”、形式发票单换“正式”后能出英文。
- `documentView(order, type)`：这一种单据用的模板 = `doc.templates[type] ?? companyTemplate`；没有就走原路径（旧订单）。把模板的整套外观盖到 `v.template` 上，把 `docs[type].title` 放进 `v.doc.title`，把 `docs[type].columns` 放进产品表栏目（装箱单放 `v.doc.packingColumns`），把 `labels` 放进 `v._labels`。
- PDF 程序（`render.py`）的改动只在“这份单据带公司模板”（单据数据里有 `_companyTemplate` 标记）时生效：①“正式”版式按模板的纸张方向、页边距、字号出（现在“正式”分支写死 A4 和固定边距，`render.py:863–868、1244–1267`）；②内置栏目（如“规格与配件”）改名后用新名字，外文从 `_labels` 取（现在内置栏目取的是内置名，`render.py:1041–1060`）；③以下三处——`doc.title` 有值时用它（外文从 `_labels` 取，没有就退回系统原标题）；栏目名查表前先查 `_labels`；装箱单栏目按 `doc.packingColumns` 显示和排序（没有就按现在写死的）。没有 `_companyTemplate` 标记时输出和现在完全一样（F3）。
- 订单页：“这张订单用的模板”可换（整套换时，单独换过的一起换回）；每份单据页有“单独换这份单据的样子”；模板修订号比订单里的新时显示“模板有更新”和“换成最新”（只换外观）。

### 自定义名称的翻译

保存模板时，找出和系统原标题、原栏目名不同的中文标题和栏目名，没有外文或中文改过的，调一次 `translateBatch`（每种外文一批，计入每天上限），结果存进 `labels`。人工改过的（`manual`）不再覆盖。翻译失败或到上限：照样保存，界面在该名称旁标“还没翻译”并给“再翻一次”按钮；PDF 上退回系统原有叫法（自定义栏目没有原有叫法时印中文，并在出单前提示）。订单里自定义栏目名不再每单翻译（用模板里的）。

### 界面

- 设置里的“模板管理”页改成：预置模板（只读、可复制）+ 本公司模板列表（复制、改名、设为默认、停用、恢复）。
- 模板编辑页：上面整套设置，下面五个标签页（报价单、形式发票、销售合同、商业发票、装箱单）各自的标题、栏目、条款；右边用虚构示例订单的 PDF 预览；外文名称一栏可展开查看和修改；所选收款账号已停用时标“已停用”（F8）。
- **预览不走正式出单流程**（F4）：现有出单流程会写订单历史、PDF 任务和导出记录（`server/jobs.ts:22–35`、`server/store.ts:144–148、308–318`）。新增只预览的入口，直接把示例订单和模板交给 PDF 程序，结果只返回给浏览器，不写数据库；只沿用现有的 PDF 展示组件。示例合同用写死的中越对照文字，不走翻译流程。
- 公司资料页：去掉版式、颜色、标志、默认语言、默认条款；收款账号改成可加多个。
- 订单页的“单据颜色”去掉（颜色在模板里）。

### 接口

- 工作空间数据：白名单加 `companyTemplates`；后端校验模板（名称不空、同公司不重名、每家公司有且只有一份默认且未停用、`bankId` 指向本公司账号、`dongming` 版式语言只能 `zh`/`vi`、`docs` 五种齐全、栏目键合法）。
- 新增 `POST /api/template-preview`：入参 `{template, docType, language}`（示例订单在后端代码里），返回 PDF；不写数据库、不登记任务和导出记录；同样过工作空间写操作的来源检查。
- 保存模板时后端检查人工改过的外文名称：数字要和中文原文一致，复用 `src/translation-numbers.ts:22` 的 `numericIdentity`；不一致返回“外文名称里的数字和中文不一样，请先改中文原文”（F7，宪法第五条）。
- 新增 `POST /api/template-labels`：入参 `{texts: string[], language}`，出参 `{items: [{text, translation}]}` 或白话错误；走 `translateBatch` 和每天上限；不存库（前端存进模板）。
- 订单校验：`companyTemplate`、`doc.templates` 按模板规则校验。

## 上线和回退（F5）

- **上线分支**：服务器每 2 分钟拉取的是 `codex/bilingual-local-v1`（`ops/deploy/update.sh:8`，宪法“平台和外部系统约束”）。上线 = Yuri 把本分支推到 `origin/codex/bilingual-local-v1`；同时推 `origin/feature/trade-documents` 只为保存进度，不会上线。
- **回退**：新版本写入的模板和订单带新字段，旧版本的后端白名单会拒绝保存（`server/validation.ts:252–269`）。所以回退 = 旧代码 + 上线前的数据库备份，不是只切代码。上线前在本机隔离库演练一遍：备份 → 升级 → 新建模板和订单 → 用旧代码加备份恢复 → 确认旧版能保存、能出单。新版本期间新增的数据在恢复前另存一份 JSON 导出，不丢。

## 风险和取舍

- `render.py` 是最容易改坏旧输出的地方：三处改动都写成“有值才用、没值走原样”，靠两组冻结测试守住。
- 删去订单页“单据颜色”和公司资料的外观设置是可感知的变化，界面上在模板管理页顶部说明一句“外观、默认条款和收款账号都在模板里设置”。
- 自定义栏目名改由模板统一翻译后，订单里的“字段标签”不再每单翻译；旧订单（没有公司模板）仍按旧路径翻。

## 项目结构（会改的文件）

- `src/domain.ts`：新类型 `CompanyTemplate`、`DocTemplate`、`BankAccount`；`Data.companyTemplates`；`Quote.companyTemplate`；`TradeDocument.templates`、`title`、`packingColumns`
- `src/company-templates.ts`（新）：预置模板、升级、新建/复制/停用/设默认、模板校验规则、自定义名称找差异
- `src/companies.ts`：收款账号升级、新建公司带默认模板
- `src/documents.ts`：`createOrder`、`documentView`
- `src/localization.ts`：有公司模板的订单不再翻栏目名
- `server/validation.ts`、`server/store.ts`：白名单和校验
- `server/template-labels-api.ts`（新）+ 注册到现有中间件
- `server/pdf/render.py`：三处
- `src/TemplateSettings.tsx`（重写）、`src/TemplateEditor.tsx`（新）、`src/CompanySettings.tsx`、`src/OrderWizard.tsx`、`src/App.tsx`
- 文档：`docs/USER-GUIDE.md`、`docs/STATUS.md`、`docs/TRADE-DOCUMENTS.md`
