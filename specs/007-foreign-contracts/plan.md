# 计划：五期 · 英西德法的销售合同

**输入**：`spec.md`（澄清完成）、`contract-clauses.md`、`server/pdf/contract-clauses.json`

## 已核实事实（2026-11-27 读代码）

| 事实 | 证据 |
|---|---|
| 合同 PDF 请求只接受越南语，其他语言直接 400 | `server/pdf-api.ts:150` |
| 渲染输入里合同固定带 `_vi`（中文订单 + 越南文译本），不带 `_language` | `server/render-input.ts:43` |
| 渲染入口 `render()` 读 `q['_language']`，合同走 `render_contract`；没有 `_vi` 就报错 | `server/pdf/render.py:1439–1442`、`1523–1528` |
| 正式版式合同由 `render_formal_contract(q,target,sections)` 画，标签、签署区、页脚里写死越南文（`BÊN A`、`Trang`、`Đóng dấu`、`Số hợp đồng` 等） | `render.py:861`、`885`、`956–1014`、`1406–1437` |
| 合同可填项（签订地点、逾期处理、适用法律、争议机构）和补充条款、备注只给越南语翻译 | `src/localization.ts:85`、`:99` |
| 前端预览把合同固定成越南语、显示“合同只有中越对照” | `src/LiveQuotePreview.tsx:90`、`106`、`110`、`116`；`src/order-preview.ts:13–20` |
| “下载全部单据”非越南语时去掉合同 | `src/order-export.ts:8–13` |
| 下载按钮写“下载中越对照 PDF” | `src/OrderWizard.tsx:202`、`526`；翻译语言 `:478` |
| 模板编辑器里合同固定显示“中越对照” | `src/TemplateEditor.tsx:26`、`55` |
| 镜像会带上 `server/` 整个目录，JSON 放 `server/pdf/` 能进镜像 | `Dockerfile` `COPY server ./server` |

## 做法

### 1. 渲染（Codex）

- `render-input.ts`：合同 + 越南语 → 和现在完全一样（`_vi`）。合同 + en/es/de/fr → `{...documentView(q,'contract'), template, _foreign: shown, _language: language, _companyZh: q.company}`；`shown` 已按 `usesEnglishIdentity` 换成公司英文名称和地址。
- `pdf-api.ts:150`：放开为“越南语或 en/es/de/fr”；中文（不带语言）仍报错，提示改成“合同是中文和外文对照，请先选一种外语”。
- `render.py`：新增 `render_foreign_contract(q,target)`，`render_contract` 开头判断 `q.get('_language') in FORMAL_FOREIGN` 就转过去；越南路径一行不动。
  - 条款从 `contract-clauses.json` 读：中文栏用 `zh`，外文栏用对应语言；占位符用订单值填（`prepayment`/`balance`/`inspectionDays` 用中文订单值，数字按该语言写法；`latePolicy`/`law`/`forum` 中文栏用中文订单、外文栏用 `_foreign` 的译文；空值填 `________________`）。
  - 币种勾选框用 `zh.currencies`（CNY/USD/EUR/其他）。
  - 补充条款、备注：和中越版同样的条件，外文栏用 `_foreign`。
  - 只支持正式版式：`template.layout!='formal'` 时抛和其他单据一样的错误“这种版式只有中文和越南文，换成正式版式可以出其他语言”。
  - 版式复用 `FormalLayout`：给 `header(True)`、`signatures(True)`、`FormalSeal(contract=True)`、页脚加“外文合同”分支，越南文写死的地方改从 `labels` 取；越南分支输出必须逐字节不变。
  - 标题：中文 `company_title(q, zh.title, 'zh')`，外文 `company_title(q, <lang>.title, <lang>)`。
- `localization.ts:85`、`:99`：合同可填项、补充条款、合同备注对 en/es/de/fr 也收进翻译条目（越南语的 `knownVi` 逻辑不变）。

### 2. 前端逻辑和界面

- Codex：`order-preview.ts`、`order-export.ts` 放开合同到四种语言（东明经典版式的合同只出越南语，和其他单据规则一样）；`allDocumentIssues` 同步。
- Claude：`LiveQuotePreview.tsx` 合同的语言下拉改成“中越对照 / 中英对照 / 中西对照 / 中德对照 / 中法对照”，去掉“合同只有中越对照”提示；`OrderWizard.tsx` 下载按钮写“下载中英对照 PDF”等；`TemplateEditor.tsx` 合同徽标改“中文 + 外文对照”；合同提示语保留“签前请律师核实”。

### 3. 总开关

`src/features.ts` 加 `phase5.enabled`。关时所有上面的放开都回到现在（合同只出中越）。渲染端不看开关（没有请求就不会走到新分支）。

## 测试

- 保护：`server/legacy-pdf-freeze.test.ts`、`formal-pdf.test.ts` 全过；新增“越南语合同两种版式 PDF 与改动前逐字节相同”（改动前先生成基准文件存进测试夹具）。
- 新增 `server/foreign-contract-pdf.test.ts`：四种语言各出一份正式版式合同，抽文字检查 8 条标题齐全、中文标题“购销合同”、外文标题、“以中文为准”句子、数字写法（德语 `1.500,00`、法语窄空格）、币种框含 EUR；空可填项显示下划线；东明经典版式报错。
- `render-input`：合同 + 英语带 `_foreign`、公司英文名；合同 + 越南语和以前深比较相同。
- `pdf-api`：合同 + 英语 202/200；合同 + 无语言 400。
- `localization`：英语订单的翻译条目包含合同可填项；越南语条目和以前相同。
- `order-export`：英语订单“下载全部”含合同；开关关时不含。
- 合同 JSON 自检：五种语言（zh+4）8 条都在、占位符一致。

## 不碰

`server/migrations.sql`、`compose.yaml`、`ops/init-app-role.sql`；冻结测试；中越合同的任何文字；其他四份单据。
