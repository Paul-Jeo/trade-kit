# 计划：六期 · 电子印章

**输入**：spec.md（澄清完 2026-11-27）。小项目，research / data-model 并进本文件。

## 1. 数据

- 公司资料 `CompanyProfile`（`src/domain.ts` 第 47 行）加 `seal?: string`（PNG data URL；缺省或空串 = 没有印章）。默认值 `''`（`src/companies.ts` 第 13、54 行，同 `logo`）。
- **服务端校验容忍旧数据**（一致性检查 F4）：`server/validation.ts` 公司资料白名单（第 253 行）加 `seal`；字段缺失视同空串，**只对非空值**校验，且只接受 `data:image/png;base64`。原因：浏览器恢复的旧草稿（`src/persistence.ts` 第 115–124、143–153 行）不经升级函数直接提交，缺 `seal` 不能 400。测试用完全没有 `seal` 的旧工作区数据保存一次。
- 订单加 `doc.stamp?: boolean`（缺省 = 盖），随订单正常保存（会升订单版本，正常）。`copyOrder`（`src/documents.ts` 第 76 行）**删掉 `stamp`**，复制出的新单默认盖章（F7）。
- 不改 `server/migrations.sql`：数据都在 workspace_state 的 jsonb 里。

## 1.1 哪一枚章（F2）

- 印章取**当前**公司资料，不快照进订单：后来才传章，旧订单也能盖；换章后重新下载即用新章。
- 匹配规则 `sealCompanyId(q) = q.companyId || q.doc?.seller || 'dongming'`，**不做** `huawang → dongming` 的归一（`src/companies.ts` 第 16–18 行的 `normalizeCompanyId` 不用在这里）。原因：旧华旺订单按快照印“华旺”为卖方（`docs/TRADE-DOCUMENTS.md` 第 135 行），不能盖东明的章。结果：没有 `companyId` 的旧东明订单盖东明章；旧华旺订单不盖（没有华旺这家公司资料）。
- 放在 `src/companies.ts`，导出给前后端共用，配回归用例：新订单、无 companyId 的旧东明订单、旧华旺订单。

## 2. 去白底（前端，纯函数 + 上传流程）

- `src/seal-image.ts`：`removeWhiteBackground(rgba: Uint8ClampedArray, w, h): Uint8ClampedArray`，纯函数，可单测。
- **已有透明的图不去底**（F3）：只要有像素 alpha < 250，认为已经抠过，原样保留颜色和 alpha，只做裁边和缩放。用例：边缘 `RGBA(255,245,245,96)` 的透明红章，去底前后该像素颜色和 alpha 不变。
- 不透明图用“颜色转透明”（color-to-alpha，和 GIMP 同法），不用硬阈值：
  1. 估纸色：取四周 4px 边框像素的中位数作为底色 B（应对扫描偏灰、手机偏黄）；
  2. 每个像素算它离底色的距离，得 alpha = clamp(max_c (B_c − C_c)/B_c ÷ 0.9)（越接近底色越透明；离底色有 ≥ 10% 深度即完全不透明）；距离低于噪声底（约 4%）直接 alpha = 0；
  3. 半透明像素反解颜色：C' = (C − B·(1−alpha))/alpha，所以红章浅边变成半透明的红，不被吃掉，也不发白。
- 之后裁掉四周全透明的边，长边缩到最大 1000px。
- 样张放 `specs/008-electronic-seal/fixtures/`（Codex 用 PIL 生成）：纯红章白底 JPEG（带压缩噪点）、偏灰底扫描、偏黄底拍照、已透明 PNG（含浅红半透明边）。每张断言：底色区 alpha ≈ 0；章心红色区 alpha = 255 且色相仍是红；浅边像素 alpha 在 (0,255) 之间且色相是红。
- `processSealFile(file): Promise<string>`：浏览器里读图 → canvas → 纯函数 → PNG data URL。
- 偏色严重、去不干净时预览能看出来；界面提示换一张底色清楚的照片。不做手动阈值调节。

## 3. 渲染（`server/pdf/render.py`）

