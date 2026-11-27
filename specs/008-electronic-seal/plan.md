# 计划：六期 · 电子印章

**输入**：spec.md（澄清完 2026-11-27）。小项目，research / data-model 并进本文件。

## 1. 数据

- 公司资料 `CompanyProfile`（`src/domain.ts` 第 47 行）加 `seal: string`（PNG data URL，空串 = 没有印章）。和 `logo` 并列：`src/companies.ts` 第 13、54 行默认值 `''`；旧数据缺这个字段时读作 `''`（升级函数里补，同 `logo`）；`server/validation.ts` 第 253、261 行公司资料校验收 `seal`，`image(v.seal)`，且只接受 `data:image/png;base64`（去底后一定是 PNG）。
- 订单加 `stamp?: boolean`（缺省 = 盖）。存在订单记录上（docType 'order' 的 quote），`server/validation.ts` 订单校验收这个布尔值。
- **印章取当前公司资料，不快照进订单**：后来才传印章，旧订单也能盖；换章后重新下载即用新章。（标志是快照进模板的，印章故意不同：章是公司的，不是版式的一部分。）
- 不改 `server/migrations.sql`：数据都在 workspace_state 的 jsonb 里。

## 2. 去白底（前端，纯函数 + 上传流程）

- `src/seal-image.ts`：`removeWhiteBackground(data: Uint8ClampedArray, w, h): Uint8ClampedArray`，纯函数，可单测。规则：按像素“白度” = min(R,G,B)，以及饱和度（max−min）。白度 ≥ 245 且饱和度 ≤ 20 → 全透明；230–245 且低饱和 → 线性渐变透明（抗锯齿边）；有颜色的（饱和度 > 20，红章）一律保留原 alpha。之后裁掉四周全透明的边，长边缩到最大 1000px。阈值在 T002 用 `specs/008-electronic-seal/fixtures/` 里的样张（Codex 用 PIL 生成：纯红章白底、扫描件偏灰底、手机拍照偏黄底、已透明 PNG、JPEG 带噪点）定下来写进测试。
- `processSealFile(file): Promise<string>`：浏览器里读图 → canvas → 调纯函数 → 导出 PNG data URL。已带透明的 PNG 也走一遍（无害）。
- 偏黄、偏灰底去不干净时，界面预览能看出来；提示“底色没去干净请换一张白底清楚的照片”。不做手动阈值调节。

## 3. 渲染（`server/pdf/render.py`）

- 新函数 `seal_image(value, size)`：**不能用现有 `image()`**——它会把透明铺成白底（第 222–223 行），盖在签字线上会挡字。新函数保留 alpha（ReportLab `ImageReader` + `mask='auto'`）。
- 新 Flowable `SealOverlay(value, size, dx, dy)`：高度宽度都按 0 参与排版，`draw()` 时按偏移画图。放在卖方落款块里，所以**不占版面、不会加页**，旧版式其他元素位置不动。
- 尺寸固定：直径 38mm（≈108pt），合同签署页同样大小。位置：圆心压在卖方公司名称/签字线中间偏右。
- 盖章的落款处（只卖方一侧）：
  | 版式 | 单据 | 落款位置 |
  |---|---|---|
  | 正式（formal） | 形式发票、商业发票、装箱单 | `signatures()` 第 1012 行起的卖方签字块 / 第 861 行“盖章处 COMPANY SEAL”框 |
  | 正式 | 销售合同（中越 + 英西德法） | 第 1454、1543 行签署页的卖方一侧 |
  | 商务简约 / 标准（modern、standard） | 三份发票类 | 第 424–444 行“卖方签章 / 发货人签章”、第 603–607 行 `sign_box` 卖方/发货人 |
  | 东明经典（dongming） | 三份发票类 + 合同 | 相应卖方落款；简式合同第 1624 行“盖章（如适用）：” |
  | 参数表（paramSheet） | 只用于报价单 | 不盖 |
- 报价单（`DOC=='quotation'`）任何版式都不盖。
- 入参：渲染输入里加 `seal`（data URL 或空串）。空串时**一行新代码都不执行到画图**，保证 SC-004 逐字节不变。

## 4. 渲染输入（`src/documents.ts`、`server/render-input.ts`、`server/pdf-api.ts`）

- `src/documents.ts` 第 130–140 行构造单据视图处：`v.seal = phase6.enabled && order.stamp !== false && type in {proforma, commercial, packing, contract} ? currentCompany.seal : ''`。当前公司从 `order.companyId` 查公司资料（看 `documentTemplate()` 怎么取当前模板，同样方式取公司）。
- `server/render-input.ts` 把 `seal` 透传给 render.py；`pdf-api.ts` 若有输入白名单一起放开。服务端再做一次闸：DOC 是 quotation 时强制 `seal=''`。
- PDF 缓存键（`src/pdf-client.ts` 第 83 行 body 里已经含整个 quote 快照）：确认印章变化或勾选变化会让缓存失效（seal 进了视图就进了 body/哈希；Codex 核对并加测试）。

## 5. 开关

`src/features.ts` 加 `export const phase6 = {enabled: true};`，注释同前几期。关掉时：公司资料不显示印章栏、下载处不显示勾选、渲染输入 `seal` 恒为空串（数据保留）。

## 6. 界面（Claude 写）

- `src/CompanySettings.tsx`：标志下面加“公司印章”：上传（走 `processSealFile`）、预览（棋盘格底，看得出透明）、替换、删除；提醒两句（不是法律电子签名；网站不用登录，拿到网址的人都能下载盖章单据）。
- 订单下载处（`src/OrderWizard.tsx` 下载区 / `src/LiveQuotePreview.tsx`）：公司有印章时显示“盖章”勾选，默认勾上，改了存进订单 `stamp`；公司没印章时显示一行灰字“公司资料里还没有印章”并链过去。

## 7. 已核实事实

| 事实 | 证据 |
|---|---|
| `image()` 会把透明铺白 | `render.py` 第 221–224 行 |
| 正式版式已有“盖章处 COMPANY SEAL”框 | `render.py` 第 861 行 |
| 公司 logo 存在公司资料、复制进模板、再进订单 | `src/companies.ts` 88、`src/company-templates.ts` 101、`src/documents.ts` 138–140 |
| 公司资料校验字段白名单 | `server/validation.ts` 第 253 行 |
| 上传图片只收 png/jpeg/webp，≤10MB | `src/image-client.ts` 第 1–2 行 |

待 T001 核实：ReportLab 对 RGBA PNG 的 `mask='auto'` 在本机和镜像里的输出（写一个小 PDF 用 PyMuPDF 取像素确认签字线没被挡）。

## 8. 风险

- 旧单据变化：SC-004 用冻结测试锁住（`server/legacy-pdf-freeze.test.ts` 已覆盖的全部 + 本期新增未传印章的五份单据各版式基准）。
- 印章盖到别的元素上很难看：本机实测逐版式看图。
