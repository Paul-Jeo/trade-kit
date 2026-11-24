# 实施计划：三期 · 客户资料库

**输入**：`specs/003-customer-library/spec.md`（澄清完成，第 1 轮 5 题）

## 总路线

照二期产品库的做法：数据放进 `workspace_state.data`（新增 `customers`），**不改数据库结构**；前端加“客户”页面和订单买方步骤里的选客户、存为客户、存回客户资料；地址外文复用二期的译文记忆，按“客户 + 语言”记住。加三期总开关，回退时一行关掉入口。

## 现状（已读到的代码）

| 事实 | 位置 |
|---|---|
| 买方五项：`Quote.customer`、`Quote.customerContact`、`Quote.phone`、`doc.buyerAddress`、`doc.buyerRegistration` | `src/domain.ts:66,74`；买方步骤 `src/OrderWizard.tsx:272-284` |
| 订单币种 `Quote.currency` | `src/domain.ts:74` |
| 预览默认语言：`template.language ?? 公司语言 ?? 'zh'` | `src/OrderWizard.tsx:454` |
| 工作区校验：`productLibrary`、`glossary` 的写法 | `server/validation.ts:439,499-505`；术语条目 `server/validation.ts:214-223`（scope 只有 `term`/`product`） |
| 术语记忆：`lookup` 先查 `product`（按 `productId`）再查 `term` | `src/glossary.ts:12-18` |
| 翻译字段：买方名称、联系人原样保留；地址 `doc/buyerAddress` 每单翻译，没有记忆 | `src/localization.ts:75,79` |
| 产品记忆写回：带 `libraryId` 的字段翻完按产品记住，手改也写回 | `server/localization-service.ts:102-109,171-187` |
| 产品库数据函数（新建、更新、停用、恢复、复制进订单） | `src/product-library.ts` |
| 产品库页面和订单里的选择、存回 | `src/ProductLibrary.tsx`、`src/OrderLibrary.tsx` |
| 二期总开关 | `src/features.ts` |

## 1. 数据（FR-001、FR-006）

- `src/domain.ts`：
  - `Customer = { id; name; address; contact; phone; registration; email; note; language?: Language; currency?: string; disabled: boolean; version: number; updated: string }`。
  - `Data.customers?: Customer[]`（所有公司共用，Q1）。
  - 订单记来源：`TradeDocument.customerPick?: { customerId: string; version: number; fields: {name,address,contact,phone,registration} }`——选客户时存下当时的值，用来判断“订单里改了哪些”和“客户资料后来被别人改过”（和产品库 `picked` 同理）。
  - 订单预览默认语言：`TradeDocument.language?: Language`；选客户时设成客户的常用语言。预览默认语言改为 `q.doc.language ?? template.language ?? 公司语言 ?? 'zh'`（仍要在该版式可用语言里，不在就退回原来的规则）。
- `src/customers.ts`（新）：`create`、`update`、`disable`、`restore`、`findSameName`（去首尾空格、忽略大小写和全半角空格比较）、`pickIntoOrder(q, customer)`（复制五项、币种、语言，写 `customerPick`）、`changedFields(q)`（订单里和 `customerPick.fields` 不同的项）、`writeBack(customer, q, fields, overwrite)`（只写勾选的项；客户 `version` 已比 `customerPick.version` 新且该项在客户那边也变了 → 冲突，由界面逐项选）、`ordersOf(data, customerId)`（按 `customerPick.customerId` 找订单）。
- `server/store.ts:183-205,248-254`：整份工作区保存时，请求省略 `customers` 要保留服务端已有的客户（和产品库、术语同一份保留名单），否则旧页面一次保存会清空客户库（一致性检查 F04）。
- `server/validation.ts`：`customers` 校验（id 唯一、名称不空、语言在支持范围、币种在 `currencyNames` 里、字段长度上限照产品库），`customerPick`、`doc.language` 校验；旧数据没有这些字段照常通过。

## 2. 地址外文记忆（FR-003a、SC-007）

- 改译法后旧订单重出 PDF 用新译法，和二期术语规则一致（二期 FR-007、plan.md 第 3 节）；SC-003 只管客户资料里的中文各项（一致性检查 F01，按二期已定规则）。
- 术语页修改和恢复客户地址译法时，做和订单译文相同的数字检查（`numericIdentity`），数字不一致不让保存；读到数字不一致的旧条目不复用（F02）。

- 术语条目 scope 加 `customer`，带 `customerId`（`src/glossary.ts` 类型、`lookup`、`upsert`；`server/validation.ts:214-223`）。`lookup(data, source, language, productId?, customerId?)`：客户记忆 → 通用术语。
- `src/localization.ts:79` 的买方地址字段带上 `customerId`（取 `doc.customerPick?.customerId`）；`TranslationField` 加 `customerId?`，`sameField` 一起比。
- `server/localization-service.ts`：命中客户记忆不计次；翻完、手改都按客户写回（和产品记忆同一处，`origin` 同样规则）。
- 术语页（前端）范围筛选加“客户”，显示客户名称。
- 只有选过客户的订单地址才记忆；没选客户的订单行为不变（保护测试锁住）。

## 3. 前端（Claude 写，FR-002–FR-005）

- 左侧导航加【客户】（在【产品库】下面），路由 `/customers`。页面：列表（名称、联系人、电话、常用语言、订单数）、搜索、新建、修改、停用/恢复；点开一个客户看详情和“下过的订单”列表，点订单进订单。
- 订单买方步骤 `BuyerStep`：
  - 顶部【从客户资料选】：弹窗搜索、选一个（停用的不列）→ 填好买方并提示“已填入客户资料，在这里改不影响客户资料”。已经填过买方时先确认覆盖。
  - 币种：订单还没填任何单价、费用、折扣时才带入客户币种；已有金额时保留当前币种，在确认框里写明“客户常用币种是 EUR，这张订单仍用 USD”（F07）。
  - 已关联客户时买方区顶部显示“关联客户：甲”和【换客户】【解除关联】；“再次下单”复制的订单沿用原关联，业务员改了买方名称时提示“名称和关联客户不同”，并给【解除关联】（F06）。
  - 没选过客户、填了买方名称时显示【存为客户】：有同名客户 → 提示“已有同名客户”，选【用已有的】（等于选它）或【仍然新建】。
  - 选过客户且有改动时显示【存回客户资料】：列出改过的项逐项勾选；客户那边也被改过的项标“客户资料已被改过”，让业务员选用哪个。
- 术语页范围筛选加“客户”。
- 并发：两人同时改同一客户，沿用现有“内容已被别人改过”提示，和二期产品库同样接受（F05）。
- 动手前用 impeccable 定方向，写完自审；界面文字不出现技术词。

## 4. 回退（FR-007）

- `src/features.ts` 加 `phase3 = {enabled: true}`；关掉后：导航和路由的【客户】、买方步骤里的按钮、术语页的“客户”筛选和客户条目都不显示；数据校验和读写照旧（F08）。演练从已有客户译法的数据开始。

## 上线

- 上线前下载一份线上 `/api/state` 作备份；推 `codex/bilingual-local-v1`；服务器切换前自动备份数据库。
- 回退：推一个把 `phase3.enabled` 改成 `false` 的提交。

## 硬约束

- 不改 `server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；不改 `server/legacy-pdf-freeze.test.ts`、`server/vietnamese-freeze.test.ts`、`tests/freeze/`。
- PDF 版式不变：客户的邮箱、备注不印在单据上。
