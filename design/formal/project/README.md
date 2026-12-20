示例公司的外贸单据规范：报价单（QT）、形式发票（PI）、商业发票（CI）、装箱单（PL）和销售合同（SC）共用一套“正式、可核对”的版式。读者是海外采购、报关行和银行——他们要的是**一眼找到编号、金额、条款**，而不是装饰。设计感来自克制：衬线标题、会计双线、象牙色分区、金色细线和盖章圈，而不是色块和图标。

## 原则

1. **像一份文件，而不是网页。** 一律直角（`radius-none`），没有阴影、渐变、圆角卡片。结构靠线（`rule`、`rule-strong`）和留白建立。
2. **双语并列，中文在前。** 每个标签都是“中文 + 英文全大写小字”，如 `买方 BUYER`；越南语版用越南语替换中文，英文保留。
3. **数字可核对。** 所有数字用等宽数字（`font-variant-numeric: tabular-nums`），右对齐，千分位，金额两位小数（VND 无小数）。总额永远带币种前缀：`USD 1,750.00`。
4. **五种单据一套骨架，用单据色区分。** 骨架完全相同，只有页首色条、类型标签和章节编号的颜色不同：报价单 `doc-qt`、PI `doc-pi`、CI `doc-ci`、装箱单 `doc-pl`、合同 `doc-sc`。业务员和客户靠颜色快速分辨单据，打印成黑白也能靠右上角标签分辨。
5. **空字段整行省略。** 不打印“—”或空标签；整块都空时整块不出现。合同例外：空白项打印下划线，留给手写。

## 内容规范

- 语气：陈述句、第三人称，不用感叹号、不用表情符号。条款以“**标题**：内容”书写，如“**付款**：T/T 30% 预付，70% 发货前付清。”
- 英文标签全大写并加字距（`label` 样式）；英文正文用句首大写。
- 公司名：中文名用 `company-name`；有英文名或越南文名时，用全大写小字放在下一行。
- PI 与 CI 必须有英文大写金额：`SAY US DOLLARS ONE THOUSAND SEVEN HUNDRED AND FIFTY ONLY.`
- CI 必须有原产地声明（中英各一句）和页脚“ORIGINAL 正本”。
- 装箱单不印任何金额。
- 合同条款逐字取自《玻璃器皿购销合同（简版）》，中越对照；排版可以调整，措辞不能改。合同的标签用中文 + 越南文，不用英文。

## 色彩

| 角色 | 令牌 | 规则 |
| --- | --- | --- |
| 纸面 | `paper` | 页面底色，只用白色。 |
| 分区 | `paper-tint` | 单号框、合计行、声明框底色。同一页不超过 4 处。 |
| 文字 | `ink` / `ink-muted` | 值用 `ink`，标签用 `ink-muted`。 |
| 品牌 | `navy` | 中文大标题、合计金额。 |
| 表头 | `navy-deep` + `on-navy` | 只用于产品表表头。 |
| 单据色 | `doc-qt` `doc-pi` `doc-ci` `doc-pl` `doc-sc` | 只出现在：页首 6px 色条、类型标签、章节编号、页脚单号、条款编号。 |
| 装饰线 | `gold` | 标题下 36px 短线。金色小字用 `gold-ink`。 |
| 盖章 | `seal-red` | 只用于盖章圈。**金额不用红色。** |

客户自定义 accent 时，替换 `navy` 与 `doc-qt`；其余四种单据色保持不变，以免单据撞色。

## 字体

- 标题、公司名、合计金额：`serif`（Noto Serif SC / 思源宋体）。宋体带来公文感，是“正式”的主要来源。
- 其余一切：`sans`（IBM Plex Sans + Noto Sans SC / 思源黑体）。IBM Plex Sans 覆盖越南语全部声调字母，数字清晰。
- 字号阶梯：`doc-title` 30 → `company-name` 19 → `total-figure` 17 → `body` 11 → `small` 9.5 → `label` 8.5。不新增中间字号。
- PDF（ReportLab）中 1px ≈ 0.75pt：正文 11px = 8.25pt，标题 30px ≈ 22.5pt。

## 版式（A4 纵向）

1. **页首**：`stroke-band` 单据色条贴顶。
2. **抬头**（DocumentHeader）：左公司、右标题块（类型标签 → 中文标题 → 英文名 → 金色短线 → 单号框），下接双线（`stroke-rule` + `stroke-hair`，`rule-strong`）。
3. **当事人**（PartyPanel）：卖方 / 买方 / 交易条件三栏。
4. **CI 专有**：运输 / 港口 / 唛头三栏。
5. **章节**：`01 货物明细 DESCRIPTION OF GOODS`，编号为衬线体单据色，后接发丝线。
6. **明细**（LineItems）→ **合计**（TotalsBlock）。
7. **收尾**：PI 银行 + 备注；CI 银行 + 原产地声明；装箱单四格装箱合计；报价单条款双栏。
8. **签章**（SignatureBlock），与上方收尾块保持同页。
9. **页脚**：左单号 · 币种（单号用单据色；装箱单和合同不印币种），中部只在 CI 上印“ORIGINAL 正本”（`gold-ink`），右“第 1 / 1 页 · Page 1 of 1”（合同为“第 1 / 2 页 · Trang 1 / 2”）。

合同（SalesContract）在第 2 步之后改为：居中标题块 → `01 合同双方` 甲乙两栏 → `02`–`08` 条款中越左右并排 → 签署页（ContractSignature）。

间距只用 `space-1`…`space-5` 与 `page-margin`；线只用 `stroke-hair`、`stroke-rule`、`stroke-band`。

## 图形与标志

- 有公司标志时放在抬头左侧 52px 方框位（`td-brand.logo`）；没有标志时只排公司名，不用首字或其他图形代替，不绘制仿制标志。
- 产品图片 40px 方形缩略图，`paper-tint` 底、发丝边框；无图则整列删除。
- 不使用图标。信息靠标签文字表达。

## 实现说明（映射到 server/pdf/render.py）

- 渲染函数：报价单、PI、CI、装箱单用 `render_formal`，合同用 `render_contract`。颜色读自 `style-reference.json` 的 `formal.colors`（与本系统令牌一一对应）。
- 字体：正文沿用已授权的四种字体（黑体 + Arial）；标题、公司名、合计用两种可选衬线字体 `zh_serif`（宋体）与 `latin_serif`（Times New Roman Bold），由 `QUOTE_FONT_ZH_SERIF` / `QUOTE_FONT_LATIN_SERIF` 配置，缺失时回退为粗黑体。
- 双线：抬头下方 `LINEBELOW` 1pt，再画一条 0.5pt 线，间距 2pt。
- 大写金额：由金额生成英文（num2words 规则），不让业务员手填。
