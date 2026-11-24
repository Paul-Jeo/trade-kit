# 实施计划：二期 · 产品库、规格参数表、术语管理、数字按语言书写

**分支**：`feature/trade-documents`（主文件夹） | **日期**：2026-11-24 | **规格**：[spec.md](spec.md)

## 摘要

四件事一起上线（Q1）：① 英、西、德、法单据的数字按语言书写；② 产品库（所有公司共用，Q4）；③ 参数译文按“产品 + 语言”记住，加通用术语表，有查看、修改、恢复页面；④ “参数表”版式的报价单。全部存进现有的 `workspace_state.data`（和模板管理一样），**不改数据库结构**，服务器能照常自动更新。

## 技术背景

- **语言**：前端 React + TypeScript（Vite）；后端 Node（Fastify，`--experimental-strip-types`）；PDF 用 Python ReportLab（`server/pdf/render.py`）。
- **数据存在哪**：PostgreSQL。工作空间的设置和资料在 `workspace_state.data`（一整块 jsonb），订单另有 `quote_revisions`，图片在 `assets`。
- **怎么测试**：`LC_ALL=en_US.UTF-8 npm test`（沙箱外，要起本机 PostgreSQL），`npm run build`；本机界面实测派 `computer`。
- **运行在哪**：线上 https://paulzhou.xyz/ ，服务器每 2 分钟拉 `codex/bilingual-local-v1`。
- **限制**：改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql` 会让自动更新停下，而本机登不上服务器 → 这一期禁止碰这三个文件。翻译每天 200 次上限不变。

## 已核实事实

| 事实 | 证据 |
|---|---|
| 模板管理把 `companyTemplates` 放在工作空间数据里，靠白名单和校验进出，没改数据库结构 | `server/store.ts:196`、`server/validation.ts:341,383` |
| 订单产品结构：`Product` 只有一张图 `image`，参数没有专门结构（只有 `spec` 文本和 `extras` 自定义字段） | `src/domain.ts:10` |
| 订单译文按订单存（`Localization.quoteId`），没有跨订单的译文记忆；越南语有一张写死的固定译法表 `fixed` | `src/localization.ts:34,52-60` |
| 模板的自定义标题、栏目名“翻一次存进模板” | `server/template-labels-api.ts` |
| PDF 里金额统一走 `fmt()`，数量走 `format(Decimal, ',f')`，在“正式”版式里分散在约 10 处 | `server/pdf/render.py:233`，1028–1029、1145、1156、1163、1172–1174、1183 行 |
| 旧多方案报价单 PDF、越南语单据有冻结测试 | `server/legacy-pdf-freeze.test.ts`、`server/vietnamese-freeze.test.ts`、`tests/freeze/` |
| 英、西、德、法只在“正式”版式里有；“东明经典”只有中、越 | `server/pdf/render.py:1333` |
| 样本：每个产品一块，左边 1–3 张图，右边“产品名”标题行 + 两列参数行（参数名｜数值）+ 价格行；一块里可以有几个子产品共用一组图（钻杆 + 冲击器）；有的子产品是并排两个规格（6″｜7″）；最下面 EXW 合计、运费、CIF 合计，然后交货期、付款、备注 | `~/agent-tasks/phase2-samples/img4.png`（不进仓库，含真实公司名） |

## 宪法检查

- 第三条“旧报价单逐字节不变”：数字格式只在英、西、德、法分支生效；旧报价单和越南语走原路径，冻结测试不许改。✔
- 平台约束“不改数据库结构”：全部存进 `workspace_state.data`。✔
- 不写真实人名、客户名：样本只放在仓库外。✔
- 协作规则：后端、数据、PDF、脚本派 Codex；前端页面 Claude 自己写（2026-11-20）；提交推送 Claude 做；上线先问 Yuri。✔

## 设计

### 1. 数字按语言书写（FR-001）

- `render.py` 加一个 `num(value, places)`：按 `LANGUAGE` 选分隔符——`en` 用 `,` 和 `.`；`de`、`es` 用 `.` 和 `,`；`fr` 用窄不换行空格（U+202F）和 `,`；`zh`、`vi` 和旧报价单走原来的写法。VND 仍不带小数。
- 把“正式”版式里所有 `fmt(...)`、`format(Decimal(...), ',f')`、`f'{qty:,f}'` 改走它；货币符号、单位位置不变。
- 金额英文大写（`amount_in_words`）不变。
- 前端预览页的金额显示照旧（界面是中文）。
- 测试：同一订单出四种语言，断言 1500×2 的单价、合计字符串；越南语、旧报价单冻结测试照常通过。

### 2. 产品库（FR-002～FR-004）

- 数据：`Data.productLibrary?: LibraryProduct[]`，放工作空间数据里。
  `LibraryProduct = { id, owner?: string /* 预留，现在不填（Q4） */, name, model, unit, price, currency?, images: string[] /* 不限张数，存图片 hash */, params: ParamRow[], hsCode?, disabled: boolean, updated }`
  `ParamRow = { id, name, value, values?: string[] /* 并排多规格，如 6″｜7″ */ }`
- 订单产品加字段：`Product.libraryId?`、`Product.params?: ParamRow[]`、`Product.images?: string[]`（订单里存的是复制品）、`Product.printImages?: string[]`（最多 3 张，默认第一张，Q5）。旧订单没有这些字段，照旧出单。
- 操作：新建、修改、复制、停用、恢复，不删除。
- 出单：订单产品步骤里“从产品库选”，把品名、型号、单位、单价、图片、参数复制进订单；“存回产品库”按钮把这一行的内容写回对应的库产品（Q7），要确认一次。
- 后端：`server/validation.ts` 白名单加 `productLibrary`，校验长度上限（产品 2000 个、参数 200 行、图片 50 张）；`server/store.ts` 读写带上。
- 测试：选入后改订单不影响库；改库不影响已有订单；停用的不出现在选择里但已有订单不受影响；没有新字段的旧订单 PDF 不变。

### 3. 译文记忆和术语表（FR-005、FR-007）

- 数据：`Data.glossary?: GlossaryEntry[]`
  `GlossaryEntry = { id, source, language, text, scope: 'term' | 'product', productId?, origin: 'gemini' | 'deepseek' | 'manual', updated, history: { text, origin, at }[] /* 留 20 条 */ }`
- 翻译订单时（`server/localization-service.ts`）：参数名、参数值先按“库产品 + 语言 + 原文”查记忆，再查通用术语，查到的直接用、不计入翻译次数；没查到的照常翻，翻完把结果按产品记住。订单里手改的参数译文也写回记忆（origin=manual）。
- 越南语原有的固定译法表 `fixed` 不动，优先级最高。
- 术语页面：按语言、范围（通用 / 某产品）筛选，搜索，修改，看历史，一键恢复到某条历史（Q11）。
- 改了术语只影响以后生成的 PDF；已存的历史 PDF 不变（PDF 本来就存文件）。
- 测试：同一库产品第二张订单出西语，翻译调用次数为零；改术语后新 PDF 用新译法；历史恢复。

### 4. “参数表”版式报价单（FR-006）

- 模板版式加一种 `paramSheet`，只用于报价单；在模板管理里选（形式发票等其他单据照原版式，Q6）。
- `render.py` 新写 `render_param_sheet(q, target)`：页眉沿用“正式”版式的公司抬头；每个产品一块：左列最多 3 张图竖排，右列标题行（品名）+ 参数行（两列，并排规格时多列）+ 价格行；没参数的产品只印图片、品名、价格（Q10）；块不跨页拆开，放不下整块换页；参数名、数值自动换行，不截断。
- 下面合计区：小计、各项费用、总计（照“正式”版式的费用和贸易条款），然后交货期、付款方式、备注。
- 只支持“正式”版式已有的六种语言；数字走第 1 节的 `num()`。
- 测试：生成的 PDF 抽文字，参数行数和数值一致、没有省略号；15 行参数的产品不被拆开；混合产品订单正常出。

### 5. 前端（Claude 写）

- 新页面“产品库”：列表（搜索、停用的灰显）、编辑（基本信息、图片多张拖动排序、参数行增删排序）。
- 订单产品步骤：“从产品库选”弹窗；产品卡片里显示参数行、勾选要印的图片（最多 3 张）、“存回产品库”按钮。
- 新页面“术语”：筛选、搜索、编辑、历史和恢复。
- 模板编辑里报价单的版式选项加“参数表”。
- 动手前用 impeccable 定方向，写完自审；界面文字给外贸业务员看，不出现技术词。

## 风险

- 工作空间数据是一整块，产品库和术语放进去会让它变大；图片只存 hash，参数是文字，估算 500 个产品 × 20 行也在 1MB 内。超过时再考虑拆表（要改数据库结构，到时先解决服务器登录）。
- 多人同时改产品库会碰到“冲突，请刷新”（现有机制），这一期接受。

## 本期文档

```text
specs/002-product-library-spec-table/
├── spec.md
├── plan.md          # 本文件
├── quickstart.md
└── tasks.md
```