- 新函数 `seal_image(value, size)`：**不能用现有 `image()`**——它把透明铺成白底（第 222–223 行），会挡住签字线。新函数保留 alpha（ReportLab `ImageReader` + `mask='auto'`；一致性检查已在内存 PDF 里确认 ReportLab 保留透明像素）。
- 新 Flowable `SealOverlay(value, size, dx, dy)`：宽高按 0 参与排版，`draw()` 时按偏移画图。放在卖方落款块里，**不占版面、不会加页**，其他元素位置不动。
- 尺寸：直径 38mm（≈108pt）；卖方落款栏宽不足 108pt 时缩到栏宽 − 6pt。
- **位置统一锚在卖方签字线上**（F5）：印章中心对准卖方签字线（或卖方公司名称行）的中点，上下各压一半；**不放进**正式版式第 861 行那个 66pt 的“盖章处 COMPANY SEAL”框（框比章小，框照留不动，章可以压过框）。正式版式形式发票没有这个框，同样按签字线定位。
- 约束（测试按坐标断言）：印章外接框落在卖方一栏内（不进买方栏）、不压页脚、不超出页边距。
- 盖章的落款处（只卖方一侧）：
  | 版式 | 单据 | 卖方签字线在哪 |
  |---|---|---|
  | 正式（formal） | 形式发票、商业发票、装箱单 | `signatures()` 第 1012–1045 行卖方签字块 |
  | 正式 | 销售合同（中越 + 英西德法） | 第 1454、1543 行签署页的卖方一侧 |
  | 商务简约 / 标准（modern、standard） | 三份发票类 | 第 424–444 行“卖方签章 / 发货人签章”、第 603–607 行 `sign_box` 卖方 / 发货人 |
  | 东明经典（dongming） | 三份发票类 + 合同 | 相应卖方落款；简式合同第 1624 行“盖章（如适用）：” |
  | 参数表（paramSheet） | 只用于报价单 | 不盖 |
- 报价单（`DOC=='quotation'`）任何版式都不盖。
- 入参：渲染输入里加独立参数 `seal`（data URL 或空串）。空串时**画图代码一行都不执行**，保证 SC-004 逐字节不变。

## 4. 印章怎么送到渲染（F1、F6）

一致性检查指出：PDF 请求发的是**原订单**（`src/pdf-client.ts` 第 82–84 行），服务端和 worker 自己从订单生成视图；把印章塞进订单或视图会改变同版本订单的内容哈希（`server/store.ts` 第 170–180 行返回 409），外文单据还会因译文哈希不符被拒（`server/localization-service.ts` 第 124–127 行）。所以：

- **订单内容和译文身份一概不动**。印章由**服务端在创建 PDF 任务时解析**：`server/pdf-api.ts` 读工作区当前数据 → 按 1.1 节找公司 → 满足 `phase6.enabled`、`DOC ∈ {proforma, commercial, packing, contract}`、`q.doc.stamp !== false`、公司 `seal` 非空 时取出 data URL，否则空串。
- 任务记录里另存 `sealHash`（印章 data URL 的 sha256，没章为空串），worker 渲染时把印章作为独立参数传给 render.py（`server/render-input.ts`、`server/jobs.ts`、`server/render-service.ts`）。服务端已有的 PDF 缓存 / 去重键加上 `sealHash`。
- **浏览器缓存键**：`src/pdf-client.ts` 的 `pdfKey`/`slot`（第 30–35 行）加印章标识：`sealIdentity(data, q, view)` = 同样规则算出的印章 sha256 或空串（`crypto.subtle`，异步，算一次按 data URL 记住）。
- **下载全部**（`src/order-export.ts` 第 38–50 行）：导出开始时固定这一次的印章标识，并放进失败任务重试键 `key`；印章变了就不复用旧失败任务，重新发请求。用例：章 A 下某份失败 → 换章 B → 下载全部，压缩包里全部是 B；删章后重试，全部不盖。
- 验收用例：同一订单版本，首次加章、换章、删章后，单份下载和下载全部都得到正确的章，订单版本和已保存译文不变、不报 409。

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

| ReportLab 保留 RGBA 透明像素 | 一致性检查 run 644 内存 PDF 试验；T001 再在镜像条件下确认签字线没被挡 |
| PDF 请求发原订单，服务端生成视图；同版本改内容 409 | `src/pdf-client.ts` 82–84、`server/store.ts` 170–180（run 644 探针确认） |
| 旧草稿不经升级直接提交 | `src/persistence.ts` 115–124、143–153；`server/state-api.ts` 92–99 |
| 复制订单整份克隆 doc | `src/documents.ts` 75–86 |
| 下载全部重试键不含印章 | `src/order-export.ts` 41 |

## 8. 风险

- 旧单据变化：SC-004 用冻结测试锁住（`server/legacy-pdf-freeze.test.ts` 已覆盖的全部 + 本期新增未传印章的五份单据各版式基准）。
- 印章盖到别的元素上很难看：本机实测逐版式看图。

## 9. 一致性检查记录

- 第 1 轮（run 644，2026-11-27）：F1–F7 全部采纳，改动见 1、1.1、2、3、4 节。
