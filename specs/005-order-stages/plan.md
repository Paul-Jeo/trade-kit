# 实施计划：四期 · 订单分“报价、成交、发货”三个阶段

**输入**：`specs/005-order-stages/spec.md`（澄清完成，第 1 轮 5 题）

## 总路线

单据生成、PDF、翻译一律不动。只在订单上加一个阶段标记 `doc.stage`（存在工作区数据里，不改数据库结构），加一个纯函数模块算“当前阶段、各阶段的单据、待填数字”；界面按阶段分组和收起。加四期总开关，关掉回到现在的四步向导。

## 现状（已读到的代码）

| 事实 | 位置 |
|---|---|
| 侧栏：四步 `linkedSections`（buyer/products/terms/preview）+ 五份单据 `documentSections`，待填数字 `orderProblems` | `src/order-disclosure.ts:6-29`；`src/App.tsx:82-97`；`src/OrderWizard.tsx:34` |
| 某条问题归到哪一步：`sectionOf` | `src/order-disclosure.ts:12-20` |
| “仅报价”勾选和它对单据的影响：没勾的进其他单据，全勾则只出报价单 | `src/OrderWizard.tsx:305,321,340,345,359`；`src/documents.ts:8,114` |
| 订单的单据要填哪些：`orderRequirements`；全部问题 `allDocumentIssues` | `src/order-required.ts`；`src/order-export.ts` |
| 点问题定位到输入框：`findOrderControl` 会展开外层折叠（`revealOrderControl`） | `src/order-disclosure.ts:63-82` |
| 订单字段：成交类（`bank`、`buyerRegistration`、`place`、`prepayment`、`balance`、`inspectionDays`、`latePolicy`、`law`、`forum`、`supplement`）；发货类（`transport`、`loadingPlace`、`destination`、`vehicle`、`shipDate`、`marks`、产品 `packing`） | `src/domain.ts:68-73` |
| 再次下单 `copyOrder` | `src/documents.ts` |
| 二、三期开关 | `src/features.ts` |

## 1. 阶段模块（Codex，FR-001、FR-003、FR-005、FR-007）

新文件 `src/order-stage.ts`：

- `type Stage = 'quote' | 'deal' | 'shipping'`；`stageDocs: Record<Stage, DocType[]>` = 报价 `quotation`；成交 `proforma`、`contract`；发货 `commercial`、`packing`。
- `inferStage(q)`（老订单，FR-007）：
  - 任一产品 `packing` 里除 `packing`（包装方式）外有值，或 `transport`/`loadingPlace`/`destination`/`vehicle`/`shipDate`/`marks` 有值 → `shipping`；
  - 否则全部产品都是 `quoteOnly`（老系统里只能出报价单）→ `quote`（F-05）；
  - 否则任一产品 `quoteOnly` 为真，或 `place`、`prepayment`、`balance`、`inspectionDays`、`latePolicy`、`law`、`forum`、`supplement` 有值 → `deal`；
  - 否则 `quote`。（`bank` 由模板带入、`buyerRegistration` 由客户资料带入（T008 实测发现），都不算依据；`leadTime`、`incoterm`、`payment` 报价也用，不算依据。）
- `orderStage(q)` = `q.doc.stage ?? inferStage(q)`；非订单（旧报价单）返回 `undefined`。
- 新建订单（`createOrder`）明确写 `stage: 'quote'`，不走推断——模板预填的合同默认值、客户的税号都不会让新订单跳到成交（F-04）。
- 成交、发货阶段新增产品（手填、复制一行、从产品库带入）默认 `quoteOnly=true`，卡片上可切“客户也买了”；`setBought(q, ids)` 供成交阶段重新调整买了哪几款（F-06）。新增入口：`src/OrderWizard.tsx` 的 `addRow`、复制行，`src/product-library.ts` 的 `pickIntoOrder` 调用处——统一走 `stageNewRow(q, row)`。
- `advanceToDeal(q, boughtIds)`：设 `stage='deal'`；`boughtIds` 里的产品 `quoteOnly=false`，其余 `quoteOnly=true`；`boughtIds` 为空抛错“请至少选一款”。
- `advanceToShipping(q)`、`backTo(q, stage)`：只改 `stage`，不动任何内容；退回报价时 `quoteOnly` 保留（重新进成交时预选上次的）。
- `stageProblems(q)`：先把 `allDocumentIssues(q)` 的原始问题按**当前阶段所属单据**过滤（报价只算报价单；成交只算形式发票、合同；发货只算商业发票、装箱单），再按 `sectionOf` 分组计数——不在汇总后过滤（F-02）。直接打开别的阶段的单据时，那份单据页上照常显示它自己的问题（不上锁）。
- `copyOrder` 复制出的订单：四期开关开着时 `stage` 退回 `quote`、`quoteOnly` 全部清掉（再次下单是新一轮报价）；开关关着时行为和现在一样，原标记保留（F-08）。
- `server/validation.ts`：`doc.stage` 只能是三者之一或缺省。
- 测试 `src/order-stage.test.ts`：推断规则逐条；推进、退回不丢内容；没勾的产品不进形式发票（`documentView(q,'proforma')`）；全不勾报错；问题过滤；复制订单回到报价；**保护**：没有 `stage` 的老订单五份单据视图和现在逐项相同（`documentView` 深比较）。

## 2. 界面（Claude 写，FR-002、FR-004、FR-006）

- 侧栏“订单联动”改成三段：**报价**（买方信息、产品明细、条款与费用、报价单）、**成交**（形式发票、销售合同）、**发货**（商业发票、装箱单）；当前阶段高亮，后面的阶段淡显但能点（不上锁）；“预览与导出”保留在最上面一组。待填数字用 `stageProblems`。
- 各步按阶段显示，后面阶段的字段**收进一个折叠块**“成交时再填 / 发货时再填”而不是删掉——这样直接打开形式发票时，点缺项仍能展开定位（`revealOrderControl` 现成）：
  - 买方信息：报价显示名称、联系人、电话（和客户条）；地址、税号进“成交时再填”。卖方的收款银行同理。
  - 产品明细：去掉“仅报价”勾选；HS 编码和装箱数据进“发货时再填”折叠块——**所有产品都渲染**（包括客户没买的），因为报价单本身也校验装箱数字，退回报价后点缺项仍能定位修改（F-07）。成交后“客户没买”的产品淡显，卡片上有“客户也买了 / 客户没买”切换。
  - 条款与费用：报价显示币种、贸易术语、付款方式、交货期；合同条款进“成交时再填”；运输信息进“发货时再填”。
- 推进按钮：报价阶段底部【客户下单了】→ 弹窗勾选买了哪几款（默认全选，或上次的选择）→ 进入成交；成交阶段【准备发货】；顶部阶段条上【退回报价】【退回成交】（确认一句“已填的内容都保留”）。
- 不上锁：任何阶段都能点开任一单据；打开后面阶段的单据时顶部一句提示“这份单据属于成交阶段，缺的内容在下面标出”。
- 动手前用 impeccable 定方向，写完自审。

## 3. 回退（FR-008）

`src/features.ts` 加 `phase4 = {enabled: true}`：关掉后侧栏、各步、“仅报价”勾选全部回到现在的样子；`doc.stage` 留在数据里不影响。

## 上线

上线前下载线上 `/api/state` 备份；推 `codex/bilingual-local-v1`；回退推一个把 `phase4.enabled` 改成 `false` 的提交。

## 硬约束

不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改冻结测试；不改 PDF 和翻译。
