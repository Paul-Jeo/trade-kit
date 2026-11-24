# 怎么跑、怎么验收：四期

## 本机跑起来

```sh
cd /Users/yuri/Documents/ChatGPT/自动报价系统
npm run db:start
npm run build && LC_ALL=en_US.UTF-8 npm test   # 沙箱外跑
npm run dev                                     # http://127.0.0.1:5173/
```

验收用独立的库（F-03）：先备份开发库 `sh server/scripts/db.sh backup .local/backups/before-phase4-<时间>.dump`，再恢复成新库 `sh server/scripts/db.sh restore .local/backups/before-phase4-<时间>.dump trade_kit_restore_phase4`，用 `DATABASE_URL=postgresql://localhost:55432/trade_kit_restore_phase4 npm run dev -- --port 5174` 起验收服务，全部实测在 http://127.0.0.1:5174/ 上做。

## 验收（两段式）

### 第一段：只读预检

1. `npm test` 全过；冻结测试和禁改文件没改过。
2. 打开 3 张老订单（只报过价的、出过形式发票的、填过装箱的），只看它们落在哪个阶段、单据页显示的内容，不点生成 PDF。（SC-006；PDF 一致由保护测试保证）

### 第二段：本机写入实测（只开一个标签页）

1. 新建订单：只看到买方名称联系人、产品（无装箱、HS）、贸易术语和付款；侧栏只有报价单有待填数字；出报价单。（SC-001、SC-007）
2. 3 款产品，点【客户下单了】只勾 2 款 → 进入成交；形式发票金额只算这 2 款，报价单仍有 3 款。成交阶段再从产品库加 1 款 → 默认不计入形式发票，点“客户也买了”才计入。（SC-002）
2a. 用预填了合同默认值的模板、选一个带税号的客户新建订单，刷新后仍在报价阶段。（F-04）
3. 点【准备发货】→ 出现装箱和运输；出商业发票、装箱单。（SC-003）
4. 新建订单在报价阶段直接打开形式发票 → 能出单，缺项提示，点缺项能展开定位。（SC-004）
5. 从发货退回成交、再退回报价 → 已填装箱、合同条款都还在；再进成交时预选上次勾的。（SC-005）
6. 再次下单：新订单回到报价阶段、所有产品都在。
7. 回退演练：`phase4.enabled` 改 false → 回到四步向导和“仅报价”勾选，保存正常；在旧界面对一张含“仅报价”产品的订单点再次下单，复制单的形式发票金额和原单一致（F-08）；改回 true 恢复。

证据存 `~/agent-tasks/<任务号>/evidence/`。
